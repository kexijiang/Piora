import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import type { PreviewSize } from "./preview-contract.ts";

export interface PreviewPage {
  pageToken: string;
  protected: boolean;
  tabId?: string;
  host?: string;
  showing?: boolean;
  canTakeOver?: boolean;
  controlled?: boolean;
  leaseId?: string;
}

const privatePath = /(?:^|[./_-])(?:auth|login|signin|log-in|sign-in|oauth2?|sso|mfa|captcha|challenge|password|pay|payment|checkout|verify)(?:$|[./_-])/i;
const privateControls = [
  'input[type=password]', '[autocomplete*="one-time-code" i]', '[autocomplete*="cc-" i]',
  '[autocomplete*="password" i]', '[data-sitekey]',
  'input[name*=captcha i]', 'input[name*=verification i]', 'input[name*=otp i]', 'input[name*=password i]',
  'iframe[src*=captcha i]', 'iframe[src*=challenge i]', 'iframe[src*=payment i]',
].map(selector => selector + ':visible').join(',');

/** Only examine existing pages. Never create, focus or resize a browser to serve a preview. */
export async function safePreviewPage(page: Page): Promise<boolean> {
  try {
    if (page.isClosed()) return false;
    const frames = page.frames();
    if (!frames.length || frames.length > 20) return false;
    for (const frame of frames) {
      const url = new URL(frame.url());
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
        || privatePath.test(url.hostname + url.pathname + "/" + url.hash.slice(1))
        || await frame.locator(privateControls).count()) return false;
    }
    const current = page.frames();
    return !page.isClosed() && frames.length === current.length && frames.every((frame, index) => frame === current[index]);
  } catch { return false; }
}

export class PlaywrightPreview {
  private page?: Page;
  private protected = false;
  private token: string = randomUUID();
  private readonly invalidate = () => { this.token = randomUUID(); };

  constructor(private readonly current: () => Page | undefined) {}

  dispose() {
    this.page?.off("framenavigated", this.invalidate);
    this.page?.off("close", this.invalidate);
    this.page = undefined;
    this.protected = false;
    this.invalidate();
  }

  bind() {
    const page = this.current();
    if (page === this.page) return;
    this.dispose();
    this.page = page;
    page?.on("framenavigated", this.invalidate);
    page?.on("close", this.invalidate);
  }

  async inspect(): Promise<PreviewPage | null> {
    const page = this.page;
    if (!page || this.current() !== page || page.isClosed()) return null;
    const pageToken = this.token;
    const safe = await safePreviewPage(page);
    if (pageToken !== this.token || this.current() !== page) return null;
    if (this.protected !== !safe) {
      this.protected = !safe;
      this.invalidate();
    }
    if (!safe) return { pageToken: this.token, protected: true };
    return { pageToken: this.token, protected: false, host: new URL(page.url()).hostname };
  }

  async frame(pageToken: string, size: PreviewSize): Promise<Buffer | null> {
    const page = this.page;
    const valid = async () => {
      const info = await this.inspect();
      return !!info && !info.protected && info.pageToken === pageToken;
    };
    if (!page || !await valid()) return null;
    const jpeg = await page.screenshot({ type: "jpeg", quality: size === "card" ? 65 : 82,
      fullPage: false, scale: "css", caret: "initial", timeout: 2200 });
    if (!await valid()) return null;
    const width = size === "card" ? 800 : 1440;
    if ((page.viewportSize()?.width ?? Infinity) <= width) return jpeg;
    const { default: sharp } = await import("sharp");
    const bytes = await sharp(jpeg).resize({ width, withoutEnlargement: true }).jpeg({ quality: size === "card" ? 65 : 82 }).toBuffer();
    return await valid() ? bytes : null;
  }
}
