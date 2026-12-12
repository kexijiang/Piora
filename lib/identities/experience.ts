/**
 * A successful assistant reply is not evidence that a check passed. Only
 * recognize a matching tool result for an exact, parameter-free check in
 * this turn. Never retain the output, arguments or arbitrary commands.
 */
interface Observation {
  role?: string;
  content?: unknown;
  isError?: boolean;
  toolCallId?: string;
  toolName?: string;
}
interface Call {
  type?: string; id?: string; name?: string;
  arguments?: { command?: string; cwd?: string };
}
function checkName(call: Call) {
  if (call?.type !== "toolCall" || (call.name !== "powershell" && call.name !== "bash")) return;
  const args = call.arguments;
  if (!args || args.cwd || typeof args.command !== "string") return;
  const command = args.command.trim();
  if (/^(?:(?:npm|pnpm|yarn|bun)(?: run)? (?:test|lint|typecheck|check)|node --test|cargo (?:test|check)|go test \.\/\.\.\.|python -m pytest|pytest)$/u.test(command)) {
    return command;
  }
}
export function verifiedChecks(messages: readonly unknown[], from: number): string[] {
  const calls = new Map<string, { name: string; command: string }>();
  const checks = new Set<string>();
  for (let i = Math.max(0, from); i < messages.length; i++) {
    const msg = messages[i] as Observation | undefined;
    if (msg?.role === "assistant" && Array.isArray(msg.content)) {
      for (const block of msg.content as Call[]) {
        const command = checkName(block);
        if (command && block.id && block.name) calls.set(block.id, { command, name: block.name });
      }
    }
    if (msg?.role !== "toolResult" || !msg.toolCallId) continue;
    const call = calls.get(msg.toolCallId);
    if (!call || call.name !== msg.toolName) continue;
    calls.delete(msg.toolCallId);
    if (msg.isError === false) checks.add(call.command);
    else checks.delete(call.command);
  }
  return [...checks].slice(-3);
}
