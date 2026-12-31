import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { NextResponse } from "next/server";
import { invalidateModelsCache } from "@/lib/models-cache";
import { invalidateServicesCache } from "@/lib/rpc-manager";
import { removeStoredCredentialIfType } from "@/lib/provider-credential-store";
import {
  GOOGLE_VERTEX_PROVIDER_ID,
  GoogleVertexValidationError,
  readGoogleVertexConfigSummary,
  saveGoogleVertexCredential,
  validateAndNormalizeGoogleVertexSubmission,
  type GoogleVertexAuthInput,
} from "@/lib/models/google-vertex-auth";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ provider: string }> };

// GET /api/auth/api-key/[provider] — returns auth status (never returns the actual key)
export async function GET(_req: Request, { params }: Params) {
  const { provider } = await params;
  const modelRuntime = await ModelRuntime.create();
  const status = modelRuntime.getProviderAuthStatus(provider);
  const displayName = modelRuntime.getProvider(provider)?.name ?? provider;
  const providerModels = modelRuntime.getModels(provider);
  const models = providerModels.length;
  const vertexConfig = provider === GOOGLE_VERTEX_PROVIDER_ID
    ? readGoogleVertexConfigSummary()
    : undefined;
  const sampleModelId = provider === GOOGLE_VERTEX_PROVIDER_ID
    ? (providerModels.find((m) => m.id.includes("flash"))?.id ?? providerModels[0]?.id)
    : undefined;
  return NextResponse.json({
    provider,
    displayName,
    configured: status.configured,
    source: status.source,
    models,
    ...(vertexConfig ? { vertexConfig } : {}),
    ...(sampleModelId ? { sampleModelId } : {}),
  });
}

// POST /api/auth/api-key/[provider]  body: { apiKey: string } or Google Vertex auth payload
export async function POST(req: Request, { params }: Params) {
  const { provider } = await params;
  try {
    const body = await req.json() as { apiKey?: string } & GoogleVertexAuthInput;

    if (provider === GOOGLE_VERTEX_PROVIDER_ID) {
      const submission = validateAndNormalizeGoogleVertexSubmission(body);
      const modelRuntime = await ModelRuntime.create();
      await saveGoogleVertexCredential(modelRuntime, submission);
      invalidateModelsCache();
      invalidateServicesCache();
      return NextResponse.json({
        success: true,
        vertexConfig: readGoogleVertexConfigSummary(),
      });
    }

    const { apiKey } = body;
    if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
      return NextResponse.json({ error: "apiKey is required" }, { status: 400 });
    }
    const modelRuntime = await ModelRuntime.create();
    let keySubmitted = false;
    await modelRuntime.login(provider, "api_key", {
      notify: () => {},
      prompt: async (prompt) => {
        if (prompt.type === "select") {
          const keyOption = prompt.options.find((option) => option.id === "api-key" || option.id === "bearer-token");
          if (keyOption) return keyOption.id;
          throw new Error(`${provider} requires interactive authentication setup`);
        }
        if (!keySubmitted && prompt.type === "secret") {
          keySubmitted = true;
          return apiKey.trim();
        }
        throw new Error(`${provider} requires additional authentication settings`);
      },
    });
    invalidateModelsCache();
    invalidateServicesCache();
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof GoogleVertexValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

// DELETE /api/auth/api-key/[provider] — removes stored API key
export async function DELETE(_req: Request, { params }: Params) {
  const { provider } = await params;
  try {
    const removal = await removeStoredCredentialIfType(provider, "api_key");
    if (removal.status === "type_mismatch") {
      return NextResponse.json(
        { error: `${provider} is authenticated with OAuth, not an API key` },
        { status: 409 },
      );
    }
    invalidateModelsCache();
    invalidateServicesCache();
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
