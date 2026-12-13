"use client";

import { useEffect, useId, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { AgentMessage } from "@/lib/types";
import type { SessionProjectGroup } from "@/lib/session-project-groups";
import { AliIcon } from "../AliIcon";
import { BADGE, openStudio } from "./events";
import { getStudio } from "./client";

export function StudioButton({ className, groups }: { className: string; groups: SessionProjectGroup[] }) {
  const { locale } = useI18n();
  const [waiting, setWaiting] = useState(0);
  const [phone, setPhone] = useState("off");
  const description = useId();
  useEffect(() => {
    let pending: AbortController | null = null;
    function update() {
      if (document.hidden) return;
      pending?.abort();
      const request = new AbortController();
      pending = request;
      void getStudio<{ waiting: number; phone?: string }>("badge", {}, request.signal).then(result => {
        if (request.signal.aborted) return;
        setWaiting(result.waiting || 0);
        setPhone(result.phone || "off");
      }).catch(() => {});
    }
    update();
    const timer = window.setInterval(update, 30_000);
    document.addEventListener("visibilitychange", update);
    window.addEventListener(BADGE, update);
    return () => {
      window.clearInterval(timer);
      pending?.abort();
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener(BADGE, update);
    };
  }, []);
  const name = locale === "zh-CN" ? "工作室" : "Studio";
  const sharing = phone === "off" ? "" : phone === "active" ?
    (locale === "zh-CN" ? "手机已连接" : "Phone connected") : (locale === "zh-CN" ? "手机配对中" : "Pairing a phone");
  return <button type="button" className={className} data-studio-open="" aria-label={name}
    title={sharing || undefined} aria-describedby={sharing ? description : undefined}
    onClick={() => openStudio({ projects: groups.map(g => g.preferredCwd) })}>
    <AliIcon name="layers" size={16} /><span>{name}</span>
    {sharing && <span style={{ color:"var(--accent)",display:"inline-flex" }}>
      <AliIcon name="mobile" size={14} /><span hidden id={description}>{sharing}</span>
    </span>}
    {waiting > 0 && <span title={locale === "zh-CN" ? "待处理任务" : "Needs attention"} style={{
      marginLeft: "auto", fontSize: "var(--text-xs)", borderRadius: "var(--radius-control)", padding: "1px 6px",
      background: "var(--accent-subtle)", color: "var(--accent)", fontVariantNumeric: "tabular-nums",
    }}>{waiting}</span>}
  </button>;
}

function visibleText(message?: AgentMessage) {
  if (!message || (message.role !== "user" && message.role !== "assistant")) return "";
  return typeof message.content === "string" ? message.content :
    message.content.map(block => block.type === "text" ? block.text : "").filter(Boolean).join("\n");
}

export function SaveTurn({ question, reply, sessionId }: { question?: AgentMessage; reply: AgentMessage; sessionId?: string }) {
  const { locale } = useI18n();
  if (reply.role !== "assistant" || reply.stopReason === "error" || reply.stopReason === "aborted" ||
    reply.content.some(block => block.type === "toolCall") || !reply.content.some(block => block.type === "text" && block.text.trim())) return null;
  const label = locale === "zh-CN" ? "保存到工作室" : "Save to Studio";
  return <button type="button" data-studio-capture="" className="message-delete-button" title={label}
    aria-label={label} onClick={() => openStudio({ seed: { sessionId, text: visibleText(question), reply: visibleText(reply) } })}>
    <AliIcon name="appstore-add" size={14} />
  </button>;
}
