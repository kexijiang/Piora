/** Only validate a directory chosen by the user. Never register the whole
 * remembered list or relax the authorization checks on read-only routes. */
export class ProjectAccessError extends Error {
  constructor(readonly reason: "directoryUnavailable" | "directoryDenied" | "directoryCheckFailed") {
    super(reason);
  }
}

export async function validateProjectDirectory(cwd: string, signal?: AbortSignal): Promise<string> {
  try {
    const response = await fetch("/api/cwd/validate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd }), signal,
    });
    if (response.status === 400) throw new ProjectAccessError("directoryUnavailable");
    if (response.status === 401 || response.status === 403) throw new ProjectAccessError("directoryDenied");
    const data = await response.json() as { cwd?: string };
    if (response.ok && typeof data.cwd === "string" && data.cwd) return data.cwd;
  } catch (error) {
    if (signal?.aborted || error instanceof ProjectAccessError) throw error;
  }
  throw new ProjectAccessError("directoryCheckFailed");
}
