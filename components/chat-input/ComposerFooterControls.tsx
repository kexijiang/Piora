"use client";

import React from "react";
import { useI18n } from "@/hooks/useI18n";
import { runningSendCopy, runningSendHelpKey, runningSendModes, type RunningSendMode } from "@/hooks/useRunningSendMode";
import { useAnchoredMenuPosition } from "@/hooks/useAnchoredMenuPosition";
import { AliIcon } from "../AliIcon";

export interface AttachmentAddMenuProps {
  menuRef: React.RefObject<HTMLDivElement | null>;
  open: boolean;
  canAttachFiles: boolean;
  hasAttachments: boolean;
  workflowEnabled?: boolean;
  planWorkflowActive?: boolean;
  goalWorkflowActive?: boolean;
  workflowDisabled?: boolean;
  onToggle: () => void;
  onAttachFiles: () => void;
  onAttachFolder: () => void;
  onOpenBackgroundTasks?: () => void;
  onTogglePlanWorkflow?: () => void;
  onStartGoalWorkflow?: () => void;
}

export function AttachmentAddMenu({
  menuRef,
  open,
  canAttachFiles,
  hasAttachments,
  workflowEnabled = false,
  planWorkflowActive = false,
  goalWorkflowActive = false,
  workflowDisabled = false,
  onToggle,
  onAttachFiles,
  onAttachFolder,
  onOpenBackgroundTasks,
  onTogglePlanWorkflow,
  onStartGoalWorkflow,
}: AttachmentAddMenuProps) {
  const { t } = useI18n();
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const position = useAnchoredMenuPosition(triggerRef, open, 330);
  const focusOnOpen = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!position) return;
    if (!focusOnOpen.current) {
      menuRef.current?.querySelector('[role="menu"] button:focus')?.scrollIntoView({ block: "nearest" });
      return;
    }
    focusOnOpen.current = false;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menu"] button:enabled')?.focus();
  }, [position, menuRef]);
  const canOpen = canAttachFiles || workflowEnabled || !!onOpenBackgroundTasks;
  return (
    <div ref={menuRef} className="composer-add-control" onKeyDown={(event) => {
      if (!open) return;
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menu"] button:enabled'));
        if (!buttons.length) return;
        event.preventDefault();
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" || (index < 0 && event.key === "ArrowUp") ? buttons.length - 1
          : (index + buttons.length + (event.key === "ArrowUp" ? -1 : 1)) % buttons.length;
        buttons[next].focus();
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onToggle();
      triggerRef.current?.focus();
    }}>
      {open && position && (
        <div className="composer-add-menu" role="menu" aria-label={t("chat.addMenu")} style={position}>
          {canAttachFiles && (
            <>
              <div className="composer-add-menu-title">{t("chat.add")}</div>
              <button
                type="button"
                role="menuitem"
                className="composer-add-option"
                onClick={onAttachFiles}
              >
                <span className="composer-add-option-icon"><AliIcon name="attachment" size={15} /></span>
                <span className="composer-add-option-copy">
                  <strong>{t("chat.attachFiles")}</strong>
                  <small>{t("chat.attachFilesDescription")}</small>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="composer-add-option"
                onClick={onAttachFolder}
              >
                <span className="composer-add-option-icon"><AliIcon name="folder-open" size={15} /></span>
                <span className="composer-add-option-copy">
                  <strong>{t("chat.attachFolder")}</strong>
                  <small>{t("chat.attachFolderDescription")}</small>
                </span>
              </button>
            </>
          )}
          {workflowEnabled && (onTogglePlanWorkflow || onStartGoalWorkflow) && (
            <>
              <div className="composer-add-menu-title" style={canAttachFiles ? { marginTop: 4, paddingTop: 6, borderTop: "1px solid var(--border-soft)" } : undefined}>
                {t("workflow.mode")}
              </div>
              {onTogglePlanWorkflow && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={planWorkflowActive}
                  data-testid="composer-add-plan-mode"
                  className="composer-add-option"
                  disabled={workflowDisabled}
                  onClick={onTogglePlanWorkflow}
                >
                  <span className="composer-add-option-icon"><AliIcon name="list-check" size={15} /></span>
                  <span className="composer-add-option-copy">
                    <strong>{t("workflow.menu.planMode")}</strong>
                    <small>{t("workflow.help.plan")}</small>
                  </span>
                  {planWorkflowActive && <AliIcon name="check" size={14} style={{ color: "var(--accent)", flexShrink: 0 }} />}
                </button>
              )}
              {onStartGoalWorkflow && (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="composer-add-goal-mode"
                  className="composer-add-option"
                  disabled={workflowDisabled}
                  onClick={onStartGoalWorkflow}
                >
                  <span className="composer-add-option-icon"><AliIcon name="target" size={15} /></span>
                  <span className="composer-add-option-copy">
                    <strong>{t("workflow.menu.goalMode")}</strong>
                    <small>{t("workflow.help.goal")}</small>
                  </span>
                  {goalWorkflowActive && <AliIcon name="check" size={14} style={{ color: "var(--accent)", flexShrink: 0 }} />}
                </button>
              )}
            </>
          )}
          {onOpenBackgroundTasks && (
            <button type="button" role="menuitem" className="composer-add-option"
              onClick={() => {
                onToggle();
                triggerRef.current?.focus();
                onOpenBackgroundTasks();
              }}>
              <span className="composer-add-option-icon"><AliIcon name="terminal" size={15} /></span>
              <span className="composer-add-option-copy"><strong>{t("backgroundTask.drawerTitle")}</strong></span>
            </button>
          )}
        </div>
      )}
      <button
        ref={triggerRef}
        type="button"
        className={`composer-add-trigger${open ? " is-open" : ""}${hasAttachments ? " has-attachments" : ""}`}
        data-testid="composer-add-trigger"
        onClick={event => {
          focusOnOpen.current = !open && event.detail === 0;
          onToggle();
        }}
        disabled={!canOpen}
        title={t("chat.add")}
        aria-label={t("chat.add")}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <AliIcon name="plus" size={15} />
      </button>
    </div>
  );
}

