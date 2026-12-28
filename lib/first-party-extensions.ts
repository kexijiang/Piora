import { APP_DISPLAY_NAME } from "./branding";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export interface FirstPartyExtensionDescriptor {
  id: string;
  fileName: string;
  name: string;
  description: string;
  profiles: readonly ("normal" | "device-control")[];
  /** Core capabilities stay enabled in settings; runtime loading remains best-effort. */
  required?: boolean;
  /** Optional first-party extensions may stay unloaded until the user enables them. */
  defaultEnabled?: boolean;
}

export const FIRST_PARTY_EXTENSIONS: readonly FirstPartyExtensionDescriptor[] = [
  {
    id: "piora:intelligent-ui", fileName: "piora-intelligent-ui.ts", name: `${APP_DISPLAY_NAME} Intelligent UI`,
    description: "Optional declarative calculators and comparison cards controlled by Laboratory settings.",
    profiles: ["normal"], required: true,
  },
  {
    id: "piora:subagent", fileName: "piora-subagent.ts", name: `${APP_DISPLAY_NAME} Subagents`,
    description: "Independent delegated tasks, parallel execution, background results and follow-up messages. Controlled by the Subagents switch in Laboratory settings.",
    profiles: ["normal"], required: true,
  },
  {
    id: "piora:workflows", fileName: "piora-workflows.ts", name: `${APP_DISPLAY_NAME} Plan and Goal`,
    description: "Explicit planning and goal workflows with durable review, progress and bounded continuation.",
    profiles: ["normal"], required: true,
  },
  {
    id: "piora:side-chat", fileName: "piora-side-chat.ts", name: `${APP_DISPLAY_NAME} Side Chat`,
    description: "Read-only parent conversation inspection for parallel side chats. Controlled by the Side Chat switch in Laboratory settings.",
    profiles: ["normal"], required: true,
  },
  {
    id: "piora:theme", fileName: "piora-theme.ts", name: `${APP_DISPLAY_NAME} Theme`,
    description: "Use /Theme followed by a description to generate, preview and install a Three.js wallpaper.",
    profiles: ["normal"],
  },
  {
    id: "piora:meme", fileName: "piora-meme.ts", name: `${APP_DISPLAY_NAME} Memes`,
    description: "Bridge the pinned DSH Meme desktop plugin for search, sending, learning and library maintenance.",
    profiles: ["normal"],
  },
  {
    id: "piora:computer", fileName: "piora-computer.ts", name: `${APP_DISPLAY_NAME} Computer Control`,
    description: "Optional Windows desktop control with winapp CLI UIA pattern actions and Windows-MCP visual fallback. Requires uv; Windows-MCP downloads on first connection.",
    profiles: ["normal"], defaultEnabled: false,
  },
  {
    id: "piora:file-changes",
    fileName: "piora-file-changes.ts",
    name: `${APP_DISPLAY_NAME} File Changes`,
    description: "Captures per-operation file diffs for the conversation timeline.",
    profiles: ["normal"],
    required: true,
  },
  {
    id: "piora:browser",
    fileName: "piora-browser.ts",
    name: `${APP_DISPLAY_NAME} Browser`,
    description: "Private headless browser and page inspection tools.",
    profiles: ["normal"],
    required: true,
  },
  {
    id: "piora:shell-guard",
    fileName: "piora-shell-guard.ts",
    name: `${APP_DISPLAY_NAME} Shell Guard`,
    description: "Applies a default timeout to shell tool commands and blocks server, watch, and interactive commands that would hang the task.",
    profiles: ["normal"],
    required: true,
  },
  {
    id: "piora:ssh",
    fileName: "piora-ssh.ts",
    name: `${APP_DISPLAY_NAME} SSH`,
    description: "Task-scoped remote terminals and file operations for connected SSH hosts.",
    profiles: ["normal"],
    required: true,
  },
  {
    id: "piora:harmony",
    fileName: "piora-harmony.ts",
    name: `${APP_DISPLAY_NAME} Harmony`,
    description: "Approved OpenHarmony device inspection and control tools.",
    profiles: ["normal", "device-control"],
    required: true,
  },
  {
    id: "piora:vision-agent",
    fileName: "piora-vision-agent.ts",
    name: `${APP_DISPLAY_NAME} Visual Agent`,
    description: "Lets text-only primary models inspect images through a user-selected multimodal model.",
    profiles: ["normal"],
    required: true,
  },
  {
    id: "piora:automations",
    fileName: "piora-automations.ts",
    name: `${APP_DISPLAY_NAME} Scheduled Tasks`,
    description: "Recurring chat heartbeats and standalone project task scheduling.",
    profiles: ["normal"],
    required: true,
  },
  {
    id: "piora:room",
    fileName: "piora-room.ts",
    name: `${APP_DISPLAY_NAME} Rooms`,
    description: "Multi-agent room messaging, task coordination, and shared artifacts.",
    profiles: ["normal"],
  },
] as const;

/**
 * Resolve Piora-owned resources independently from the user's project cwd.
 *
 * In a packaged desktop build the tiny launcher lives in `resources/web`,
 * while the complete Next runtime (including `extensions/`) lives inside
 * `resources/web/runtime.asar`. Electron's patched filesystem accepts paths
 * beneath that archive, but `process.cwd()/extensions` points at the empty
 * outer container. The desktop supervisor provides the authoritative root;
 * the candidates keep CLI and unpacked standalone launches working too.
 */
export function firstPartyRuntimeRoot(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const configured = environment.PIORA_WEB_RUNTIME_ROOT?.trim();
  if (configured) return resolve(configured);

  const cwd = process.cwd();
  const candidates = [cwd, join(cwd, "runtime.asar")];
  return candidates.find((candidate) => existsSync(join(candidate, "extensions"))) ?? cwd;
}

export function firstPartyExtensionPath(descriptor: FirstPartyExtensionDescriptor): string {
  return resolve(firstPartyRuntimeRoot(), "extensions", descriptor.fileName);
}

export function getFirstPartyExtensionByPath(path: string): FirstPartyExtensionDescriptor | undefined {
  const candidate = resolve(path).replaceAll("\\", "/");
  return FIRST_PARTY_EXTENSIONS.find((descriptor) => {
    const expected = firstPartyExtensionPath(descriptor).replaceAll("\\", "/");
    return process.platform === "win32"
      ? candidate.toLocaleLowerCase() === expected.toLocaleLowerCase()
      : candidate === expected;
  });
}
