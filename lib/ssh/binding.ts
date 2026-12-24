import type { SSHSession } from "./session-manager";

export class SSHBindingError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
}

/** Manual control keeps this tab in its task and revokes the agent's access. */
export function takeManualControl(session: SSHSession): void {
  const current = session.snapshot();
  if (current.busy || current.transfers) throw new SSHBindingError("Wait for SSH commands and transfers to finish before taking control", "busy");
  if (current.agentSessionId && current.agentSessionId !== current.ownerSessionId) {
    throw new SSHBindingError("SSH belongs to another task", "alreadyBound");
  }
  session.takeControl();
  console.info("[ssh] manual control", { terminalId: session.id, agentSessionId: current.ownerSessionId });
}

/** Agent access is checked again for every tool call; local Bash is never replaced. */
export function changeSSHBinding(session: SSHSession, agentSessionId?: string, requester?: string): void {
  const snapshot = session.snapshot();
  if (snapshot.agentSessionId === agentSessionId) return;
  if (snapshot.busy || snapshot.transfers) throw new SSHBindingError("Wait for SSH commands and transfers to finish before changing the task link", "busy");
  if (agentSessionId && !snapshot.connected) throw new SSHBindingError("SSH is disconnected", "connection");
  if (agentSessionId && session.ownerSessionId && session.ownerSessionId !== agentSessionId) throw new SSHBindingError("SSH belongs to another task", "alreadyBound");
  if (agentSessionId) session.bindAgent(agentSessionId);
  else {
    if (!requester || requester !== snapshot.agentSessionId || requester !== session.ownerSessionId) {
      throw new SSHBindingError("SSH belongs to another task", "alreadyBound");
    }
    session.unbindAgent();
    console.info("[ssh] terminal unlinked", { terminalId: session.id, agentSessionId: requester });
  }
}
