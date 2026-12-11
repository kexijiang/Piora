import { NextResponse } from "next/server";

import { invalidateServicesCache, reloadAllNormalSessionSystemPrompts } from "@/lib/rpc-manager";
import { ModelRequestCwdError, resolveModelRequestCwd } from "@/lib/model-runtime-context";
import { resolveProject } from "@/lib/worktree";
import { systemPromptProjectKey } from "@/lib/system-prompt-types";
import {
  createSystemPromptTemplate,
  deleteSystemPromptTemplate,
  readSystemPromptConfig,
  setDefaultSystemPromptTemplate,
  setProjectSystemPromptTemplate,
  setSystemPromptSelectorVisible,
  SYSTEM_PROMPT_MAX_LENGTH,
  SYSTEM_PROMPT_TEMPLATE_NAME_MAX_LENGTH,
  updateSystemPromptTemplate,
  writeSystemPromptConfig,
  type SystemPromptConfig,
} from "@/lib/system-prompt-config";

function response(config: SystemPromptConfig, extra?: { reloadedSessions?: number; deferredSessions?: number; projectRoot?: string }) {
  const defaultTemplate = config.templates.find((template) => template.id === config.defaultTemplateId);
  return NextResponse.json({
    templates: config.templates,
    defaultTemplateId: config.defaultTemplateId,
    projectDefaults: config.projectDefaults ?? {},
    selectorVisible: config.selectorVisible,
    prompt: defaultTemplate?.prompt ?? null,
    updatedAt: config.updatedAt,
    maxLength: SYSTEM_PROMPT_MAX_LENGTH,
    maxPromptLength: SYSTEM_PROMPT_MAX_LENGTH,
    maxNameLength: SYSTEM_PROMPT_TEMPLATE_NAME_MAX_LENGTH,
    ...extra,
  });
}

async function finishMutation(config: SystemPromptConfig) {
  invalidateServicesCache();
  return response(config, await reloadAllNormalSessionSystemPrompts());
}

export async function GET(request: Request) {
  const projectCwd = request?.url ? new URL(request.url).searchParams.get("projectCwd") : null;
  if (!projectCwd) return response(readSystemPromptConfig());
  try {
    const { projectRoot } = await resolveProject(await resolveModelRequestCwd(projectCwd));
    return response(readSystemPromptConfig(), { projectRoot });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: error instanceof ModelRequestCwdError ? error.status : 400 });
  }
}

/** Backward-compatible global default mutation. */
export async function PUT(request: Request) {
  try {
    const body = await request.json() as { prompt?: unknown };
    if (body.prompt !== null && typeof body.prompt !== "string") {
      return NextResponse.json({ error: "System prompt must be a string or null." }, { status: 400 });
    }
    return await finishMutation(writeSystemPromptConfig(body.prompt as string | null));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { name?: unknown; prompt?: unknown; applyMode?: unknown };
    return await finishMutation(createSystemPromptTemplate(body.name, body.prompt, undefined, {
      applyMode: body.applyMode,
    }));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json() as {
      id?: unknown;
      name?: unknown;
      prompt?: unknown;
      applyMode?: unknown;
      selectorVisible?: unknown;
      defaultTemplateId?: unknown;
      projectCwd?: unknown;
      projectDefaultTemplateId?: unknown;
    };
    if (Object.hasOwn(body, "selectorVisible")) {
      return response(setSystemPromptSelectorVisible(body.selectorVisible));
    }
    if (Object.hasOwn(body, "projectDefaultTemplateId")) {
      if (typeof body.projectCwd !== "string" || !body.projectCwd.trim()) throw new Error("A project directory is required.");
      const projectKey = systemPromptProjectKey(body.projectCwd);
      if (body.projectDefaultTemplateId === null && Object.hasOwn(readSystemPromptConfig().projectDefaults ?? {}, projectKey)) {
        return response(setProjectSystemPromptTemplate(projectKey, null), { projectRoot: projectKey });
      }
      const { projectRoot } = await resolveProject(await resolveModelRequestCwd(body.projectCwd));
      return response(setProjectSystemPromptTemplate(projectRoot, body.projectDefaultTemplateId), { projectRoot });
    }
    const config = Object.hasOwn(body, "defaultTemplateId")
      ? setDefaultSystemPromptTemplate(body.defaultTemplateId)
      : updateSystemPromptTemplate(body.id, {
          name: body.name,
          prompt: body.prompt,
          applyMode: body.applyMode,
        });
    return await finishMutation(config);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  try {
    const body = await request.json() as { id?: unknown };
    return await finishMutation(deleteSystemPromptTemplate(body.id));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
