export const CUSTOM_THREE_SCRIPT_MAX_BYTES = 512 * 1024;

export type CustomThreeScriptErrorCode =
  | "empty-file"
  | "file-too-large"
  | "unsupported-extension"
  | "invalid-source"
  | "storage-unavailable";

export class CustomThreeScriptError extends Error {
  readonly code: CustomThreeScriptErrorCode;

  constructor(code: CustomThreeScriptErrorCode, message?: string) {
    super(message ?? code);
    this.name = "CustomThreeScriptError";
    this.code = code;
  }
}

const VALID_SCRIPT_EXTENSION = /\.(?:m?js)$/i;

/** Validates a user-imported Three.js script filename and UTF-8 source text. */
export function validateCustomThreeScriptSource(name: string, source: string): {
  readonly name: string;
  readonly source: string;
  readonly bytes: number;
} {
  const cleanName = name.trim() || "custom-effect.js";
  if (!VALID_SCRIPT_EXTENSION.test(cleanName)) {
    throw new CustomThreeScriptError("unsupported-extension", "Only .js or .mjs files are supported");
  }
  const bytes = new TextEncoder().encode(source).byteLength;
  if (bytes === 0 || source.trim().length === 0) {
    throw new CustomThreeScriptError("empty-file", "Script file is empty");
  }
  if (bytes > CUSTOM_THREE_SCRIPT_MAX_BYTES) {
    throw new CustomThreeScriptError(
      "file-too-large",
      `Script exceeds maximum size of ${CUSTOM_THREE_SCRIPT_MAX_BYTES} bytes`,
    );
  }
  if (source.includes("\u0000")) {
    throw new CustomThreeScriptError("invalid-source", "Binary content is not allowed in JS scripts");
  }
  return { name: cleanName, source, bytes };
}

/**
 * Packs locally installed `three.core.js` + `three.module.js` into a single
 * binary buffer `[uint32LE coreByteLength][coreBytes][moduleBytes]` for
 * zero-CDN transfer into the sandboxed Worker.
 */
export function packThreeRuntimeBuffers(coreBytes: Uint8Array, moduleBytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + coreBytes.byteLength + moduleBytes.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, coreBytes.byteLength, true);
  out.set(coreBytes, 4);
  out.set(moduleBytes, 4 + coreBytes.byteLength);
  return out;
}

/** Unpacks a packed local Three.js runtime binary buffer back into UTF-8 sources. */
export function unpackThreeRuntimeBuffer(buffer: ArrayBuffer): {
  readonly coreSource: string;
  readonly moduleSource: string;
} {
  if (buffer.byteLength < 8) {
    throw new Error("Invalid Three.js runtime payload");
  }
  const view = new DataView(buffer);
  const coreLength = view.getUint32(0, true);
  if (coreLength === 0 || 4 + coreLength >= buffer.byteLength) {
    throw new Error("Corrupt Three.js runtime payload");
  }
  const decoder = new TextDecoder("utf-8");
  const coreSource = decoder.decode(new Uint8Array(buffer, 4, coreLength));
  const moduleSource = decoder.decode(new Uint8Array(buffer, 4 + coreLength));
  return { coreSource, moduleSource };
}
