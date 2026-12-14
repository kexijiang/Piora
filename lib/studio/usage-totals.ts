import { modelStep, type Run, type Usage, type UsageTotals } from "./types.ts";

// A receipt is either one response or a model step made up of several
// responses. Missing usage on a failed/interrupted call is not a free call.
function total(items: readonly (Usage | undefined)[]): UsageTotals {
  const result: UsageTotals = { records: items.length, tokens: 0, unreported: 0, unpriced: 0 };
  for (const item of items) {
    if (!item?.tokens || item.partialTokens) result.unreported++;
    if (item?.cost == null) result.unpriced++;
    result.tokens += item?.tokens ?? 0;
    const cost = item?.cost ?? item?.partialCost;
    if (cost != null) result.estimated = (result.estimated ?? 0) + cost;
  }
  return result;
}

export function agentUsage(replies: readonly Usage[], fallback: string): Usage {
  const data = total(replies);
  const model = [...new Set(replies.map(u => u.model).filter(Boolean))].join(", ") || fallback;
  return {
    model, tokens: data.tokens,
    ...(data.tokens && data.unreported ? { partialTokens: true } : {}),
    ...(data.estimated == null ? {} : data.unpriced ? { partialCost: data.estimated } : { cost: data.estimated }),
  };
}

/** The denominator here is attempts, not the individual replies in usage_events. */
export function runUsage(run: Run): UsageTotals {
  return total(run.attempts.flatMap(a =>
    a.state !== "skipped" && modelStep(run.app.spec.steps[a.index].kind) ? [a.usage] : []));
}
