// A cold queue can claim three steps in the same tick. Some loaders expose
// later callers to a module whose dependencies are still initializing.
// Share only the import, never a binding, signal, permission or result.
// Release it on either outcome so retries and hot reloads can load again.
export function shareImport<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () => pending ??= load().finally(() => { pending = undefined; });
}
