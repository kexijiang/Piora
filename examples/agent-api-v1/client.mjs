// One instance per bridge process. Keep the user -> session map in the bridge.
export function createAgentClient({ port, token }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-zA-Z0-9_-]{32,128}$/.test(token)) {
    throw new Error("Invalid Agent API client configuration");
  }
  const request = async (path, body, signal) => {
    const result = await fetch("http://127.0.0.1:" + port + "/v1" + path, {
      method: body === undefined ? "GET" : "POST", redirect: "error", signal,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!result.ok) {
      const code = (await result.json().catch(() => null))?.error;
      throw Object.assign(new Error(code ?? "Agent request failed"), { status: result.status });
    }
    return result;
  };
  const json = async (path, body) => (await request(path, body, AbortSignal.timeout(60_000))).json();
  return {
    capabilities: () => json(""),
    list: async () => (await json("/sessions")).sessions,
    create: async name => (await json("/sessions", { name })).id,
    select(id) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error("Invalid session ID");
      const path = "/sessions/" + id;
      return {
        id,
        state: () => json(path),
        send: message => json(path + "/messages", message),
        answer: reply => json(path + "/answers", reply),
        async *events(signal) {
          const res = await request(path + "/events", undefined, signal);
          const decoder = new TextDecoder();
          let buffer = "";
          for await (const chunk of res.body) {
            buffer += decoder.decode(chunk, { stream: true });
            const frames = buffer.split("\n\n");
            buffer = frames.pop();
            for (const frame of frames) if (frame.startsWith("data: ")) yield JSON.parse(frame.slice(6));
          }
        },
      };
    },
  };
}
