// Browser for the ReAct loop on this machine's Chrome (playwright-core, already a dev dependency).
// For offline runs against the Bay Bank gym: no Notte session, no cost. Same DOM scan as NotteBrowser.
import type { Browser as PwBrowser, Page } from "playwright-core";
import type { ActionResult, Browser, Field, PageState } from "./browser";
import { PAGE_SCAN } from "./notte-browser";

const PAGE_TEXT = `(() => document.body.innerText + "\\n" + [...document.querySelectorAll("input,select,textarea")].map((e) => e.tagName === "SELECT" ? e.options[e.selectedIndex]?.text : (e.type === "password" ? "" : e.value)).join("\\n"))()`;
const chromePath = () =>
  process.env.CHROME_PATH ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);

export class LocalBrowser implements Browser {
  private known = new Map<string, { label: string; inputType?: string }>();
  /** Latest screenshot, for a "live view" when there is no Notte viewer. */
  lastScreenshot?: Buffer;
  private constructor(private browser: PwBrowser, readonly page: Page) {}

  static async launch(opts: { headless?: boolean } = {}) {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ executablePath: chromePath(), headless: opts.headless ?? true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    return new LocalBrowser(browser, page);
  }

  private async ok(fn: () => Promise<unknown>): Promise<ActionResult> {
    try {
      await fn();
      await this.page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
      // Keep the mirrored live view current between observations.
      void this.page.screenshot({ type: "png", timeout: 3000 }).then((b) => (this.lastScreenshot = b)).catch(() => {});
      return { success: true };
    } catch (e) {
      return { success: false, message: e instanceof Error ? e.message.split("\n")[0] : String(e) };
    }
  }

  // Screenshots time out fast: on some pages (e.g. Bay Bank's duplicate warning) headless Chrome never settles one,
  // and the default 30 s wait stalled every observation. The loop works without a screenshot.
  async observe(): Promise<PageState> {
    const p = this.page;
    const scan = (await p.evaluate(PAGE_SCAN).catch(() => ({ fields: [], markers: [] }))) as { fields: Field[]; markers: string[]; overlay?: PageState["overlay"] };
    this.known.clear();
    for (const f of scan.fields) this.known.set(f.selector, { label: f.label, inputType: f.inputType });
    const shot = await p.screenshot({ type: "png", timeout: 3000 }).catch(() => undefined);
    if (shot) this.lastScreenshot = shot;
    const text = String(await p.evaluate("document.body ? document.body.innerText : ''").catch(() => ""));
    return {
      url: p.url(),
      title: await p.title().catch(() => ""),
      text: text.length > 4000 ? `${text.slice(0, 4000)}\n...[truncated]` : text,
      fields: scan.fields,
      overlay: scan.overlay,
      captchaMarkers: scan.markers,
      screenshot: shot ? { base64: shot.toString("base64"), mediaType: "image/png" } : undefined,
    };
  }

  goto(url: string) {
    return this.ok(() => this.page.goto(url, { waitUntil: "domcontentloaded" }));
  }
  fill(target: string, value: string) {
    return this.ok(() => this.page.fill(target, value, { timeout: 5000 }));
  }
  select(target: string, option: string) {
    return this.ok(() => this.page.selectOption(target, { label: option }, { timeout: 5000 }));
  }
  click(target: string) {
    return this.ok(() => Promise.all([this.page.waitForLoadState("domcontentloaded"), this.page.click(target, { timeout: 5000 })]));
  }
  async labelFor(target: string) {
    const k = this.known.get(target);
    if (k) return k.label;
    const el = await this.page.$(target).catch(() => null);
    if (!el) return undefined;
    return String(await el.evaluate((e) => ((e as HTMLInputElement).value || (e as HTMLElement).innerText || e.getAttribute("aria-label") || "").trim()));
  }
  async inputTypeFor(target: string) {
    const k = this.known.get(target);
    if (k?.inputType) return k.inputType;
    const el = await this.page.$(target).catch(() => null);
    return el ? String(await el.evaluate((e) => (e.getAttribute("type") || "").toLowerCase())) : undefined;
  }
  async pressKey(key: string) {
    await this.page.keyboard.press(key);
    return { success: true, message: `Pressed ${key}.` };
  }

  async pageText() {
    return String(await this.page.evaluate(PAGE_TEXT));
  }
  async saveLogin() {
    // Local Chrome keeps its cookies for the life of the browser; nothing to persist.
  }
  async close() {
    await this.browser.close().catch(() => {});
  }
}
