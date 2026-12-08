import type { RoomSubmission } from "@/lib/room-types";
import type { SendShortcut } from "@/lib/send-shortcut";
import { formatShortcutBinding } from "@/lib/keyboard-shortcuts";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import styles from "../RoomWorkspace.module.css";

function receiptLabel(receipt?: RoomSubmission | null) {
  if (receipt?.status === "queued") return "roomUx.queued";
  if (receipt?.status === "accepted") return "roomUx.accepted";
  if (receipt?.status === "delivered") {
    if (receipt.routeDecision?.mode === "silent") return "roomUx.routedSilent";
    return receipt.supplementedRun ? "roomUx.supplemented" : "roomUx.delivered";
  }
  return null;
}

export function RoomSendHint({ sending, receipt, shortcut, newlineShortcut }: {
  sending: boolean;
  receipt?: RoomSubmission | null;
  shortcut: SendShortcut;
  newlineShortcut: SendShortcut;
}) {
  const { t } = useI18n();
  const label = sending ? "roomUx.sending" : receiptLabel(receipt);
  return <span className={styles.sendHint}>
    {label ? <span role="status">{!sending ? <AliIcon name="check" size={13} /> : null}{t(label)}</span> : [
      shortcut && t("settings.sendShortcutHint", { shortcut: formatShortcutBinding(shortcut) }),
      newlineShortcut && t("settings.newlineShortcutHint", { shortcut: formatShortcutBinding(newlineShortcut) }),
    ].filter(Boolean).join(" · ")}
  </span>;
}
