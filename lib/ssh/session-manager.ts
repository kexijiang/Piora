import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { Client, ClientChannel, SFTPWrapper } from "ssh2";
import type { SSHConnectionOptions, SSHNotice, SSHSessionEvent, SSHSessionSnapshot, SSHSessionSummary } from "./types";
import { SSHCommandFrame, SSHDirectoryTracker } from "./terminal-frame";
import { requestSSHChannel, SSHTransport } from "./transport";
import { readSSHSettings, seconds } from "./settings";

type Listener = (event: SSHSessionEvent) => void;
type SessionIdentity = { hostId?: string; hostName?: string; ownerSessionId?: string };
type ExecOptions = { signal?: AbortSignal; timeout?: number; background?: boolean; onData?: (data: Buffer) => void };
type ExecResult = { output: string; exitCode: number | null };
type Execution = {
  frame: SSHCommandFrame;
  output: string;
  onData?: (data: Buffer) => void;
  interrupted?: string;
  replacing?: boolean;
  interrupt: (reason: string) => Promise<void>;
  finish: (error?: Error, code?: number) => void;
};

export class SSHSession {
  private client?: Client;
  private channel?: ClientChannel;
  private readonly listeners = new Set<Listener>();
  private readonly transfers = new Set<AbortController>();
  private currentCwd = ".";
  private output = "";
  private execution?: Execution;
  private connected = false;
  private connecting?: Promise<void>;
  private lifetime?: AbortController;
  private notice?: SSHNotice;
  private cols: number;
  private rows: number;
  readonly id = randomUUID();
  mode: SSHSessionSnapshot["mode"] = "independent";
  agentSessionId?: string;
  ownerSessionId?: string;
  readonly hostId?: string;
  readonly hostName?: string;

  constructor(
    private readonly options: SSHConnectionOptions,
    identity?: SessionIdentity,
    private readonly transport = new SSHTransport(options),
  ) {
    this.hostId = identity?.hostId;
    this.hostName = identity?.hostName;
    this.ownerSessionId = identity?.ownerSessionId;
    this.cols = options.cols ?? 100;
    this.rows = options.rows ?? 30;
    this.transport.members.add(this.id);
  }

  snapshot(): SSHSessionSnapshot {
    return {
      id: this.id, connectionId: this.transport.id,
      ...(this.hostId ? { hostId: this.hostId } : {}),
      ...(this.hostName ? { hostName: this.hostName } : {}),
      ...(this.ownerSessionId ? { ownerSessionId: this.ownerSessionId } : {}),
      host: this.options.host, port: this.options.port ?? 22, username: this.options.username,
      cwd: this.currentCwd, connected: this.connected, busy: !!this.execution,
      transfers: this.transfers.size, output: this.output, mode: this.mode,
      ...(this.agentSessionId ? { agentSessionId: this.agentSessionId } : {}),
      ...(this.transport.fingerprint ? { hostFingerprint: this.transport.fingerprint } : {}),
      ...(this.notice ? { notice: this.notice } : {}),
    };
  }

  subscribe(listener: Listener): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private emit(event: SSHSessionEvent): void {
    for (const listener of this.listeners) { try { listener(event); } catch { /* detached client */ } }
    if (event.type !== "output") emitSSHRegistryChange(this.ownerSessionId);
  }

  private status(notice?: SSHNotice, error?: Error): void {
    this.notice = notice;
    this.emit({ type: "status", connected: this.connected, notice, error: error?.message });
  }

