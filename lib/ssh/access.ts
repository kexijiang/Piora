import { isApiRequestAllowed } from "../request-security";
import { getSSHSession, type SSHSession } from "./session-manager";

export function matchesSSHScope(request: Request, session: SSHSession): boolean {
  const scope = new URL(request.url).searchParams.get("scope");
  return !!scope && (scope === "manual" ? !session.ownerSessionId : session.ownerSessionId === scope);
}

/** The desktop request guard authenticates the app. Scope protects against stale task/terminal selection. */
export function requireSSHSession(request: Request, id: string): SSHSession {
  if (!isApiRequestAllowed(request)) throw Response.json({ error: "Untrusted API request" }, { status: 403 });
  const session = getSSHSession(id);
  if (!session) throw Response.json({ error: "SSH session not found" }, { status: 404 });
  if (!matchesSSHScope(request, session)) {
    throw Response.json({ error: "SSH belongs to another task", code: "alreadyBound" }, { status: 409 });
  }
  return session;
}

export function sshRouteError(error: unknown): Response {
  if (error instanceof Response) return error;
  return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: error instanceof TypeError ? 400 : 409 });
}
