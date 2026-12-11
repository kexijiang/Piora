let failedPreset: string | null = null;
const listeners = new Set<() => void>();

export const getCharacterMotionFailure = () => failedPreset;
export const getServerCharacterMotionFailure = () => null;

export function setCharacterMotionFailure(preset: string | null): void {
  if (failedPreset === preset) return;
  failedPreset = preset;
  for (const listener of listeners) listener();
}

export function subscribeCharacterMotionFailure(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
