export type SystemPromptApplyMode = "append" | "replace";

export interface SystemPromptTemplate {
  id: string;
  name: string;
  prompt: string;
  applyMode?: SystemPromptApplyMode;
  createdAt: string;
  updatedAt: string;
}

export type SystemPromptSelection =
  | { mode: "default" }
  | { mode: "template"; templateId: string };

export interface SessionSystemPromptBinding {
  version: 1;
  revision: number;
  source: SystemPromptSelection["mode"];
  templateId: string | null;
  templateName: string | null;
  prompt: string | null;
  applyMode?: SystemPromptApplyMode;
  promptDeferred?: true;
  appliedAt: string;
}

export interface SystemPromptCatalog {
  templates: SystemPromptTemplate[];
  defaultTemplateId: string | null;
  projectDefaults?: Record<string, string>;
  selectorVisible: boolean;
  maxPromptLength: number;
  maxNameLength: number;
}

/** Compare canonical project roots across Windows path spelling and drive-letter case. */
export function systemPromptProjectKey(projectRoot: string): string {
  if (/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(projectRoot)) {
    const normalized = projectRoot.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    return /^[a-z]:$/.test(normalized) ? normalized + "/" : normalized;
  }
  return projectRoot.replace(/\/+$/, "") || "/";
}

export function systemPromptDefaultForProject(
  catalog: Pick<SystemPromptCatalog, "defaultTemplateId" | "projectDefaults">,
  projectRoot?: string | null,
): string | null {
  return (projectRoot ? catalog.projectDefaults?.[systemPromptProjectKey(projectRoot)] : undefined) ?? catalog.defaultTemplateId;
}
