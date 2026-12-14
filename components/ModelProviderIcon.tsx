"use client";

import dynamic from "next/dynamic";
import { Suspense, type ComponentType, type CSSProperties } from "react";

type IconProps = { size?: number | string; style?: CSSProperties };
type IconComponent = ComponentType<IconProps>;

// Both the dynamic loader and the outer Suspense boundary must be able to
// paint before a brand chunk arrives. The placeholder itself cannot suspend.
function ProviderPlaceholder() {
  return (
    <svg data-model-placeholder="" style={{ width: "var(--provider-glyph-size)", height: "var(--provider-glyph-size)" }}
      viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
      <path d="m8 1.5 6.5 3.6L8 8.7 1.5 5.1 8 1.5Zm-6.5 7L8 12.1l6.5-3.6M1.5 11.6 8 15l6.5-3.4" />
    </svg>
  );
}

// Each provider glyph is its own chunk. The composer normally needs one brand;
// eagerly importing the whole catalog made every session pay for dozens of SVG
// component trees before the model picker was opened.
const AnthropicIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Anthropic/components/Mono"), { loading: ProviderPlaceholder });
const AntGroupColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/AntGroup/components/Color"), { loading: ProviderPlaceholder });
const AwsColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Aws/components/Color"), { loading: ProviderPlaceholder });
const AzureColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Azure/components/Color"), { loading: ProviderPlaceholder });
const BaiduColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Baidu/components/Color"), { loading: ProviderPlaceholder });
const CerebrasColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Cerebras/components/Color"), { loading: ProviderPlaceholder });
const CloudflareColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Cloudflare/components/Color"), { loading: ProviderPlaceholder });
const CohereColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Cohere/components/Color"), { loading: ProviderPlaceholder });
const DeepSeekColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/DeepSeek/components/Color"), { loading: ProviderPlaceholder });
const DoubaoColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Doubao/components/Color"), { loading: ProviderPlaceholder });
const FireworksColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Fireworks/components/Color"), { loading: ProviderPlaceholder });
const GithubCopilotIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/GithubCopilot/components/Mono"), { loading: ProviderPlaceholder });
const GoogleColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Google/components/Color"), { loading: ProviderPlaceholder });
const GrokIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Grok/components/Mono"), { loading: ProviderPlaceholder });
const GroqIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Groq/components/Mono"), { loading: ProviderPlaceholder });
const HuggingFaceColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/HuggingFace/components/Color"), { loading: ProviderPlaceholder });
const KimiColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Kimi/components/Color"), { loading: ProviderPlaceholder });
const MetaColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Meta/components/Color"), { loading: ProviderPlaceholder });
const MinimaxColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Minimax/components/Color"), { loading: ProviderPlaceholder });
const MistralColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Mistral/components/Color"), { loading: ProviderPlaceholder });
const ModelScopeIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/ModelScope/components/Mono"), { loading: ProviderPlaceholder });
const MoonshotIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Moonshot/components/Mono"), { loading: ProviderPlaceholder });
const NvidiaColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Nvidia/components/Color"), { loading: ProviderPlaceholder });
const OllamaIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Ollama/components/Mono"), { loading: ProviderPlaceholder });
const OpenAIIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/OpenAI/components/Mono"), { loading: ProviderPlaceholder });
const OpenCodeIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/OpenCode/components/Mono"), { loading: ProviderPlaceholder });
const OpenRouterIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/OpenRouter/components/Mono"), { loading: ProviderPlaceholder });
const PerplexityColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Perplexity/components/Color"), { loading: ProviderPlaceholder });
const QwenColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Qwen/components/Color"), { loading: ProviderPlaceholder });
const SiliconCloudColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/SiliconCloud/components/Color"), { loading: ProviderPlaceholder });
const StepfunIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Stepfun/components/Mono"), { loading: ProviderPlaceholder });
const TencentCloudColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/TencentCloud/components/Color"), { loading: ProviderPlaceholder });
const TogetherColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Together/components/Color"), { loading: ProviderPlaceholder });
const VercelIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Vercel/components/Mono"), { loading: ProviderPlaceholder });
const XAIIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/XAI/components/Mono"), { loading: ProviderPlaceholder });
const XiaomiMiMoIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/XiaomiMiMo/components/Mono"), { loading: ProviderPlaceholder });
const YiColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Yi/components/Color"), { loading: ProviderPlaceholder });
const ZAIIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/ZAI/components/Mono"), { loading: ProviderPlaceholder });
const ZhipuColorIcon = dynamic<IconProps>(() => import("@lobehub/icons/es/Zhipu/components/Color"), { loading: ProviderPlaceholder });
type ModelBrand = keyof typeof MODEL_BRAND_ICONS | "custom";

