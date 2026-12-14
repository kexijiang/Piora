// Both requests made on a cold open must select exactly the same page.
// Clients predating fitBranch use the bounded 40-turn projection on both.
export function boundedChatHistoryQuery(fitBranch = true): URLSearchParams {
  const query = new URLSearchParams({ view: "chat", deferThinking: "1", deferMedia: "1", deferPayloads: "1", includeCompacted: "1" });
  if (fitBranch) query.set("fitBranch", "1");
  return query;
}

export function selectChatTimingTail(query: URLSearchParams) {
  query.set("timingSource", "tail");
  const fitBranch = boundedChatHistoryQuery().get("fitBranch");
  if (fitBranch) query.set("fitBranch", fitBranch);
}
