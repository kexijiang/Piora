import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeStorage, session, type ProxyConfig, type Session } from "electron";
import { BrowserCookieStore } from "../browser-cookie-store.js";
import { BrowserPermissions, type BrowserPermissionHost } from "../browser-permissions.js";

export const BROWSER_PARTITION = "persist:piora-browser";

export function conversationProfileId(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

export interface BrowserProfilePreference {
  isolated: boolean;
  label: string;
}

export class BrowserStorageProfile {
  readonly partition: string;
  readonly session: Session;
  readonly permissions: BrowserPermissions;
  readonly storageReady: Promise<void>;
  private readonly cookieStore: BrowserCookieStore;
  private proxyReady: Promise<void> = Promise.resolve();
  private writes: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(
    private readonly directory: string,
    readonly id: string,
    host: BrowserPermissionHost,
    private readonly warn: (message: string, error: unknown) => void,
    previousFlush?: Promise<void>,
  ) {
    this.partition = id ? `${BROWSER_PARTITION}-${id}` : BROWSER_PARTITION;
    this.session = session.fromPartition(this.partition, { cache: true });
    this.permissions = new BrowserPermissions(join(directory, "browser-permissions.json"), host);
    this.permissions.install(this.session);
    this.session.allowNTLMCredentialsForDomains(this.loginHosts().join(","));
    this.cookieStore = new BrowserCookieStore(join(directory, "browser-session-cookies.enc"), this.session.cookies, safeStorage);
    // Reopening immediately after logout must not replay an older cookie snapshot.
    const restore = () => this.cookieStore.restore();
    this.storageReady = (previousFlush ? previousFlush.then(restore) : restore())
      .catch(error => this.warn("Unable to restore browser session cookies", error));
    this.session.cookies.on("changed", this.onCookieChange);
  }

  setProxy(config: ProxyConfig): Promise<void> {
    this.proxyReady = this.proxyReady.catch(() => {}).then(() => this.session.setProxy(config));
    void this.proxyReady.catch(error => this.warn("Unable to configure browser profile proxy", error));
    return this.proxyReady;
  }

  async ready(): Promise<void> {
    await this.storageReady;
    let proxy: Promise<void>;
    do {
      proxy = this.proxyReady;
      await proxy;
    } while (proxy !== this.proxyReady);
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(() => this.storageReady).then(operation);
    this.writes = result.catch(() => {});
    return result;
  }

  private async saveCookies(): Promise<void> {
    await this.session.cookies.flushStore();
    await this.cookieStore.save();
  }

  private readonly onCookieChange = (): void => this.scheduleFlush();

  scheduleFlush(): void {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush().catch(error => this.warn("Unable to persist browser state", error));
    }, 600);
    this.timer.unref?.();
  }

  flush(): Promise<void> {
    this.session.flushStorageData();
    return this.serialize(() => this.saveCookies());
  }

  write<T>(operation: () => Promise<T>): Promise<T> {
    return this.serialize(async () => {
      try { return await operation(); }
      finally { await this.saveCookies(); }
    });
  }

  clearSites(): Promise<void> {
    return this.serialize(async () => {
      await this.cookieStore.forget();
      await this.session.clearData({ dataTypes: ["cookies", "localStorage", "indexedDB", "fileSystems", "serviceWorkers", "webSQL", "backgroundFetch"] });
      await this.saveCookies();
    });
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.session.cookies.off("changed", this.onCookieChange);
    // Electron owns persistent partitions. Drop handlers retaining the host window.
    this.session.setPermissionCheckHandler(null);
    this.session.setPermissionRequestHandler(null);
  }

  loginHosts(): string[] {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.directory, "browser-login-hosts.json"), "utf8"));
      if (Array.isArray(raw)) {
        const hosts = raw.filter((host): host is string => typeof host === "string" && /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host));
        return [...new Set(hosts.map(host => host.toLowerCase()))].slice(0, 100);
      }
    } catch { /* No sites are allowed by default. */ }
    return [];
  }

  setLoginHosts(hosts: string[]): void {
    mkdirSync(this.directory, { recursive: true });
    const file = join(this.directory, "browser-login-hosts.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(hosts), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    this.session.allowNTLMCredentialsForDomains(hosts.join(","));
  }
}
