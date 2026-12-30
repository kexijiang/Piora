/** Browser-only settings. A resident budget limits live renderers, never the tab strip. */
export interface BrowserTabPolicy {
  residentLimit: number;
  agentLimit: number;
  idleMinutes: number;
  tidyOnFinish: boolean;
  recentLimit: number;
}

export const DEFAULT_TAB_POLICY: BrowserTabPolicy = {
  residentLimit: 20, agentLimit: 20, idleMinutes: 5, tidyOnFinish: true, recentLimit: 50,
};
export const TAB_POLICY_RANGES = {
  residentLimit: [1, 200], agentLimit: [1, 200], idleMinutes: [1, 1440], recentLimit: [0, 200],
} as const;

export function parseTabPolicy(value: unknown): BrowserTabPolicy {
  if (!value || typeof value !== "object") throw new Error("Invalid tab preferences");
  const input = value as BrowserTabPolicy;
  if (typeof input.tidyOnFinish !== "boolean") throw new Error("Invalid cleanup preference");
  const result = { ...DEFAULT_TAB_POLICY, tidyOnFinish: input.tidyOnFinish };
  for (const key of Object.keys(TAB_POLICY_RANGES) as Array<keyof typeof TAB_POLICY_RANGES>) {
    const [min, max] = TAB_POLICY_RANGES[key];
    if (!Number.isInteger(input[key]) || input[key] < min || input[key] > max) throw new Error("Invalid tab preference: " + key);
    result[key] = input[key];
  }
  return result;
}

export type TabEntry = { id: string; title: string; url: string; pinned?: boolean; unloaded?: boolean };
export type TabGroup = { sessionId: string; label: string; total: number; sleeping: number; sleepable: number; idle: number };
export type TabEligibility = { idle: Set<string>; sleepable: Set<string> };
export type TabOverview = {
  residentCount: number;
  residentLimit: number;
  groups: TabGroup[];
  recent: TabEntry[];
};

type ClosedTab = TabEntry & { sessionId: string };

/** Other conversations expose counts, never titles, URLs or recent records. */
export function tabOverview(
  tabs: readonly { id: string; sessionId: string; unloaded?: boolean }[],
  eligible: TabEligibility | undefined,
  label: (sessionId: string) => string,
  residentLimit: number,
  recent: TabEntry[],
): TabOverview {
  const groups = new Map<string, TabGroup>();
  let residentCount = 0;
  for (const { sessionId, id, unloaded } of tabs) {
    let group = groups.get(sessionId);
    if (!group) {
      group = { sessionId, label: label(sessionId), total: 0, sleeping: 0, sleepable: 0, idle: 0 };
      groups.set(sessionId, group);
    }
    group.total++;
    if (unloaded) group.sleeping++;
    else residentCount++;
    if (eligible?.idle.has(id)) group.idle++;
    if (eligible?.sleepable.has(id)) group.sleepable++;
  }
  return { groups: [...groups.values()], residentCount, residentLimit, recent };
}

function restorableUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password
      && !/(?:[?#&])(?:code|access_token|id_token|token|password|secret)=/i.test(url);
  } catch { return false; }
}

/** Ephemeral only. Never replay a closed page under another profile or conversation. */
export class RecentlyClosedTabs {
  private entries: ClosedTab[] = [];
  remember(tab: ClosedTab, limit: number): void {
    if (!limit || !restorableUrl(tab.url)) return;
    this.entries.unshift(tab);
    this.trim(limit);
  }
  list(sessionId: string): TabEntry[] {
    return this.entries.filter(row => row.sessionId === sessionId).map(({ id, title, url }) => ({ id, title, url }));
  }
  trim(limit: number): void { this.entries.splice(limit); }
  clear(sessionId?: string, id?: string): void {
    this.entries = this.entries.filter(row => (sessionId !== undefined && row.sessionId !== sessionId) || (id !== undefined && row.id !== id));
  }
}

/** Only known search pages and redirection endpoints. Never infer disposability from the title. */
function temporaryUrl(raw: string): boolean {
  if (raw === "about:blank") return true;
  if (!restorableUrl(raw)) return false;
  const { hostname, pathname, searchParams } = new URL(raw);
  if (/^(?:www\.)?(?:google\.com|bing\.com)$/.test(hostname)) {
    return (pathname === "/search" && searchParams.has("q")) ||
      (pathname === "/url" && (searchParams.has("url") || searchParams.has("q")));
  }
  return /^(?:www\.)?baidu\.com$/.test(hostname) && pathname === "/s" && searchParams.has("wd");
}

/** Called with one session only. Keep a copy even when every duplicate is idle. */
export function finishedTaskCleanup(tabs: readonly TabEntry[], candidates: ReadonlySet<string>, finalId?: string): string[] {
  const eligible = (tab: TabEntry) => candidates.has(tab.id) && tab.id !== finalId;
  const seen = new Set(tabs.filter(tab => !eligible(tab)).map(tab => tab.url));
  const close: string[] = [];
  for (const tab of [...tabs].reverse()) {
    if (!eligible(tab)) continue;
    if (temporaryUrl(tab.url) || (seen.has(tab.url) && restorableUrl(tab.url))) close.push(tab.id);
    seen.add(tab.url);
  }
  return close;
}
