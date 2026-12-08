import { relative, resolve, sep } from "node:path";

export default async function* testFileTimingReporter(events) {
  const files = {};
  const started = new Map();
  for await (const { type, data } of events) {
    if (!data?.file || typeof data.name !== "string" || resolve(data.name) !== data.file) continue;
    const file = relative(process.cwd(), data.file).split(sep).join("/");
    if (type === "test:dequeue") {
      if (!started.has(file)) started.set(file, performance.now());
    } else if ((type === "test:pass" || type === "test:fail") && data.nesting === 0) {
      const startedAt = started.get(file);
      const elapsed = startedAt === undefined
        ? Number(data.details?.duration_ms ?? 1)
        : performance.now() - startedAt;
      files[file] = Math.max(1, Math.round(elapsed));
      started.delete(file);
    }
  }
  const end = performance.now();
  for (const [file, startedAt] of started) {
    files[file] = Math.max(1, Math.round(end - startedAt));
  }
  yield JSON.stringify({ files }, null, 2) + "\n";
}
