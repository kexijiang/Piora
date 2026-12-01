import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function verifyPackagedNextVersion(runtimeRoot, lockfile) {
  const lock = JSON.parse(await readFile(lockfile, "utf8"));
  const expected = lock.packages?.["node_modules/next"]?.version;
  const manifest = JSON.parse(await readFile(join(runtimeRoot, "node_modules", "next", "package.json"), "utf8"));
  if (!expected || manifest.name !== "next" || manifest.version !== expected) {
    throw new Error(`Packaged Next.js ${manifest.name}@${manifest.version} does not match next@${expected} in the lockfile`);
  }
  return expected;
}
