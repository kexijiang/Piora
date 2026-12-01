import { parentPort } from "node:worker_threads";
import { readHistory } from "./session-history.mjs";
import { readCatalog, readCatalogSnapshot } from "./session-catalog.mjs";
import { checkpointSessionIndex, closeSessionIndexes } from "./session-index-db.mjs";
import { fileIndex } from "./file-index.mjs";

parentPort.on("message", async ({ id, operation, data, cancel }) => {
  const check = () => {
    if (Atomics.load(cancel, 0)) throw Object.assign(new Error("Local read cancelled"), { code: "ABORT_ERR" });
  };
  try {
    check();
    let result;
    if (operation === "closeIndexes") closeSessionIndexes();
    else if (operation.startsWith("file")) result = await fileIndex(operation, data, check);
    else if (operation === "catalogList") result = readCatalog(data, check);
    else if (operation === "catalogSnapshot") result = readCatalogSnapshot(data, check);
    else if (operation === "sessionIndexCheckpoint") checkpointSessionIndex(data.dbPath);
    else result = readHistory(operation, data, check, dbPath => parentPort.postMessage({ checkpoint: dbPath }));
    check();
    parentPort.postMessage({ id, result });
  } catch (error) {
    if (Atomics.load(cancel, 0)) parentPort.postMessage({ id });
    else parentPort.postMessage({ id, error: { message: error.message, code: error.code } });
  }
});