  async connect(): Promise<void> {
    if (!this.transport.members.has(this.id)) throw new Error("SSH terminal was removed");
    if (this.connected) return;
    if (this.connecting) return this.connecting;
    const lifetime = new AbortController();
    this.lifetime = lifetime;
    const work = (async () => {
      try {
        const client = await this.transport.attach(this.id, error => this.disconnect(error, "connectionLost"));
        lifetime.signal.throwIfAborted();
        this.client = client;
        await this.openShell(client, lifetime.signal);
        lifetime.signal.throwIfAborted();
        this.connected = true;
        this.status();
      } catch (error) {
        if (this.lifetime === lifetime) this.disconnect(error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
    })();
    this.connecting = work;
    try { await work; }
    finally { if (this.connecting === work) this.connecting = undefined; }
  }

  async duplicate(): Promise<SSHSession> {
    if (!this.connected || !this.lifetime) throw new Error("SSH is disconnected");
    const { signal } = this.lifetime;
    const terminal = new SSHSession(this.options, {
      hostId: this.hostId, hostName: this.hostName, ownerSessionId: this.ownerSessionId,
    }, this.transport);
    // A pending duplicate is not yet in the registry. Removing the source
    // (including when deleting the entire task) must cancel it before publish.
    const cancel = () => terminal.dispose();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await terminal.connect();
      signal.throwIfAborted();
    } catch (error) {
      if (!signal.aborted) terminal.dispose();
      throw error;
    } finally { signal.removeEventListener("abort", cancel); }
    sessions.set(terminal.id, terminal);
    emitSSHRegistryChange(terminal.ownerSessionId);
    return terminal;
  }

  private openShell(client: Client, signal: AbortSignal): Promise<ClientChannel> {
    return requestSSHChannel<ClientChannel>({
      label: "SSH shell", signal,
      open: done => client.shell({ term: "xterm-256color", cols: this.cols, rows: this.rows }, done),
      close: channel => channel.close(),
      ready: channel => this.attachShell(channel),
    });
  }

  private attachShell(channel: ClientChannel): void {
    this.channel = channel;
    this.currentCwd = ".";
    const stdout = new StringDecoder("utf8");
    const stderr = new StringDecoder("utf8");
    const directory = new SSHDirectoryTracker();
    channel.on("data", (data: Buffer) => {
      if (this.channel !== channel) return;
      const text = stdout.write(data);
      const cwd = directory.receive(text);
      this.receive(text);
      if (cwd && cwd !== this.currentCwd && !this.execution) {
        this.currentCwd = cwd;
        this.emit({ type: "cwd", cwd });
      }
    });
    channel.stderr.on("data", (data: Buffer) => {
      if (this.channel === channel) this.append(stderr.write(data));
    });
    const closed = (error?: Error) => {
      if (this.channel !== channel) return;
      if (this.execution?.interrupted && !this.execution.replacing) void this.replaceShell(this.execution);
      else this.disconnect(error ?? new Error("SSH shell closed"), this.execution?.replacing || error ? "shellUnavailable" : undefined);
    };
    channel.on("error", closed);
    channel.stderr.on("error", closed);
    channel.once("close", () => closed());
    this.emit({ type: "cwd", cwd: "." });
  }

  private append(data: string, capture = true): void {
    if (!data) return;
    this.output = (this.output + data).slice(-500_000);
    if (capture && this.execution && !this.execution.replacing) {
      this.execution.output = (this.execution.output + data).slice(-500_000);
      this.execution.onData?.(Buffer.from(data));
    }
    this.emit({ type: "output", data });
  }

  private receive(data: string): void {
    const execution = this.execution;
    if (!execution || execution.replacing) return this.append(data, false);
    const chunk = execution.frame.receive(data);
    if (chunk.before) this.append(chunk.before, false);
    if (chunk.output) this.append(chunk.output);
    if (chunk.completed) {
      this.currentCwd = chunk.completed.cwd;
      this.emit({ type: "cwd", cwd: this.currentCwd });
      if (execution.interrupted) {
        this.status("interrupted");
        execution.finish(new Error(execution.interrupted + ". The shell is ready. Verify remote state before retrying. Nothing was replayed."));
      } else {
        execution.finish(undefined, chunk.completed.code);
      }
    }
    if (chunk.after) this.append(chunk.after, false);
  }

  write(data: string): void {
    if (this.execution) throw new Error("A model command is running; stop it before entering terminal input");
    if (!this.channel || !this.connected) throw new Error("SSH session is not connected");
    if (this.agentSessionId) throw new Error("Unlink this SSH connection from the AI task before manual terminal input");
    if (this.currentCwd !== ".") { this.currentCwd = "."; this.emit({ type: "cwd", cwd: "." }); }
    this.channel.write(data);
  }

  resize(cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 2 || cols > 1000 || rows > 1000) throw new Error("Invalid terminal size");
    this.cols = cols;
    this.rows = rows;
    this.channel?.setWindow(rows, cols, 0, 0);
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    options.signal?.throwIfAborted();
    if (this.execution) throw new Error("SSH terminal is busy");
    if (!this.channel || !this.connected) throw new Error("SSH is disconnected; reconnect before running a command");
    if (!command.trim() || command.includes("\0")) throw new Error("Invalid SSH command");
    const limit = options.background ? 86400 : 3600;
    const timeout = seconds(options.timeout ?? (options.background ? readSSHSettings().backgroundSeconds : readSSHSettings().timeoutSeconds), limit);
    const channel = this.channel;
    const frame = new SSHCommandFrame(command);
    const result = Promise.withResolvers<ExecResult>();
    let resetTimer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => { void execution.interrupt("SSH command interrupted"); };
    const timer = setTimeout(() => {
      const duration = timeout === 1 ? "1 second" : timeout + " seconds";
      void execution.interrupt("SSH command timed out after " + duration + " (allowed range 1–" + limit + " seconds)");
    }, timeout * 1000);
    const execution: Execution = {
      frame, output: "", onData: options.onData,
      interrupt: reason => {
        if (!execution.interrupted && this.execution === execution) {
          execution.interrupted = reason;
          clearTimeout(timer);
          // Ctrl+C interrupts the foreground process group of this PTY. A
          // command-specific end marker proves the original shell is reusable.
          resetTimer = setTimeout(() => void this.replaceShell(execution), 750);
          try { channel.write("\x03"); }
          catch { void this.replaceShell(execution); }
        }
        return result.promise.then(() => {}, () => {});
      },
      finish: (error, code) => {
        if (this.execution !== execution) return;
        this.execution = undefined;
        clearTimeout(timer);
        clearTimeout(resetTimer);
        options.signal?.removeEventListener("abort", cancel);
        this.emit({ type: "busy", busy: false });
        if (error) result.reject(error);
        else result.resolve({ output: execution.output, exitCode: code ?? null });
      },
    };
    this.execution = execution;
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (this.notice) this.status();
    this.emit({ type: "busy", busy: true });
    if (this.execution === execution && !execution.interrupted) {
      try { channel.write(frame.input); }
      catch (error) { execution.finish(error instanceof Error ? error : new Error(String(error))); }
    }
    return result.promise;
  }

