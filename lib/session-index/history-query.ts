export function boundedChatHistoryQuery(): URLSearchParams {
  return new URLSearchParams({ view: "chat", deferThinking: "1", deferMedia: "1", deferPayloads: "1", includeCompacted: "1", fitBranch: "1" });
}
