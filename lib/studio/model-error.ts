// Keep the provider's explanation and HTTP status. Error bodies may also
// contain request data, headers, HTML pages or internal diagnostics.
export function modelErrorText(value?: string) {
  const raw = value?.trim() ?? "";
  const match = /^(?:HTTP\s+)?([45]\d\d)\b[\s:·-]*/i.exec(raw);
  const status = match ? "HTTP " + match[1] : "";
  const fallback = status || "The model did not finish";
  let message = raw.slice(match?.[0].length ?? 0).trim();
  if (!message || message.length > 32768) return fallback;
  if (message.startsWith("{")) {
    try {
      const data = JSON.parse(message);
      const text = data?.error?.message ?? data?.message ?? data?.error;
      if (typeof text !== "string") return fallback;
      message = text.trim();
    } catch {
      return fallback;
    }
  }
  if (!message || /^[<[{]/.test(message) || /(?:\b(?:authorization|bearer|x-api-key|set-cookie|cookie)\b|(?:api[_ -]?key|password|secret|token)["']?\s*[:=]|\bsk-[a-z\d_-]{8,})/i.test(message)) {
    return fallback;
  }
  const detail = message.replace(/[\u0000-\u001f\s]+/g, " ").trim().slice(0, 460);
  return detail ? (status ? status + " · " + detail : detail) : fallback;
}
