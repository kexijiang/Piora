import { randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { Client, SFTPWrapper } from "ssh2";
import { authenticateSSH } from "./connection";
import type { SSHConnectionOptions } from "./types";

type OnDisconnect = (error: Error) => void;

/** One authenticated SSH connection. A terminal's channel has a shorter lifetime
 * than its membership: explicitly disconnected tabs can rejoin their siblings. */
export class SSHTransport {
  readonly id = randomUUID();
  readonly members = new Set<string>();
  private readonly attached = new Map<string, OnDisconnect>();
  private client?: Client;
  private connecting?: Promise<Client>;
  private abort?: AbortController;
  private files?: Promise<SFTPWrapper>;
  fingerprint?: string;

  constructor(private readonly options: SSHConnectionOptions) {}

  attach(id: string, onDisconnect: OnDisconnect): Promise<Client> {
    this.attached.set(id, onDisconnect);
    if (this.client) return Promise.resolve(this.client);
    if (this.connecting) return this.connecting;
    const abort = new AbortController();
    this.abort = abort;
    this.connecting = this.dial(abort).finally(() => {
      if (this.abort === abort) this.connecting = undefined;
    });
    return this.connecting;
  }

  private async dial(abort: AbortController): Promise<Client> {
    const { client, fingerprint } = await authenticateSSH(this.options, abort.signal);
    if (abort.signal.aborted) {
      client.destroy();
      throw new Error("SSH connection cancelled");
    }
    this.client = client;
    this.fingerprint = fingerprint;
    const lost = (error = new Error("SSH connection closed")) => {
      if (this.client !== client) return;
      const listeners = [...this.attached.values()];
      this.attached.clear();
      this.reset();
      for (const notify of listeners) notify(error);
      client.destroy();
    };
    client.on("error", lost);
    client.once("close", () => lost());
    return client;
  }

  detach(id: string): void {
    this.attached.delete(id);
    if (this.attached.size > 0) return;
    const client = this.client;
    this.reset();
    client?.end();
  }

  private reset(): void {
    this.abort?.abort();
    this.abort = undefined;
    this.connecting = undefined;
    this.client = undefined;
    this.files = undefined;
  }

  sftp(): Promise<SFTPWrapper> {
    if (!this.client || !this.abort) return Promise.reject(new Error("SSH is disconnected"));
    if (this.files) return this.files;
    const client = this.client;
    const reset = () => { if (this.files === files) this.files = undefined; };
    const files = requestSSHChannel<SFTPWrapper>({
      label: "SFTP", signal: this.abort.signal,
      open: done => client.sftp(done),
      close: result => result.end(),
      ready: result => {
        result.on("error", reset);
        result.once("close", reset);
        result.once("end", reset);
      },
    });
    this.files = files;
    void files.catch(reset);
    return files;
  }
}

/** ssh2 has no per-request cancel method. Settle the waiter on timeout/abort and
 * dispose a late channel without closing the client used by other terminals. */
export function requestSSHChannel<T extends EventEmitter>({ label, signal, open, close, ready }: {
  label: string;
  signal: AbortSignal;
  open: (done: (error: Error | undefined, value: T) => void) => void;
  close: (value: T) => void;
  ready?: (value: T) => void;
}): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    };
    const fail = (error: unknown) => { cleanup(); reject(error); };
    const cancel = () => fail(new Error(label + " request cancelled"));
    const timer = setTimeout(() => fail(new Error(label + " request timed out")), 15_000);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      open((error, channel) => {
        if (error) return fail(error);
        if (settled) {
          channel.on("error", () => { /* detached channel */ });
          close(channel);
          return;
        }
        cleanup();
        // Install event handlers synchronously: one SSH packet can contain
        // both the request success and the first channel data or close.
        ready?.(channel);
        resolve(channel);
      });
    } catch (error) { fail(error); }
  });
}
