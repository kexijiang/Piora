const allowed = new Set(["observe", "verify", "wait", "zoom", "type", "click", "invoke"]);

// Only accept the identity returned by our own fixture. Never log arbitrary
// arguments (including text or app names) in the failure report.
export function validateLabAction(operation, input, windowId) {
  if (!allowed.has(operation)) throw new Error("Fixture denied operation");
  if (!windowId && (operation !== "observe" || input.app !== "PioraCuaLab")) throw new Error("Fixture must start with observe");
  if (input.app != null && input.app !== "PioraCuaLab") throw new Error("Fixture denied application");
  if (input.windowId != null && (!windowId || input.windowId !== windowId)) throw new Error("Fixture denied window ID");
  if (operation === "type" && input.text !== "星河2026") throw new Error("Fixture denied text");
  if (operation === "click" && ((input.button ?? "left") !== "left" || (input.count ?? 1) !== 1)) {
    throw new Error("Fixture denied button or click count");
  }
}
