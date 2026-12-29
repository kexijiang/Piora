"use client";

import { createContext, useContext } from "react";
import type { createVirtualRowState } from "@/lib/virtual-row-state";
import { useI18n } from "@/hooks/useI18n";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";
import { ChatDisclosure } from "../ChatDisclosure";
import { useVirtualRowToggle } from "../VirtualRowState";
import { computerStep } from "./computer-step";
import { ToolResultImages } from "./ToolResultImages";
import { ToolRunActiveContext } from "./shared";

// A live row may acquire a different key when its saved entry arrives.
// Keep only user toggles in the owning chat, never frames or tool arguments.
export const ComputerStepStateContext = createContext<ReturnType<typeof createVirtualRowState> | null>(null);

type Props = {
  active?: boolean;
  preparing?: boolean;
  duration?: number;
} & ({ block: ToolCallContent; result?: ToolResultMessage } | { block?: undefined; result: ToolResultMessage });

/** Projected history already keeps media URLs and small structured details.
 * Opening a screenshot never needs to fetch full arguments or a raw UI tree. */
export function ComputerStepCard({ block, result, active, preparing, duration }: Props) {
  const { t } = useI18n();
  const running = useContext(ToolRunActiveContext);
  const id = block ? block.toolCallId : result.toolCallId;
  const chatState = useContext(ComputerStepStateContext);
  const [expanded, setExpanded] = useVirtualRowToggle(`computer:${id}`, false, chatState);
  const step = computerStep(block?.input, result, active ?? running, preparing);
  return <ChatDisclosure className="tool-call-card" triggerClassName="tool-call-toggle"
    data-computer-step={step.action} expanded={expanded} onExpandedChange={setExpanded}
    icon="desktop" label={t(`computerStep.action.${step.action}`)}
    description={[step.backend ?? t("computer.title"), step.route && t(step.route)].filter(Boolean).join(" · ")}
    metadata={<>
      <span className={`chat-disclosure-status${step.tone ? " is-" + step.tone : ""}`}>{t(step.label)}</span>
      {duration !== undefined && <span>{duration}s</span>}
    </>}>
    {step.note && <div className="chat-disclosure-notice">{t(step.note)}</div>}
    {step.recovery && <div className="chat-disclosure-notice">{t("computerStep.refocus")}</div>}
    {step.images.length ? <ToolResultImages images={step.images} />
      : <div className="chat-disclosure-notice">{t(result && !result.isStreaming ? "computerStep.noImage" : "computerStep.private")}</div>}
  </ChatDisclosure>;
}