export interface VoiceInputControlProps {
  voiceListening: boolean;
  transcribing: boolean;
  error: string | null;
  shortcut: string;
  onToggle: () => void;
}

export function VoiceInputControl({
  voiceListening,
  transcribing,
  error,
  shortcut,
  onToggle,
}: VoiceInputControlProps) {
  const { t } = useI18n();
  return (
    <>
      <button
        type="button"
        className={`voice-input-button${voiceListening ? " is-listening" : ""}${transcribing ? " is-transcribing" : ""}${error ? " is-error" : ""}`}
        onClick={onToggle}
        disabled={transcribing}
        aria-pressed={voiceListening}
        aria-label={voiceListening ? t("chat.stopVoiceInput") : t("chat.startVoiceInput")}
        title={shortcut
          ? t("chat.voiceInputShortcutHint", {
              action: voiceListening ? t("chat.stopVoiceInput") : t("chat.startVoiceInput"),
              shortcut,
            })
          : voiceListening ? t("chat.stopVoiceInput") : t("chat.startVoiceInput")}
      >
        <AliIcon name="microphone" size={15} />
      </button>
      {(voiceListening || transcribing || error) && (
        <span
          className={`voice-input-status${error ? " is-error" : ""}`}
          role="status"
          aria-live="polite"
        >
          {voiceListening
            ? t("chat.voiceListening")
            : transcribing
              ? t("chat.voiceTranscribing")
              : error === "permission"
                ? t("chat.voicePermissionDenied")
                : error === "microphone"
                  ? t("chat.voiceMicrophoneUnavailable")
                  : error === "no-speech"
                    ? t("chat.voiceNoSpeech")
                    : t("chat.voiceInputFailed")}
        </span>
      )}
    </>
  );
}

