"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { CardActivity } from "@/lib/intelligent-ui/card";
import { FRAME_MS, MAX_FRAMES, nextFrame, startFrame } from "@/lib/intelligent-ui/activity";

export function CardActivityView({ activity, speed }: { activity: CardActivity; speed: number }) {
  const { t } = useI18n();
  const [frame, setFrame] = useState(startFrame);
  const [playing, setPlaying] = useState(false);
  const view = useRef<SVGSVGElement>(null);
  const aim = useRef(160);
  const over = frame.tick >= MAX_FRAMES;
  const game = activity.kind === "catch";
  const reset = () => { aim.current = 160; setFrame(startFrame); setPlaying(false); };
  useEffect(() => {
    if (!playing || over || !view.current) return;
    let last = performance.now();
    let handle: number;
    const draw = (now: number) => {
      if (now - last >= FRAME_MS - 0.5) {
        last = now;
        const target = aim.current;
        setFrame(previous => nextFrame(activity.kind, previous, speed, target));
      }
      handle = requestAnimationFrame(draw);
    };
    const pause = () => { if (document.hidden) setPlaying(false); };
    const observer = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) setPlaying(false); });
    observer.observe(view.current);
    document.addEventListener("visibilitychange", pause);
    handle = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(handle);
      observer.disconnect();
      document.removeEventListener("visibilitychange", pause);
    };
  }, [activity.kind, speed, playing, over]);
  return <div className="reply-activity">
    <p>{t(game ? "intelligentUi.catch" : "intelligentUi.orbit")}</p>
    <svg ref={view} viewBox="0 0 320 156" role="img" tabIndex={game ? 0 : undefined}
      aria-label={t(game ? "intelligentUi.catch" : "intelligentUi.orbit")}
      onKeyDown={event => {
        if (!game || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        aim.current = Math.max(28, Math.min(292, aim.current + (event.key === "ArrowLeft" ? -16 : 16)));
      }}
      onPointerMove={event => {
        if (!game) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (box.width) aim.current = (event.clientX - box.left) * 320 / box.width;
      }}
      onPointerDown={event => {
        if (game) {
          const box = event.currentTarget.getBoundingClientRect();
          if (box.width) aim.current = (event.clientX - box.left) * 320 / box.width;
        }
      }}>
      {game ? <rect x={frame.paddle - 28} y="144" width="56" height="6" rx="3" fill="currentColor" /> :
        <><ellipse cx="160" cy="78" rx="116" ry="64" stroke="currentColor" strokeDasharray="3 5" fill="none" />
          <circle cx="160" cy="78" r="14" fill="currentColor" /></>}
      <g transform={`translate(${frame.x} ${frame.y})`} fill="var(--accent)">
        {activity.shape === "circle" ? <circle r="8" /> : <path d="M0 -10 3 -3 10 -3 5 2 7 10 0 6 -7 10 -5 2 -10 -3 -3 -3Z" />}
      </g>
    </svg>
    <div className="reply-card-actions">
      <button type="button" onClick={() => {
        if (over) reset();
        if (game) view.current?.focus();
        setPlaying(!playing || over);
      }}>{t(playing && !over ? "intelligentUi.pause" : over ? "intelligentUi.replay" : "intelligentUi.start")}</button>
      <button type="button" onClick={reset}>{t("intelligentUi.restart")}</button>
      <span>{Math.ceil((MAX_FRAMES - frame.tick) / 30)} s{game && " · " + t("intelligentUi.score", { count: frame.score })}</span>
    </div>
  </div>;
}
