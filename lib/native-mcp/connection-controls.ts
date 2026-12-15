import type { NativeMcpConfig } from "../native-mcp-config";

export type NativeMcpSignIn = "oauth" | "discover" | "cookie" | "authorization" | "provider";

/** Only return the mechanism. Never send headers, provider IDs or OAuth configuration to the settings page. */
export function nativeMcpSignIn(config: NativeMcpConfig): NativeMcpSignIn | undefined {
  if (!("url" in config)) return undefined;
  if (config.auth) return "provider";
  const names = Object.keys(config.headers ?? {}).map(name => name.toLowerCase());
  if (names.includes("authorization")) return "authorization";
  if (config.oauth) return "oauth";
  // Pi can discover OAuth following a server challenge even without an
  // explicit oauth block. Cookie endpoints normally only need a reconnect.
  return names.includes("cookie") ? "cookie" : "discover";
}

interface Connection {
  state: string;
  enabled?: boolean;
  configurationCurrent?: boolean;
  connectionAuthorized?: boolean;
  approvalRequired?: boolean;
}

export function nativeMcpConnectionIssue(
  task: { enabled: boolean; owner: string; live: boolean; running?: boolean },
  server: Connection,
  hasSession: boolean,
  busy: boolean,
) {
  if (busy) return "busy";
  if (!hasSession || !task.live) return "noSession";
  if (!task.enabled) return "integrationDisabled";
  if (task.running) return "running";
  if (task.owner !== "native") return "notLoaded";
  if (server.enabled === false) return "disabled";
  if (server.approvalRequired || server.state === "approval-required") return "approval";
  if (server.configurationCurrent === false) return "changed";
  if (server.state === "closed") return "closed";
  if (server.state === "disabled") return "disabled";
  if (server.connectionAuthorized === false) return "authorization";
  return undefined;
}

export type NativeMcpCommandIssue = "authorization" | "closed" | "metadata" | "login" | "reconnect";

/** Error text from a remote server may contain credentials. Match known
 * failure classes locally, then forward only a stable reason code. */
export function nativeMcpCommandIssue(action: "login" | "reconnect", error: unknown): NativeMcpCommandIssue {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (action === "login"
    && /metadata|(?:authorization|token|registration)[ _]endpoint|response_types_supported|issuer mismatch|discovery/i.test(message)) return "metadata";
  return action;
}
