export function libraryUrl(sessionId: string, path: string, params?: Record<string, string | number | boolean>): string;
export function importLogFile(file: File, sessionId: string, options?: {
  signal?: AbortSignal;
  onProgress?: (received: number, total: number, phase: string) => void;
  sourceKind?: "import" | "realtime";
  snapshot?: Record<string, unknown>;
  groupId?: string;
  encoding?: string;
}): Promise<{ id: string; name: string }>;
