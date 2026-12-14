import { hasPendingApplicationRestore } from "../app-backup-state.ts";
import { getAgentRuntimeProfile } from "../agent-runtime-profile.ts";
import { StudioRunner } from "./runner.ts";
import type { PhoneLink } from "./phone/server.ts";
import { requireThat } from "./validation.ts";
import { shareImport } from "./share-import.ts";

const loadSteps = shareImport(() => import("./perform"));
const loadRules = shareImport(() => import("./rules"));
const loadPhone = shareImport(() => import("./phone/server"));

export class StudioRuntime {
  private readonly actions = new StudioRunner(
    async ctx => (await loadSteps()).performStep(ctx),
    async () => { if (!hasPendingApplicationRestore()) await (await loadRules()).tickRules(); },
    async () => {
      const { tickRules } = await loadRules();
      if (!hasPendingApplicationRestore()) await tickRules(Date.now(),undefined,true);
    },
  );
  private phone?: PhoneLink;
  private pairing = false;

  start() { if (getAgentRuntimeProfile() === "normal") this.actions.start(); }
  wake() { this.actions.wake(); }
  cancel(key: string) { this.actions.cancel(key); }
  phoneState() { return this.phone?.status().state ?? "off"; }
  async revokeApp(id: string) {
    if (this.phone?.includes(id)) await this.phone.close();
  }

  async managePhone(action: string, data: Record<string, unknown>) {
    const { PhoneLink, parseGrant, idlePhone } = await loadPhone();
    if (action === "phone.status") return this.phone?.status() ?? idlePhone();
    if (action === "phone.stop") {
      const old = this.phone;
      this.phone = undefined;
      await old?.close();
      return idlePhone();
    }
    if (action === "phone.start") {
      requireThat(!this.pairing && (!this.phone || this.phone.status().state === "off"), "Close the current link first", 409);
      const instance = new PhoneLink(parseGrant(data), this);
      this.pairing = true;
      this.phone = instance;
      try {
        return await instance.start();
      } catch (error) {
        await instance.close();
        if (this.phone === instance) this.phone = undefined;
        throw error;
      } finally { this.pairing = false; }
    }
    const link = this.phone;
    requireThat(link, "Reconnect your phone", 409);
    if (action === "phone.approve") return link.approve(data.challenge);
    if (action === "phone.usb") {
      await link.openUSB(data.selection);
      return link.status();
    }
    throw new Error("Invalid phone action");
  }
  async dispose() {
    this.actions.stop();
    await this.phone?.close();
    this.phone = undefined;
  }
}

// Next instrumentation and route bundles must share the worker and the single mobile listener.
const slot = Symbol.for("piora.studio.registry.v1");
const registry = globalThis as typeof globalThis & { [slot]?: StudioRuntime };
export function studioRuntime() {
  if (!registry[slot]) {
    const runtime = new StudioRuntime();
    registry[slot] = runtime;
    runtime.start();
  }
  return registry[slot];
}
export async function disposeStudio() {
  const old = registry[slot];
  delete registry[slot];
  await old?.dispose();
}
export function phoneState() { return registry[slot]?.phoneState() ?? "off"; }
