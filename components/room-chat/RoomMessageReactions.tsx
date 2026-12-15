"use client";

import { AliIcon } from "../AliIcon";
import { useState } from "react";
import { ROOM_REACTION_EMOJIS, type RoomMessageReactions } from "@/lib/room-types";
import { useI18n } from "@/hooks/useI18n";
import styles from "../RoomWorkspace.module.css";

export function RoomMessageReactionsBar({
  reactions,
  onToggle,
}: {
  reactions?: RoomMessageReactions;
  onToggle: (emoji: string) => void;
}) {
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);
  const entries = reactions ? Object.entries(reactions).filter(([, actors]) => actors.length > 0) : [];

  return (
    <div className={styles.reactionRow}>
      {entries.map(([emoji, actors]) => {
        const userReacted = actors.some((actor) => actor.actorKind === "user");
        const title = actors.map((actor) => actor.actorName).join("、");
        return (
          <button
            key={emoji}
            type="button"
            className={styles.reactionPill}
            data-active={userReacted || undefined}
            title={title}
            onClick={() => onToggle(emoji)}
          >
            <span>{emoji}</span>
            <small>{actors.length}</small>
          </button>
        );
      })}
      <div className={styles.reactionPickerWrap}>
        <button
          type="button"
          className={styles.reactionAddButton}
          aria-label={t("roomUx.addReaction")}
          aria-expanded={pickerOpen}
          title={t("roomUx.addReaction")}
          onClick={() => setPickerOpen((open) => !open)}
        >
          <AliIcon name="smile-face" size={16} />
        </button>
        {pickerOpen ? (
          <div className={styles.reactionPicker} role="menu" aria-label={t("roomUx.addReaction")}>
            {ROOM_REACTION_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                role="menuitem"
                onClick={() => { setPickerOpen(false); onToggle(emoji); }}
              >
                {emoji}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