const MODEL_BRAND_ICONS = {
  anthropic: { Icon: AnthropicIcon, hasColor: false },
  openai: { Icon: OpenAIIcon, hasColor: false },
  google: { Icon: GoogleColorIcon, hasColor: true },
  "ant-ling": { Icon: AntGroupColorIcon, hasColor: true },
  deepseek: { Icon: DeepSeekColorIcon, hasColor: true },
  groq: { Icon: GroqIcon, hasColor: false },
  mistral: { Icon: MistralColorIcon, hasColor: true },
  moonshot: { Icon: MoonshotIcon, hasColor: false },
  kimi: { Icon: KimiColorIcon, hasColor: true },
  minimax: { Icon: MinimaxColorIcon, hasColor: true },
  fireworks: { Icon: FireworksColorIcon, hasColor: true },
  huggingface: { Icon: HuggingFaceColorIcon, hasColor: true },
  cerebras: { Icon: CerebrasColorIcon, hasColor: true },
  openrouter: { Icon: OpenRouterIcon, hasColor: false },
  xai: { Icon: XAIIcon, hasColor: false },
  cloudflare: { Icon: CloudflareColorIcon, hasColor: true },
  vercel: { Icon: VercelIcon, hasColor: false },
  "github-copilot": { Icon: GithubCopilotIcon, hasColor: false },
  aws: { Icon: AwsColorIcon, hasColor: true },
  azure: { Icon: AzureColorIcon, hasColor: true },
  nvidia: { Icon: NvidiaColorIcon, hasColor: true },
  opencode: { Icon: OpenCodeIcon, hasColor: false },
  qwen: { Icon: QwenColorIcon, hasColor: true },
  xiaomi: { Icon: XiaomiMiMoIcon, hasColor: false },
  zai: { Icon: ZAIIcon, hasColor: false },
  zhipu: { Icon: ZhipuColorIcon, hasColor: true },
  cohere: { Icon: CohereColorIcon, hasColor: true },
  perplexity: { Icon: PerplexityColorIcon, hasColor: true },
  together: { Icon: TogetherColorIcon, hasColor: true },
  grok: { Icon: GrokIcon, hasColor: false },
  meta: { Icon: MetaColorIcon, hasColor: true },
  ollama: { Icon: OllamaIcon, hasColor: false },
  baidu: { Icon: BaiduColorIcon, hasColor: true },
  doubao: { Icon: DoubaoColorIcon, hasColor: true },
  siliconcloud: { Icon: SiliconCloudColorIcon, hasColor: true },
  stepfun: { Icon: StepfunIcon, hasColor: false },
  tencent: { Icon: TencentCloudColorIcon, hasColor: true },
  yi: { Icon: YiColorIcon, hasColor: true },
} satisfies Record<string, { Icon: IconComponent; hasColor: boolean }>;

const PROVIDER_BRANDS: Record<string, keyof typeof MODEL_BRAND_ICONS> = {
  anthropic: "anthropic",
  openai: "openai",
  "openai-codex": "openai",
  google: "google",
  "google-vertex": "google",
  "ant-ling": "ant-ling",
  deepseek: "deepseek",
  groq: "groq",
  mistral: "mistral",
  moonshot: "moonshot",
  moonshotai: "moonshot",
  "moonshotai-cn": "moonshot",
  "kimi-coding": "kimi",
  minimax: "minimax",
  "minimax-cn": "minimax",
  fireworks: "fireworks",
  huggingface: "huggingface",
  cerebras: "cerebras",
  openrouter: "openrouter",
  xai: "xai",
  "cloudflare-ai-gateway": "cloudflare",
  "cloudflare-workers-ai": "cloudflare",
  "vercel-ai-gateway": "vercel",
  "github-copilot": "github-copilot",
  "amazon-bedrock": "aws",
  "azure-openai-responses": "azure",
  nvidia: "nvidia",
  opencode: "opencode",
  "opencode-go": "opencode",
  qwen: "qwen",
  dashscope: "qwen",
  bailian: "qwen",
  xiaomi: "xiaomi",
  "xiaomi-token-plan-ams": "xiaomi",
  "xiaomi-token-plan-cn": "xiaomi",
  "xiaomi-token-plan-sgp": "xiaomi",
  zai: "zai",
  "zai-coding-cn": "zai",
  zhipu: "zhipu",
  cohere: "cohere",
  perplexity: "perplexity",
  together: "together",
  grok: "grok",
  meta: "meta",
  "meta-ai": "meta",
  ollama: "ollama",
  baidu: "baidu",
  "baidu-cloud": "baidu",
  doubao: "doubao",
  volcengine: "doubao",
  siliconcloud: "siliconcloud",
  siliconflow: "siliconcloud",
  stepfun: "stepfun",
  tencent: "tencent",
  "tencent-cloud": "tencent",
  yi: "yi",
};

