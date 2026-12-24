// Match the SDK's /skill expansion, including its generated references line.
// Ordinary XML examples, partial blocks and model output must stay verbatim.
export function skillDisplayText(text) {
  if (typeof text !== "string" || !text.startsWith('<skill name="')) return text;
  const match = /^<skill name="([^"\s]+)" location="[^"\r\n]+">\r?\nReferences are relative to [^\r\n]+\.\r?\n\r?\n[\s\S]*?\r?\n<\/skill>(?:\r?\n\r?\n([\s\S]*))?$/.exec(text);
  if (!match) return text;
  const request = match[2]?.trim();
  return "/skill:" + match[1] + (request ? " " + request : "");
}

// This projection is shared by live chat, the read worker and title generation.
// Preserve the source message and its media for the active agent.
export function projectSkillMessage(message) {
  if (message?.role !== "user") return message;
  const content = message.content;
  if (typeof content === "string") {
    const text = skillDisplayText(content);
    return text === content ? message : { ...message, content: text };
  }
  if (!Array.isArray(content)) return message;
  const index = content.findIndex(block => block?.type === "text");
  if (index < 0) return message;
  const text = skillDisplayText(content[index].text);
  if (text === content[index].text) return message;
  const blocks = content.slice();
  blocks[index] = { ...blocks[index], text };
  return { ...message, content: blocks };
}
