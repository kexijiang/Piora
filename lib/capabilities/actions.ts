import type { Capability, CapabilityAction, Catalog } from "./catalog";

/** Reuse the same policy, revision checks and cache invalidation as the original settings pages. */
export function capabilityRequest(item: Capability, action: CapabilityAction, catalog: Catalog, cwd?: string) {
  const { scope, ref, kind, enabled } = item;
  if (!ref || (!item.actions.includes(action) && !(kind === "skills" && action === "upgrade" && item.actions.includes("check")))) {
    throw new Error("Unsupported capability action");
  }
  const send = (path: string, method: string, body: object) => ({
    path: "/api/" + path, init: { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  });
  switch (kind) {
    case "extensions": return send(kind, "PUT", { cwd, id: ref, enabled: !enabled });
    case "plugins": return send(kind, "POST", { cwd, source: ref, scope, action:
      action === "toggle" ? (enabled ? "disable" : "enable") : action === "upgrade" ? "update" : "remove" });
    case "skills": return action === "toggle" ? send(kind, "PATCH", { filePath: ref, disableModelInvocation: enabled })
      : send(action === "check" ? "skills/check" : "skills/update", "POST", { cwd, scope, package: item.package });
    case "automations": return send(kind + "/" + encodeURIComponent(ref), "PATCH", { status: enabled ? "PAUSED" : "ACTIVE" });
    case "mcp": return send(kind, "PUT", { cwd, scope, name: ref, action: "server",
      ...(action === "remove" ? { remove: true } : { enabled: !enabled }) });
    case "tools": {
      if (!catalog.tools) throw new Error("Missing project tools");
      const next = new Set(catalog.tools.enabled);
      if (enabled) next.delete(ref);
      else next.add(ref);
      return send("project-tools", "PATCH", { cwd, expectedRevision: catalog.tools.revision,
        preset: "custom", enabledCapabilityIds: [...next] });
    }
    default: throw new Error("Unsupported capability action");
  }
}
