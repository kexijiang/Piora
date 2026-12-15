import { useState, type ReactNode } from "react";
import type { CollaborationRoom, RoomUsageSummary } from "@/lib/room-types";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import { RoomPortrait } from "../RoomUi";
import { RoomUsagePill } from "./RoomUsageSection";
import { confirmAndDeleteRoom } from "./delete-room";
import styles from "../RoomWorkspace.module.css";

const tabs = [
  { id: "tasks", icon: "activity" },
  { id: "memory", icon: "brain" },
  { id: "artifacts", icon: "file" },
] as const;
type Tab = "members" | typeof tabs[number]["id"];

interface Props {
  room: CollaborationRoom;
  status: ReactNode;
  usage: RoomUsageSummary | null;
  waiting: boolean;
  panel: Tab | "thread" | null;
  searchOpen: boolean;
  onPanel: (id: Tab) => void;
  onSearch: () => void;
  onSettings: () => void;
  onRoomDeleted: (id: string) => void;
}

export function RoomHeader({ room, status, usage, waiting, panel, searchOpen, onPanel, onSearch, onSettings, onRoomDeleted }: Props) {
  const { t, locale } = useI18n();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    setDeleting(true);
    setError("");
    try {
      if (await confirmAndDeleteRoom(room, locale)) onRoomDeleted(room.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setDeleting(false);
    }
  }
  const label = t(deleting ? "roomUx.deleting" : "roomUx.deleteRoom");
  return <>
    <header className={`${styles.header} room-workspace-header`}>
      <div className={styles.headerIdentity}>
        <button type="button" className={styles.memberStack} aria-label={t("roomUx.members")}
          title={`${room.name} · ${t("roomUx.members")}`} aria-expanded={panel === "members"} onClick={() => onPanel("members")}>
          {room.members.slice(0, 3).map(member => <RoomPortrait key={member.memberId}
            member={member} name={member.profile.name} stacked />)}
          {!room.members.length && <AliIcon name="group-chat" size={24} />}
        </button>
        <div>
          <h1 title={room.name}><span>{room.name}</span><AliIcon name="chevron-down" size={13} /></h1>
          <p>{status}</p>
        </div>
      </div>
      <RoomUsagePill usage={usage} onClick={() => onPanel("members")} />
      <nav className={styles.headerTabs} aria-label={t("roomUx.viewDetails")}>
        {tabs.map(({ id, icon }) => <button key={id} type="button" aria-label={t(`roomUx.${id}`)}
          title={t(`roomUx.${id}`)} aria-expanded={panel === id} onClick={() => onPanel(id)}>
          <AliIcon name={icon} size={18} /><span>{t(`roomUx.${id}`)}</span>
          {id === "tasks" && waiting && <i className={styles.attentionDot} />}
        </button>)}
      </nav>
      <div className={styles.roomTools}>
        <button type="button" className={styles.iconButton} title={t("roomUx.searchMessages")}
          aria-label={t("roomUx.searchMessages")} aria-pressed={searchOpen} onClick={onSearch}><AliIcon name="search" size={18} /></button>
        <button type="button" className={styles.iconButton} title={t("roomUx.settings")}
          aria-label={t("roomUx.settings")} onClick={onSettings}><AliIcon name="setting" size={18} /></button>
        <button type="button" className={styles.deleteRoom} title={label} aria-label={label} disabled={deleting}
          onClick={() => void remove()}><AliIcon name="delete" size={16} /><span>{label}</span></button>
      </div>
    </header>
    {error && <div className={styles.roomAlert} role="alert">{error}
      <button type="button" className={styles.iconButton} aria-label={t("roomUx.close")} onClick={() => setError("")}><AliIcon name="close" size={16}/></button>
    </div>}
  </>;
}
