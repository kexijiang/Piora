import { stripVTControlCharacters } from "node:util";
import { createSSHForward, type SSHForward } from "./forwarding";
import { cancelSSHJob, listSSHJobs, startSSHJob, type SSHJob } from "./jobs";
import { readSSHSettings, type SSHSettings } from "./settings";
import type { SSHSession } from "./session-manager";

export interface SSHOperationSnapshot {
  settings: SSHSettings;
  forwards: SSHForward[];
  recording: boolean;
  logSize: number;
  logTruncated: boolean;
  logPreview: string;
  jobs: SSHJob[];
}

const logLimit = 1024 * 1024;
const store = Symbol.for("piora.ssh.operations");
type TerminalWithOperations = SSHSession & { [store]?: SSHOperations };

export function operationsFor(session: SSHSession) {
  const terminal = session as TerminalWithOperations;
  return terminal[store] ??= new SSHOperations(session);
}

export function stopSSHExtras(session: SSHSession) {
  (session as TerminalWithOperations)[store]?.stop();
}

class SSHOperations {
  private readonly forwards = new Map<string, ReturnType<typeof createSSHForward>>();
  private recording = false;
  private log = "";
  private truncated = false;

  constructor(private readonly session: SSHSession) {
    let owner = session.ownerSessionId;
    session.subscribe(event => {
      if (event.type === "status" && !event.connected) this.stop();
      if (event.type === "snapshot" && owner !== session.ownerSessionId) {
        this.stop();
        this.clear();
        owner = session.ownerSessionId;
      }
      if (event.type === "output" && this.recording) {
        const text = this.log + event.data;
        if (text.length > logLimit) this.truncated = true;
        this.log = text.slice(-logLimit);
      }
    });
  }

  private clear() { this.log = ""; this.truncated = false; }
  stop() {
    this.recording = false;
    for (const item of this.forwards.values()) item.close();
    this.forwards.clear();
  }

  exportLog() { return stripVTControlCharacters(this.log); }

  snapshot(): SSHOperationSnapshot {
    return {
      settings: readSSHSettings(), forwards: [...this.forwards.values()].map(item => item.snapshot()),
      recording: this.recording, logSize: this.log.length, logTruncated: this.truncated,
      logPreview: stripVTControlCharacters(this.log.slice(-4096)), jobs: listSSHJobs(this.session),
    };
  }

  async run(input: Record<string, unknown>) {
    switch (input.action) {
      case "record":
        if (typeof input.enabled !== "boolean") throw new TypeError("Missing recording state");
        if (input.enabled && !this.session.snapshot().connected) throw new Error("SSH is disconnected");
        this.recording = input.enabled;
        break;
      case "clearLog": this.clear(); break;
      case "forward": {
        if (!this.session.snapshot().connected) throw new Error("SSH is disconnected");
        if (this.forwards.size >= 16) throw new Error("At most 16 active forwards per terminal");
        const item = createSSHForward(this.session, input);
        this.forwards.set(item.id, item);
        try { await item.listen(); }
        catch (error) { this.forwards.delete(item.id); item.close(); throw error; }
        break;
      }
      case "unforward": {
        const item = this.forwards.get(String(input.id));
        if (!item) throw new Error("Forward not found");
        item.close();
        this.forwards.delete(item.id);
        break;
      }
      case "startJob":
        if (this.session.agentSessionId) throw new Error("Switch to manual control before running a command");
        startSSHJob(this.session, input.command as string, input.timeout as number | undefined);
        break;
      case "stopJob": cancelSSHJob(this.session, input.id); break;
      default: throw new TypeError("Unknown SSH operation");
    }
  }
}
