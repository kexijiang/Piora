import { relative, resolve, sep } from "node:path";

export default async function* testFileTimingReporter(events) {
  const files = {};
  let current;
  for await (const { type, data } of events) {
    // The suite runs one worker at a time. A file's interval includes process
    // startup, imports, test bodies and teardown before the next worker starts.
    if (type !== "test:dequeue" || !data.file || resolve(data.name) !== data.file) continue;
    const file = relative(process.cwd(), data.file).split(sep).join("/");
    if (file === current?.file) continue;
    const now = performance.now();
    if (current) files[current.file] = Math.max(1, Math.round(now - current.startedAt));
    current = { file, startedAt: now };
  }
  if (current) files[current.file] = Math.max(1, Math.round(performance.now() - current.startedAt));
  yield JSON.stringify({ files }, null, 2) + "\n";
}
