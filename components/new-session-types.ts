import type { AttachedFile } from "@/hooks/useAgentSession";
import type { AttachedImage } from "./ChatInput";
import type { SystemPromptSelection } from "@/lib/system-prompt-types";
import type { ChatInputOptions } from "@/lib/chat-command-types";

export interface ProjectChoice {
  root: string;
  cwd: string;
}

export interface NewSessionInitialPrompt {
  permissionMode?: import("@/lib/tool-permission-policy").PermissionMode;
  id: string;
  message: string;
  images?: AttachedImage[];
  files?: AttachedFile[];
  systemPromptSelection?: SystemPromptSelection;
  commandInput?: ChatInputOptions;
  retryOfPromptIds?: string[];
}

export interface NewSessionLaunch {
  cwd: string;
  projectRoot: string | null;
  model?: { provider: string; modelId: string };
  prompt: NewSessionInitialPrompt;
}
