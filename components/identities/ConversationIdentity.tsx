"use client";

import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "@/lib/types";
import type { IdentityBadge } from "@/lib/identities/types";
import type { CollaborationRoom } from "@/lib/room-types";
import { useIdentityText } from "./labels";
import { IdentityAvatar } from "./IdentityAvatar";
import { IdentityPanel } from "./IdentityPanel";
import { AliIcon } from "../AliIcon";
import styles from "./IdentityPanel.module.css";

export function DirectTitle({ session, onDirect, onRoom, onAutomation, refresh }: {
  refresh: number;
  onAutomation: (id: string) => void;
  session: SessionInfo; onDirect: (session: SessionInfo) => void; onRoom: (room: CollaborationRoom) => void;
}) {
  const t = useIdentityText();
  const [open, setOpen] = useState<"profile" | "memory">();
  const [learned, setLearned] = useState(false);
  const seen = useRef(0);
  useEffect(() => {
    if (!seen.current) seen.current = Date.now() - 15_000;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetch("/api/identities?activity=" + encodeURIComponent(session.id), { cache: "no-store", signal: controller.signal })
        .then(response => response.json()).then(({ updatedAt }) => {
          if (controller.signal.aborted || !(updatedAt > seen.current)) return;
          seen.current = updatedAt;
          setLearned(true);
        }).catch(() => { /* Optional activity signal. The memory tab always reads from storage. */ });
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [session.id, refresh]);
  useEffect(() => {
    if (!learned) return;
    const timer = setTimeout(() => setLearned(false), 12_000);
    return () => clearTimeout(timer);
  }, [learned]);
  const profile = session.identity;
  if (!profile) return null;
  return <>
    <button className={styles.titleButton} type="button" aria-haspopup="dialog"
      aria-label={t("details") + " " + profile.name} title={t("details")}
      onClick={() => setOpen("profile")}>
      <IdentityAvatar tone={profile.tone} size={24}/>
      <span>{profile.name}{session.name && session.name !== profile.name ? " · " + session.name : ""}</span><AliIcon name="chevron-down" size={12}/>
    </button>
    {learned && <button type="button" aria-live="polite" className={styles.learned} onClick={() => { setLearned(false); setOpen("memory"); }}>
      <AliIcon name="check" size={14}/>{t("updated")}</button>}
    {open && <IdentityPanel mode="directory" onAutomation={onAutomation} cwd={session.cwd} directSession={session} showMemory={open === "memory"}
      onRoom={onRoom} onDirect={onDirect} close={() => setOpen(undefined)}/>}
  </>;
}
export function DirectWelcome({ profile }: { profile: IdentityBadge }) {
  const t = useIdentityText();
  return <section className={styles.welcome}>
    <IdentityAvatar tone={profile.tone} size={70}/>
    <h2>{profile.name}</h2>
    <p>{profile.specialty || t("directWelcome")}</p>
  </section>;
}
export function GroupPortrait({ room }: { room: CollaborationRoom }) {
  const faces = room.members.flatMap(m => m.identity ? [m.identity] : []).slice(0, 3);
  return <div className={styles.portrait} aria-hidden="true">
    {faces.map((p, i) => <span key={p.id}><IdentityAvatar tone={p.tone} size={i === 1 || faces.length === 1 ? 66 : 56}/></span>)}
  </div>;
}