const MODEL_BRAND_HINTS: ReadonlyArray<{
  brand: keyof typeof MODEL_BRAND_ICONS;
  pattern: RegExp;
}> = [
  { brand: "deepseek", pattern: /deep[\s._-]*seek/i },
  { brand: "anthropic", pattern: /(?:^|[\s/._-])(?:claude|anthropic)(?:$|[\s/._-])/i },
  { brand: "openai", pattern: /(?:^|[\s/._-])(?:gpt|chatgpt|codex|openai|o[134])(?:$|[\s/._-]|\d)/i },
  { brand: "google", pattern: /(?:^|[\s/._-])(?:gemini|gemma)(?:$|[\s/._-]|\d)/i },
  { brand: "qwen", pattern: /(?:^|[\s/._-])(?:qwen|tongyi)(?:$|[\s/._-]|\d)/i },
  { brand: "kimi", pattern: /(?:^|[\s/._-])kimi(?:$|[\s/._-]|\d)/i },
  { brand: "moonshot", pattern: /moonshot/i },
  { brand: "mistral", pattern: /(?:mistral|mixtral|codestral|pixtral)/i },
  { brand: "minimax", pattern: /mini[\s._-]*max/i },
  { brand: "xai", pattern: /(?:^|[\s/._-])grok(?:$|[\s/._-]|\d)/i },
  { brand: "meta", pattern: /(?:^|[\s/._-])llama(?:$|[\s/._-]|\d)/i },
  { brand: "zhipu", pattern: /(?:^|[\s/._-])glm(?:$|[\s/._-]|\d)/i },
  { brand: "baidu", pattern: /(?:ernie|wenxin)/i },
  { brand: "doubao", pattern: /doubao/i },
  { brand: "stepfun", pattern: /stepfun|step[-._]?\d/i },
  { brand: "yi", pattern: /(?:^|[\s/._-])yi(?:$|[\s/._-]|\d)/i },
  { brand: "cohere", pattern: /(?:cohere|command[-._\s]?r)/i },
  { brand: "perplexity", pattern: /(?:perplexity|(?:^|[\s/._-])sonar(?:$|[\s/._-]))/i },
];

function normalized(value: string | null | undefined): string {
  return value?.trim().toLocaleLowerCase() ?? "";
}

export function resolveModelBrand(
  provider?: string | null,
  modelId?: string | null,
  modelName?: string | null,
): ModelBrand {
  const modelIdentity = `${normalized(modelId)} ${normalized(modelName)}`.trim();
  for (const hint of MODEL_BRAND_HINTS) {
    if (hint.pattern.test(modelIdentity)) return hint.brand;
  }

  const providerId = normalized(provider);
  const exactProviderBrand = PROVIDER_BRANDS[providerId];
  if (exactProviderBrand) return exactProviderBrand;

  for (const hint of MODEL_BRAND_HINTS) {
    if (hint.pattern.test(providerId)) return hint.brand;
  }
  return "custom";
}

interface ModelProviderIconProps {
  provider?: string | null;
  modelId?: string | null;
  modelName?: string | null;
  size?: number;
  className?: string;
  style?: CSSProperties;
}

export function ModelProviderIcon({
  provider,
  modelId,
  modelName,
  size = 16,
  className,
  style,
}: ModelProviderIconProps) {
  const brand = resolveModelBrand(provider, modelId, modelName);
  const iconDefinition = brand === "custom"
    ? { Icon: ModelScopeIcon, hasColor: false }
    : MODEL_BRAND_ICONS[brand];
  const iconSize = brand === "custom" ? Math.max(10, Math.round(size * 0.72)) : size;

  return (
    <span
      aria-hidden="true"
      className={className}
      data-model-brand={brand}
      style={{
        "--provider-glyph-size": iconSize + "px",
        width: size,
        height: size,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        borderRadius: brand === "custom" ? Math.max(4, Math.round(size * 0.28)) : undefined,
        background: brand === "custom"
          ? "color-mix(in srgb, var(--accent) 11%, var(--bg-panel))"
          : undefined,
        color: brand === "custom" ? "var(--accent)" : "currentColor",
        ...style,
      } as CSSProperties}
    >
      {/* A first-use provider chunk must suspend only this fixed-size glyph,
          never Home's Suspense boundary (which would hide the entire app). */}
      <Suspense fallback={<ProviderPlaceholder />}>
        <iconDefinition.Icon
          size={iconSize}
          style={iconDefinition.hasColor ? undefined : { color: "currentColor" }}
        />
      </Suspense>
    </span>
  );
}
