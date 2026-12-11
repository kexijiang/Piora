const MAX_LOG_CHARACTERS = 16_384;
const STYLE_ESCAPE = new RegExp(String.fromCharCode(27) + "\\[[\\d;]*[a-z]", "gi");

/** Small, ephemeral diagnostics tail from a single extension process. */
export class ExtensionHostLog {
  private text = "";

  clear(): void {
    this.text = "";
  }

  append(chunk: string): void {
    const text = this.text + chunk;
    if (text.length <= MAX_LOG_CHARACTERS) {
      this.text = text;
      return;
    }
    const start = text.length - MAX_LOG_CHARACTERS;
    const lineStart = text.indexOf("\n", start);
    this.text = text.slice(lineStart === -1 || lineStart === text.length - 1 ? start : lineStart + 1);
  }

  snapshot(secret?: string): string {
    const text = secret ? this.text.split(secret).join("[redacted]") : this.text;
    return text
      .replace(STYLE_ESCAPE, "")
      .replace(/\b(Bearer|Basic)\s+[a-z0-9._~+\/=-]+/gi, "$1 [redacted]")
      .replace(/(\b(?:[\w-]*token|api[_-]?key|password)["']?\s*[:=]\s*["']?)[^\s&<>"',}]+/gi, "$1[redacted]")
      .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
      .trim();
  }
}