  private async replaceShell(execution: Execution): Promise<void> {
    if (this.execution !== execution || execution.replacing || !this.channel || !this.client || !this.lifetime) return;
    execution.replacing = true;
    const old = this.channel;
    this.channel = undefined; // Drop late output or close events before opening a replacement.
    try {
      old.close();
      await this.openShell(this.client, this.lifetime.signal);
      if (this.execution !== execution) return;
      this.status("shellReset");
      execution.finish(new Error(execution.interrupted + ". SSH is still connected. The shell was restarted, so its directory and environment may have changed. Remote process state is unknown. Verify before retrying. Nothing was replayed."));
    } catch (error) {
      if (this.execution === execution) this.disconnect(error instanceof Error ? error : new Error(String(error)), "shellUnavailable");
    }
  }

  bindAgent(agentSessionId: string): void {
    if (this.execution || this.transfers.size) throw new Error("SSH terminal is busy");
    if (this.ownerSessionId !== agentSessionId && (this.ownerSessionId || this.transport.members.size > 1)) {
      throw new Error("SSH connection belongs to another task or has other manual terminals");
    }
    const oldOwner = this.ownerSessionId;
    this.ownerSessionId = agentSessionId;
    this.mode = "agent-controlled";
    this.agentSessionId = agentSessionId;
    this.emit({ type: "snapshot", snapshot: this.snapshot() });
    if (oldOwner !== agentSessionId) emitSSHRegistryChange(oldOwner);
  }

  takeControl(): void { this.releaseAgent(false); }
  unbindAgent(): void { this.releaseAgent(this.transport.members.size === 1); }

  private releaseAgent(clearOwner: boolean): void {
    if (this.execution || this.transfers.size) throw new Error("SSH terminal is busy");
    const oldOwner = this.ownerSessionId;
    this.mode = "independent";
    delete this.agentSessionId;
    if (clearOwner) delete this.ownerSessionId;
    this.emit({ type: "snapshot", snapshot: this.snapshot() });
    if (clearOwner && oldOwner) emitSSHRegistryChange(oldOwner);
  }

  clearOutput(): void { this.output = ""; this.emit({ type: "clear" }); }

  stopExecution(): Promise<void> {
    if (!this.execution) throw new Error("No SSH command is running");
    return this.execution.interrupt("SSH command interrupted by user");
  }

  beginTransfer(): { signal: AbortSignal; release: () => void } {
    if (!this.connected) throw new Error("SSH is disconnected");
    const controller = new AbortController();
    this.transfers.add(controller);
    this.emit({ type: "transfers", transfers: this.transfers.size });
    return {
      signal: controller.signal,
      release: () => {
        if (this.transfers.delete(controller)) this.emit({ type: "transfers", transfers: this.transfers.size });
      },
    };
  }

  async withTransfer<T>(work: (sftp: SFTPWrapper, signal: AbortSignal) => Promise<T>): Promise<T> {
    const lease = this.beginTransfer();
    try {
      const sftp = await this.sftp();
      lease.signal.throwIfAborted();
      return await work(sftp, lease.signal);
    } finally { lease.release(); }
  }

