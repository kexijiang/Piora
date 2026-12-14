import { shareImport } from "./share-import.ts";

// The runner, rule watcher and foreground actions can reach these at once.
export const loadModel = shareImport(() => import("./model"));
export const loadScenarios = shareImport(() => import("./harmony"));
export const loadDocuments = shareImport(() => import("./documents"));
