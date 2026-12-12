import { useEffect, type Dispatch, type SetStateAction } from "react";
import { identityBadge, type Identity, type IdentityBadge } from "@/lib/identities/types";
import type { SessionInfo } from "@/lib/types";
const eventName = "piora:identity-change";
export function announceProfileChange(person: Identity) {
  window.dispatchEvent(new CustomEvent(eventName, { detail: identityBadge(person) }));
}
export function useProfileChanges(update: Dispatch<SetStateAction<SessionInfo | null>>, refresh: Dispatch<SetStateAction<number>>) {
  useEffect(() => {
    const handle = (event: Event) => {
      const badge = (event as CustomEvent<IdentityBadge>).detail;
      update(session => session?.identity?.id === badge.id ? {
        ...session, identity: badge, name: session.name === session.identity.name ? badge.name : session.name,
      } : session);
      refresh(n => n + 1);
    };
    window.addEventListener(eventName, handle);
    return () => window.removeEventListener(eventName, handle);
  }, [refresh, update]);
}
