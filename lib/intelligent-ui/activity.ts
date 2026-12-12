import type { CardActivity } from "./card";

export const FRAME_MS = 1000 / 30;
export const MAX_FRAMES = 30 * 30;
export const startFrame = { tick: 0, x: 160, y: 14, paddle: 160, score: 0, round: 0, angle: 0 };

export function nextFrame(kind: CardActivity["kind"], frame: typeof startFrame, speed: number, aim: number) {
  if (frame.tick >= MAX_FRAMES || !Number.isFinite(speed) || speed < 1 || speed > 10 || !Number.isFinite(aim)) return frame;
  const tick = frame.tick + 1;
  if (kind === "orbit") {
    const angle = frame.angle + speed * 2 * Math.PI / 300;
    return { ...frame, tick, angle, x: 160 + Math.sin(angle) * 116, y: 78 - Math.cos(angle) * 64 };
  }
  const paddle = Math.min(292, Math.max(28, aim));
  const y = frame.y + 1 + speed * 0.6;
  if (y < 137) return { ...frame, paddle, y, tick };
  const round = frame.round + 1;
  return { ...frame, tick, paddle, y: 14, x: 24 + (round * 103) % 272, round,
    score: frame.score + Number(Math.abs(frame.x - paddle) <= 28) };
}
