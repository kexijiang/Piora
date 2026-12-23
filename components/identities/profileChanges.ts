import { useEffect, type Dispatch, type SetStateAction } from "react";
import { identityBadge, type Identity, type IdentityBadge } from "@/lib/identities/types";
import type { SessionInfo } from "@/lib/types";

const eventName = "piora:identity-change";
type ProfileChangeEventDetail =
  | { kind: "update"; badge: IdentityBadge }
  | { kind: "delete"; id: string };

export function announceProfileChange(person: Identity) {
  window.dispatchEvent(new CustomEvent<ProfileChangeEventDetail>(eventName, {
    detail: { kind: "update", badge: identityBadge(person) },
  }));
}

export function announceProfileDelete(id: string) {
  window.dispatchEvent(new CustomEvent<ProfileChangeEventDetail>(eventName, {
    detail: { kind: "delete", id },
  }));
}

export function useProfileChanges(update: Dispatch<SetStateAction<SessionInfo | null>>, refresh: Dispatch<SetStateAction<number>>) {
  useEffect(() => {
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<ProfileChangeEventDetail | IdentityBadge>).detail;
      if (!detail) return;
      if ("kind" in detail && detail.kind === "delete") {
        update(session => {
          if (session?.identity?.id !== detail.id) return session;
          const next = { ...session };
          delete next.identity;
          return next;
        });
        refresh(n => n + 1);
        return;
      }
      const badge = "kind" in detail ? detail.badge : detail;
      update(session => session?.identity?.id === badge.id ? {
        ...session, identity: badge, name: session.name === session.identity.name ? badge.name : session.name,
      } : session);
      refresh(n => n + 1);
    };
    window.addEventListener(eventName, handle);
    return () => window.removeEventListener(eventName, handle);
  }, [refresh, update]);
}
