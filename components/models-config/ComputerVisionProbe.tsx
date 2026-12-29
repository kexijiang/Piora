"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { ComputerVisionResult } from "@/lib/computer/vision-probe";
import type { ModelEntry, ProviderEntry } from "./types";
import styles from "../settings/SettingsPrimitives.module.css";

const copy = {
  "zh-CN": {
    title: "测试电脑视觉", start: "开始测试", cancel: "取消测试", running: "正在测试定位和工具回图…",
    cost: "将向该模型发送最多两次请求，可能计费。只使用合成图片，不读取或操作桌面，也不会修改模型设置。",
    passed: "已通过合成图定位、工具调用和回图定位", native: "原生工具回图", compat: "兼容模式",
    enable: "使用前请勾选“支持图片输入”并保存。", enableBuiltin: "使用前请勾选“支持图片输入”，设置会自动保存。",
    tool: "模型没有按要求调用模拟工具。", target: "首张图的定位未命中。", readback: "工具回图后的定位未命中。",
    request: "请求失败，请检查渠道和模型配置。", authentication: "认证失败，请检查渠道凭据。",
    timeout: "测试超时，请重试。", cancelled: "已取消测试。",
  },
  en: {
    title: "Test desktop vision", start: "Start test", cancel: "Cancel test", running: "Testing targeting and tool images…",
    cost: "Up to two billable requests using synthetic images. This test does not access your desktop or change settings.",
    passed: "Located both targets and called the simulated tool", native: "Native tool images", compat: "Compatibility mode",
    enable: "Enable image input and save before use.", enableBuiltin: "Enable image input before use. This setting saves automatically.",
    tool: "The model did not call the simulated tool correctly.", target: "The model missed the initial target.",
    readback: "The model missed the target in the tool image.", request: "Request failed. Check the provider and model.",
    authentication: "Authentication failed. Check the provider credentials.", timeout: "Test timed out. Try again.", cancelled: "Test cancelled.",
  },
};

export function ComputerVisionProbe({ providerName, modelId, provider, model, disabled, imageEnabled }: {
  providerName: string;
  modelId: string;
  provider?: ProviderEntry;
  model?: ModelEntry;
  disabled?: boolean;
  imageEnabled: boolean;
}) {
  const { locale } = useI18n();
  const c = copy[locale === "zh-CN" ? "zh-CN" : "en"];
  const [state, setState] = useState<"idle" | "confirm" | "busy" | ComputerVisionResult>("idle");
  const active = useRef<AbortController | null>(null);
  // Smart discovery refreshes the draft object and its display metadata.
  // Only invalidate results when the actual provider or request changes.
  const requestOptions = JSON.stringify([
    model?.api ?? provider?.api, model?.baseUrl ?? provider?.baseUrl, provider?.headers, provider?.compat,
    provider?.modelOverrides?.[modelId], model?.compat, model?.reasoning, model?.thinkingLevelMap,
    model?.samplingParams, model?.samplingParamsByThinkingLevel,
  ]);
  useEffect(() => {
    setState("idle");
    return () => { active.current?.abort(); active.current = null; };
  }, [providerName, modelId, provider?.apiKey, requestOptions]);

  async function run() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setState("busy");
    try {
      const response = await fetch("/api/models-config/test", {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(65_000)]),
        body: JSON.stringify({ providerName, modelId, provider, model, computerVisionProbe: true }),
      });
      const result = await response.json() as ComputerVisionResult;
      if (active.current !== controller) return;
      if (!response.ok || !result.stage || (result.ok && result.stage !== "complete")) throw new Error("Invalid probe response");
      setState(result);
    } catch (error) {
      if (active.current !== controller) return;
      setState({ ok: false, stage: "input", latencyMs: 0, transport: "compat",
        error: error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "request" });
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  return <div data-computer-vision-probe style={{ marginTop: 8, fontSize: "var(--text-xs)", overflowWrap: "anywhere" }}>
    {state === "confirm" || state === "busy" ? <>
      <p role="status">{state === "confirm" ? c.cost : c.running}</p>
      {state === "confirm" && <button type="button" className={styles.buttonPrimary} disabled={disabled} onClick={() => void run()}>{c.start}</button>}
      {" "}<button type="button" className={styles.button} onClick={() => {
        active.current?.abort(); active.current = null; setState("idle");
      }}>{c.cancel}</button>
    </> : <>
      <button type="button" className={styles.button} disabled={disabled || !modelId.trim() || !providerName.trim()}
        onClick={() => setState("confirm")}>{c.title}</button>
      {typeof state === "object" && <p role="status">{state.ok
        ? <>{c.passed} · {c[state.transport]} · {state.latencyMs} ms{!imageEnabled && <><br />{model ? c.enable : c.enableBuiltin}</>}</>
        : `${c[state.error ?? "request"] ?? c.request}${state.status && state.status >= 400 ? ` (HTTP ${state.status})` : ""}`}</p>}
    </>}
  </div>;
}