  async sftp(): Promise<SFTPWrapper> {
    if (!this.connected || !this.lifetime) throw new Error("SSH is disconnected");
    const { signal } = this.lifetime;
    // Do not cancel another tab's shared SFTP handshake when this tab closes.
    const pending = Promise.withResolvers<SFTPWrapper>();
    const cancel = () => pending.reject(new Error("SSH is disconnected"));
    signal.addEventListener("abort", cancel, { once: true });
    try {
      this.transport.sftp().then(pending.resolve, pending.reject);
      const result = await pending.promise;
      signal.throwIfAborted();
      return result;
    } finally { signal.removeEventListener("abort", cancel); }
  }

  async forwardOut(host: string, port: number): Promise<ClientChannel> {
    if (!this.client || !this.connected || !this.lifetime) throw new Error("SSH is disconnected");
    if (!host.trim() || /[\s\0/]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid SSH forwarding destination");
    const { client, lifetime } = this;
    return requestSSHChannel<ClientChannel>({
      label: "SSH forward", signal: lifetime.signal,
      open: done => client.forwardOut("127.0.0.1", 0, host, port, done),
      close: channel => channel.close(),
      ready: channel => {
        const cancel = () => channel.close();
        lifetime.signal.addEventListener("abort", cancel, { once: true });
        channel.once("close", () => lifetime.signal.removeEventListener("abort", cancel));
      },
    });
  }

  private disconnect(error?: Error, notice?: SSHNotice): void {
    const channel = this.channel;
    this.channel = undefined;
    this.client = undefined;
    this.connected = false;
    this.lifetime?.abort();
    this.lifetime = undefined;
    this.connecting = undefined;
    // A rejected replacement shell does not mean the transport died. Keep the
    // authenticated connection until the user explicitly retries or closes it.
    if (notice !== "shellUnavailable") this.transport.detach(this.id);
    channel?.close();
    if (this.transfers.size) {
      for (const controller of this.transfers) controller.abort();
      this.transfers.clear();
      this.emit({ type: "transfers", transfers: 0 });
    }
    if (this.execution) {
      const reason = this.execution.interrupted ? this.execution.interrupted + ". " : "";
      this.execution.finish(new Error(reason + (error?.message ?? "SSH session closed") + ". Remote process state is unknown. Nothing was replayed."));
    }
    this.status(notice, error);
  }

  close(): void { this.disconnect(); }

  dispose(): void {
    this.transport.members.delete(this.id);
    this.close();
    this.listeners.clear();
  }
}

type RegistryListener = (ownerSessionId?: string) => void;
declare global { var __pioraSSHSessions: Map<string, SSHSession> | undefined; var __pioraSSHRegistryListeners: Set<RegistryListener> | undefined; }
const sessions = globalThis.__pioraSSHSessions ??= new Map<string, SSHSession>();
const registryListeners = globalThis.__pioraSSHRegistryListeners ??= new Set<RegistryListener>();
function emitSSHRegistryChange(ownerSessionId?: string): void { for (const listener of registryListeners) { try { listener(ownerSessionId); } catch { /* detached observer */ } } }
export function subscribeSSHRegistry(listener: RegistryListener): () => void { registryListeners.add(listener); return () => registryListeners.delete(listener); }
export function createSSHSession(options: SSHConnectionOptions, identity?: { hostId?: string; hostName?: string; ownerSessionId?: string }): SSHSession {
  const session = new SSHSession(options, identity); sessions.set(session.id, session); emitSSHRegistryChange(session.ownerSessionId); return session;
}
export async function duplicateSSHSession(source: SSHSession): Promise<SSHSession> {
  return source.duplicate();
}
export function listSSHSessions(): SSHSessionSnapshot[] { return [...sessions.values()].map(session => session.snapshot()); }
export function listSSHSessionsForOwner(ownerSessionId?: string): SSHSessionSnapshot[] { return [...sessions.values()].filter(session => session.ownerSessionId === ownerSessionId).map(session => session.snapshot()); }
export function listSSHSessionSummariesForAgent(agentSessionId: string): SSHSessionSummary[] {
  return [...sessions.values()].filter(session => session.agentSessionId === agentSessionId).map(session => { const { output: _output, ...summary } = session.snapshot(); void _output; return summary; });
}
export function getSSHSession(id: string): SSHSession | undefined { return sessions.get(id); }
export function closeSSHSession(id: string): void { const session = sessions.get(id); if (!session) return; session.dispose(); sessions.delete(id); emitSSHRegistryChange(session.ownerSessionId); }
export function getSSHSessionsForAgent(agentSessionId: string): SSHSession[] { return [...sessions.values()].filter(session => session.agentSessionId === agentSessionId); }
export function getSSHSessionForAgent(agentSessionId: string): SSHSession | undefined {
  for (const session of sessions.values()) if (session.agentSessionId === agentSessionId) return session;
  return undefined;
}