export interface StreamingSubmitControlProps {
  canQueueStreamingMessage: boolean;
  canInterrupt: boolean;
  runningSendMode: RunningSendMode;
  interruptPreserveBackground?: boolean;
  sendModeMenuId: string;
  sendModeButtonRef: React.RefObject<HTMLDivElement | null>;
  sendModeMenuRef: React.RefObject<HTMLDivElement | null>;
  sendModeHoverDismissedRef: React.MutableRefObject<boolean>;
  keepSendModeOpen: () => void;
  closeSendModeMenu: () => void;
  scheduleSendModeClose: () => void;
  openSendModeMenu: (focus?: boolean) => void;
  onSubmitStreamingMessage: () => void;
  onSendQueued: (mode: RunningSendMode) => Promise<void>;
  onAbort: () => void;
}

export function StreamingSubmitControl({
  canQueueStreamingMessage,
  canInterrupt,
  runningSendMode,
  interruptPreserveBackground = false,
  sendModeMenuId,
  sendModeButtonRef,
  sendModeMenuRef,
  sendModeHoverDismissedRef,
  keepSendModeOpen,
  closeSendModeMenu,
  scheduleSendModeClose,
  openSendModeMenu,
  onSubmitStreamingMessage,
  onSendQueued,
  onAbort,
}: StreamingSubmitControlProps) {
  const { t } = useI18n();
  const primary = runningSendCopy[runningSendMode];
  const primaryHelp = runningSendHelpKey(runningSendMode, interruptPreserveBackground);
  const alternatives = runningSendModes.filter(mode =>
    mode !== runningSendMode && (canInterrupt || mode === "steer" || mode === "next_turn"));
  return (
    <div className="streaming-action-control">
      {canQueueStreamingMessage ? (
        <div
          ref={sendModeButtonRef}
          className="streaming-send-button"
          data-interruptible={canInterrupt || undefined}
          onPointerEnter={keepSendModeOpen}
          onPointerLeave={() => { sendModeHoverDismissedRef.current = false; scheduleSendModeClose(); }}
        >
          <button
            type="button"
            className="streaming-action-primary"
            onClick={onSubmitStreamingMessage}
            title={t(primaryHelp)}
            aria-label={t(primary.label)}
          >
            <span>{t(primary.label)}</span>
            {alternatives.map(mode => (
              <span key={mode} aria-hidden="true">{t(runningSendCopy[mode].label)}</span>
            ))}
            <AliIcon name="send" size={15} />
          </button>
          <button
            type="button"
            className="streaming-mode-picker"
            aria-controls={sendModeMenuId}
            aria-label={t("settings.runningSendMode")}
            aria-haspopup="menu"
            onPointerEnter={(event) => { if (event.pointerType === "mouse" && !sendModeHoverDismissedRef.current) openSendModeMenu(); }}
            onClick={(event) => openSendModeMenu(event.detail === 0)}
            onKeyDown={(event) => { if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); openSendModeMenu(true); } }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="m6 15 6-6 6 6" />
            </svg>
          </button>
          <div
            id={sendModeMenuId}
            ref={sendModeMenuRef}
            popover="auto"
            role="menu"
            aria-label={t("settings.runningSendMode")}
            className="streaming-mode-menu"
            onPointerEnter={keepSendModeOpen}
            onPointerLeave={scheduleSendModeClose}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeSendModeMenu();
                sendModeButtonRef.current?.querySelector<HTMLButtonElement>(".streaming-mode-picker")?.focus();
                return;
              }
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-mode]"));
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length]?.focus();
            }}
          >
            <div className="streaming-mode-actions">
              {[...alternatives.reverse(), runningSendMode].map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="menuitem"
                  data-mode={mode}
                  aria-describedby={`${sendModeMenuId}-${mode}-help`}
                  onClick={() => {
                    closeSendModeMenu();
                    void onSendQueued(mode);
                  }}
                >
                  <span>{t(runningSendCopy[mode].label)}</span>
                  <AliIcon name="send" size={15} />
                  <span hidden id={`${sendModeMenuId}-${mode}-help`}>{t(runningSendHelpKey(mode, interruptPreserveBackground))}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="streaming-mode-collapse"
              aria-label={t("settings.runningSendMode")}
              onClick={closeSendModeMenu}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={onAbort}
          title={t("chat.stopAgent")}
          aria-label={t("chat.stopAgent")}
          className="streaming-stop-button"
        >
          <AliIcon name="stop" size={15} />
        </button>
      )}
    </div>
  );
}
