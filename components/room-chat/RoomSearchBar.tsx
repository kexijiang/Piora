"use client";

import { useEffect, useRef, useState } from "react";
import type { CollaborationRoom, RoomSearchHit } from "@/lib/room-types";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import styles from "../RoomWorkspace.module.css";

export function RoomSearchBar({
  room,
  sessionId,
  onSelectHit,
  onClose,
}: {
  room: CollaborationRoom;
  sessionId: string;
  onSelectHit: (hit: RoomSearchHit) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const [memberId, setMemberId] = useState("");
  const [hasImages, setHasImages] = useState(false);
  const [hits, setHits] = useState<RoomSearchHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed && !memberId && !hasImages) {
      setHits([]);
      setSearched(false);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      const params = new URLSearchParams({ sessionId });
      if (trimmed) params.set("q", trimmed);
      if (memberId) params.set("memberId", memberId);
      if (hasImages) params.set("hasImages", "1");
      void fetch(`/api/rooms/${encodeURIComponent(room.id)}/search?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (response) => response.ok ? response.json() : { hits: [] })
        .then((data) => {
          if (controller.signal.aborted) return;
          setHits(Array.isArray(data?.hits) ? data.hits : []);
          setSearched(true);
        })
        .catch(() => {
          if (!controller.signal.aborted) setSearched(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, memberId, hasImages, room.id, sessionId]);

  return (
    <div className={styles.searchBar} role="search" aria-label={t("roomUx.searchMessages")}>
      <div className={styles.searchControls}>
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder={t("roomUx.searchPlaceholder")}
          aria-label={t("roomUx.searchPlaceholder")}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}
        />
        <select aria-label={t("roomUx.searchAllMembers")} value={memberId} onChange={(event) => setMemberId(event.target.value)}>
          <option value="">{t("roomUx.searchAllMembers")}</option>
          {room.members.map((member) => (
            <option key={member.memberId} value={member.memberId}>{member.profile.name}</option>
          ))}
        </select>
        <label className={styles.searchToggle}>
          <input type="checkbox" checked={hasImages} onChange={(event) => setHasImages(event.target.checked)} />
          <span>{t("roomUx.searchImagesOnly")}</span>
        </label>
        <button type="button" className={styles.iconButton} aria-label={t("roomUx.close")} onClick={onClose}>
          <AliIcon name="close" size={16} />
        </button>
      </div>
      {searched ? (
        <div className={styles.searchResults}>
          {loading ? null : hits.length === 0 ? (
            <p className={styles.searchEmpty}>{t("roomUx.searchNoResults")}</p>
          ) : (
            <>
              <div className={styles.searchSummary}>{t("roomUx.searchCount", { count: hits.length })}</div>
              <ul>
                {hits.map((hit) => (
                  <li key={hit.messageId}>
                    <button type="button" onClick={() => onSelectHit(hit)}>
                      <span className={styles.searchHitMeta}>
                        <strong>{hit.authorName}</strong>
                        <small>#{hit.seq}</small>
                        {hit.hasImages ? <AliIcon name="picture" size={12} /> : null}
                        <time>{new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(hit.createdAt)}</time>
                      </span>
                      <span className={styles.searchHitSnippet}>{hit.snippet}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
