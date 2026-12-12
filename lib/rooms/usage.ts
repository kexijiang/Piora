import { createReadStream, statSync } from "node:fs";
import { createInterface } from "node:readline";
import type { RoomMemberUsageSummary, RoomUsageSummary } from "../room-types";
import { resolveSessionPath } from "../session-reader";
import { listSubagentRecords } from "../subagent-store";
import { getRoom } from "./storage";

interface SessionUsageScan {
  hasUnknownCost?: boolean;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costUsd: number;
  hasKnownCost: boolean;
  turns: number;
}

interface CachedScan {
  mtimeMs: number;
  size: number;
  scan: SessionUsageScan;
}

const MAX_CACHE_ENTRIES = 128;
const scanCache = new Map<string, CachedScan>();

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function cacheHitPercent(input: number, cacheRead: number, cacheWrite: number): number {
  const promptTotal = input + cacheRead + cacheWrite;
  if (promptTotal <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((cacheRead / promptTotal) * 100)));
}

function emptyScan(): SessionUsageScan {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    costUsd: 0,
    hasKnownCost: false,
    turns: 0,
  };
}

export async function scanSessionUsageWithCost(filePath: string): Promise<SessionUsageScan> {
  let mtimeMs = 0;
  let size = 0;
  try {
    const stat = statSync(filePath);
    mtimeMs = stat.mtimeMs;
    size = stat.size;
  } catch {
    return emptyScan();
  }

  const cached = scanCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.scan;
  }

  const totals = emptyScan();
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes('"role":"assistant"') && !line.includes('"role": "assistant"')) continue;
      if (!line.includes('"usage"')) continue;
      try {
        const entry = JSON.parse(line) as {
          type?: unknown;
          message?: {
            role?: unknown;
            usage?: {
              input?: unknown;
              output?: unknown;
              cacheRead?: unknown;
              cacheWrite?: unknown;
              totalTokens?: unknown;
              cost?: { total?: unknown } | null;
            };
          };
        };
        if (entry.type !== "message" || entry.message?.role !== "assistant" || !entry.message.usage) continue;
        const usage = entry.message.usage;
        const input = nonNegativeNumber(usage.input);
        const output = nonNegativeNumber(usage.output);
        const cacheRead = nonNegativeNumber(usage.cacheRead);
        const cacheWrite = nonNegativeNumber(usage.cacheWrite);
        const summed = input + output + cacheRead + cacheWrite;
        const total = summed > 0 ? summed : nonNegativeNumber(usage.totalTokens);
        if (total <= 0) continue;
        totals.input += input;
        totals.output += output;
        totals.cacheRead += cacheRead;
        totals.cacheWrite += cacheWrite;
        totals.totalTokens += total;
        totals.turns += 1;
        const costTotal = usage.cost && typeof usage.cost === "object" ? usage.cost.total : undefined;
        if (typeof costTotal === "number" && Number.isFinite(costTotal) && costTotal >= 0) {
          totals.costUsd += costTotal;
          if (costTotal > 0) totals.hasKnownCost = true;
        }
        if (!nonNegativeNumber(costTotal)) totals.hasUnknownCost = true;
      } catch {
        // Tolerate partially written trailing lines.
      }
    }
  } finally {
    lines.close();
    stream.destroy();
  }

  if (scanCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = scanCache.keys().next().value;
    if (oldest) scanCache.delete(oldest);
  }
  scanCache.set(filePath, { mtimeMs, size, scan: totals });
  return totals;
}

export async function getRoomUsageSummary(
  roomId: string,
  options: { resolvePath?: (sessionId: string) => Promise<string | null> } = {},
): Promise<RoomUsageSummary> {
  const room = getRoom(roomId);
  const resolvePath = options.resolvePath ?? resolveSessionPath;
  const members: RoomMemberUsageSummary[] = await Promise.all(
    room.members.map(async (member) => {
      let scan = emptyScan();
      try {
        const sessionPath = await resolvePath(member.binding.sessionId);
        if (sessionPath) scan = { ...await scanSessionUsageWithCost(sessionPath) };
      } catch {
        scan = emptyScan();
      }
      const collaborators: NonNullable<RoomMemberUsageSummary["collaborators"]> = [];
      // One durable record per delegate already aggregates continuation attempts.
      // Don't rescan child transcripts or add their token counts to cached scans.
      if (member.identity) {
        const records = listSubagentRecords(member.binding.sessionId);
        for (const record of records) {
          if (record.assignment?.roomId !== room.id) continue;
          const usage = record.assignmentUsage;
          const cost = nonNegativeNumber(usage?.costUsd);
          const tokens = nonNegativeNumber(record.totalTokens);
          for (const key of ["input", "output", "cacheRead", "cacheWrite", "turns"] as const) {
            scan[key] += nonNegativeNumber(usage?.[key]);
          }
          scan.totalTokens += tokens;
          scan.costUsd += cost;
          scan.hasKnownCost ||= cost > 0;
          scan.hasUnknownCost ||= tokens > 0 && (!cost || usage?.unknownCost === true);
          collaborators.push({
            agentId: record.agentId, agentType: record.agentType.slice(0, 200),
            description: record.description.slice(0, 160), status: record.status, startedAt: record.startedAt,
            totalTokens: tokens, costUsd: usage?.unknownCost || !cost ? undefined : cost,
            messageId: record.assignment.messageId,
          });
        }
      }
      return {
        ...(collaborators.length && { collaborators: collaborators.slice(-60) }),
        hasUnknownCost: scan.hasUnknownCost,
        memberId: member.memberId,
        memberName: member.profile.name,
        sessionId: member.binding.sessionId,
        input: scan.input,
        output: scan.output,
        cacheRead: scan.cacheRead,
        cacheWrite: scan.cacheWrite,
        totalTokens: scan.totalTokens,
        cacheHitRate: cacheHitPercent(scan.input, scan.cacheRead, scan.cacheWrite),
        costUsd: scan.costUsd,
        hasKnownCost: scan.hasKnownCost,
        turns: scan.turns,
      };
    }),
  );

  const totals = members.reduce(
    (acc, item) => ({
      input: acc.input + item.input,
      output: acc.output + item.output,
      cacheRead: acc.cacheRead + item.cacheRead,
      cacheWrite: acc.cacheWrite + item.cacheWrite,
      totalTokens: acc.totalTokens + item.totalTokens,
      costUsd: acc.costUsd + item.costUsd,
      hasKnownCost: acc.hasKnownCost || item.hasKnownCost,
      hasUnknownCost: acc.hasUnknownCost || !!item.hasUnknownCost,
      turns: acc.turns + item.turns,
    }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costUsd: 0, hasKnownCost: false, hasUnknownCost: false, turns: 0 },
  );

  return {
    roomId: room.id,
    generatedAt: Date.now(),
    totals: {
      ...totals,
      cacheHitRate: cacheHitPercent(totals.input, totals.cacheRead, totals.cacheWrite),
    },
    members,
  };
}
