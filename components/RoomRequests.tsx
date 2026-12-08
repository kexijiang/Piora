"use client";

import { useEffect, useRef, useState } from "react";
import { isPendingRoomRequest, roomRequestKey, type RoomUiRequest } from "@/lib/room-ui";
import type { ExtensionUiResponse } from "@/lib/types";
import { ExtensionCustomPanel, ExtensionDialog } from "./ExtensionUi";
import { UserInputCard } from "./UserInputCard";
import { useI18n } from "@/hooks/useI18n";
import styles from "./RoomWorkspace.module.css";

function requestLabel(item: RoomUiRequest): string {
  const title = "title" in item.request && typeof item.request.title === "string" ? item.request.title.trim() : "";
  return title ? `${item.memberName} · ${title.slice(0, 36)}` : item.memberName;
}

type ApprovalOutcome = "answered" | "unavailable" | "failed" | "busy";

export function RoomRequests({ requests }: { requests: RoomUiRequest[] }) {
  const { t } = useI18n();
  const [now, setNow] = useState(Date.now);
  const [answered, setAnswered] = useState<Set<string>>(new Set());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [approvingAll, setApprovingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [batchSummary, setBatchSummary] = useState<string | null>(null);
  const batchPending = useRef(false);
  const pending = useRef(new Set<string>());
  const inputQueue = useRef(Promise.resolve());
  const live = useRef(requests);
  live.current = requests;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  const items = requests.filter((item) => isPendingRoomRequest(item, now) && !answered.has(roomRequestKey(item)));
  const item = items.find((candidate) => roomRequestKey(candidate) === selectedKey) ?? items[0];
  if (!item) return error || batchSummary ? (
    <div className={styles.approvalDock}>
      {batchSummary ? <div role="status">{batchSummary}</div> : null}
      {error ? <div className={styles.approvalError} role="alert">{error}</div> : null}
    </div>
  ) : null;

  const request = item.request;
  const key = roomRequestKey(item);
  const confirmItems = items.filter((candidate) => candidate.request.method === "confirm" && candidate.request.toolApproval === true);

  const sendForItem = async (target: RoomUiRequest, body: Record<string, unknown>, settle: boolean): Promise<ApprovalOutcome> => {
    const targetKey = roomRequestKey(target);
    if (pending.current.has(targetKey)) return "busy";
    if (!live.current.some((candidate) => roomRequestKey(candidate) === targetKey && isPendingRoomRequest(candidate, Date.now()))) return "unavailable";
    pending.current.add(targetKey);
    try {
      const response = await fetch(`/api/agent/${encodeURIComponent(target.sessionId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, id: target.request.id }),
      });
      const result = await response.json();
      if (!response.ok || result.success === false) {
        throw new Error(typeof result.error === "string" ? result.error : `HTTP ${response.status}`);
      }
      if (settle) {
        setAnswered((previous) => new Set([...previous, targetKey]));
        if (result.data?.status !== "answered") return "unavailable";
      }
      return "answered";
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setError(previous => [previous, `${requestLabel(target)} · ${detail}`].filter(Boolean).join("\n"));
      return "failed";
    } finally {
      pending.current.delete(targetKey);
    }
  };

  const approveAllConfirm = async () => {
    if (batchPending.current || confirmItems.length < 2) return;
    batchPending.current = true;
    setApprovingAll(true);
    setError(null);
    setBatchSummary(null);
    try {
      const results = await Promise.all(
        confirmItems.map((candidate) => sendForItem(candidate, { type: "extension_ui_response", confirmed: true }, true)),
      );
      setBatchSummary(t("roomUx.approvalBatchResult", {
        answered: results.filter(status => status === "answered").length,
        unavailable: results.filter(status => status === "unavailable").length,
        remaining: results.filter(status => status === "failed" || status === "busy").length,
      }));
    } finally {
      batchPending.current = false;
      setApprovingAll(false);
    }
  };

  const respond = (_: unknown, response: Omit<ExtensionUiResponse, "type" | "id">) => {
    setError(null);
    void sendForItem(item, { ...response, type: "extension_ui_response" }, true).then(outcome => {
      if (outcome === "unavailable") setError(t("roomUx.approvalUnavailable"));
    });
  };
  const titled = "title" in request ? { ...request, title: `${item.memberName} · ${request.title}` } : request;

  return (
    <>
      <div role="status" className={styles.approvalDock} data-room-approval-dock="">
        <div className={styles.approvalDockHeader}>
          <span className={styles.approvalDockTitle}>
            {t("roomUx.approvalsWaiting", { count: items.length })}
          </span>
          {confirmItems.length >= 2 ? (
            <button
              type="button"
              className={styles.approvalBatchButton}
              disabled={approvingAll}
              onClick={() => { void approveAllConfirm(); }}
            >
              {approvingAll ? t("roomUx.approvingAll") : t("roomUx.approveAllConfirm", { count: confirmItems.length })}
            </button>
          ) : null}
        </div>
        {items.length > 1 ? (
          <div className={styles.approvalQueue} role="group" aria-label={t("roomUx.approvalsWaiting", { count: items.length })}>
            {items.map((candidate) => {
              const candidateKey = roomRequestKey(candidate);
              return (
                <button
                  key={candidateKey}
                  type="button"
                  className={styles.approvalPill}
                  aria-pressed={candidateKey === key}
                  onClick={() => setSelectedKey(candidateKey)}
                >
                  {requestLabel(candidate)}
                </button>
              );
            })}
          </div>
        ) : null}
        {error ? <div className={styles.approvalError} role="alert">{error}</div> : null}
        {batchSummary ? <div role="status">{batchSummary}</div> : null}
      </div>
      {titled.method === "request_user_input" ? <UserInputCard key={key} request={titled} onRespond={respond} />
        : titled.method === "custom" ? <ExtensionCustomPanel key={key} request={titled} onInput={(_, data) => { inputQueue.current = inputQueue.current.then(async () => { await sendForItem(item, { type: "extension_ui_input", data }, false); }); }} />
        : titled.method === "confirm" || titled.method === "select" || titled.method === "input" || titled.method === "editor"
          ? <ExtensionDialog key={key} request={titled} onRespond={respond} /> : null}
    </>
  );
}
