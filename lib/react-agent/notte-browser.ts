// Browser for the ReAct loop, over a Notte session's page API (observe, scrape, execute).
// Written against notte-sdk 1.10 types; the screenshot and saveProfile paths still need one live run to confirm.
import { notte, stopSession } from "../notte";
import type { ActionResult, Browser, Field, PageState } from "./browser";

// Form controls and bot-check markers straight from the DOM. Like LIST_FIELDS in lib/agent/tools.ts,
// plus the input type (so the loop knows a password field) and CAPTCHA frames.
export const PAGE_SCAN = `(() => {
  const path = (e) => { const p = []; for (; e && e.nodeType === 1 && e !== document.body; e = e.parentElement) {
    let i = 1, s = e; while ((s = s.previousElementSibling)) if (s.tagName === e.tagName) i++;
    p.unshift(e.tagName.toLowerCase() + ':nth-of-type(' + i + ')'); } return 'body > ' + p.join(' > '); };
  const q = (v) => JSON.stringify(String(v));
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== 'hidden'; };
  const fields = [...document.querySelectorAll('input:not([type=hidden]),select,textarea,button,[role=button],a.button,input[type=submit]')]
    .filter((e) => e.getClientRects().length).slice(0, 80).map((e) => {
      const tag = e.tagName.toLowerCase(), type = (e.getAttribute('type') || (tag === 'input' ? 'text' : '')).toLowerCase();
      const isBtn = tag === 'button' || type === 'button' || type === 'submit' || e.getAttribute('role') === 'button' || tag === 'a';
      const selector = e.id ? '#' + CSS.escape(e.id) : e.name ? tag + '[name=' + q(e.name) + ']' : isBtn && e.value ? tag + '[value=' + q(e.value) + ']' : path(e);
      const label = (e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].innerText) || e.placeholder
        || (isBtn ? e.value || e.innerText : '') || (e.closest('tr,li,p,div') || e).innerText.split('\\n')[0] || e.name || '').trim();
      // Card data typed from the Wallet must never reach the model: blank anything that looks like a card field.
      const cardish = /^cc-/.test(e.getAttribute('autocomplete') || '') || /(card|cc-?num|cvv|cvc|csc|security.?code|expir|exp-?(month|year|date))/i.test((e.name || '') + ' ' + (e.id || '') + ' ' + label);
      const value = tag === 'select' ? (cardish && e.value ? 'selected: ••' : 'options: ' + [...e.options].map((o) => o.text).slice(0, 8).join(' | ')) : type === 'password' ? '' : cardish && e.value ? '••••' : String(e.value || '');
      return { selector, kind: isBtn ? 'button' : tag === 'select' ? 'select' : 'input', inputType: isBtn ? undefined : type, label: label.slice(0, 80), value: value.slice(0, 60) };
    });
  const checks = [
    ['iframe[src*="recaptcha"][src*="bframe"]', 'reCAPTCHA challenge'], ['.g-recaptcha', 'reCAPTCHA'],
    ['iframe[src*="hcaptcha"]', 'hCaptcha'], ['.h-captcha', 'hCaptcha'],
    ['iframe[src*="challenges.cloudflare.com"]', 'Cloudflare Turnstile'], ['.cf-turnstile', 'Cloudflare Turnstile'],
    ['#challenge-form', 'Cloudflare challenge'], ['#challenge-stage', 'Cloudflare challenge'],
    ['iframe[src*="arkoselabs"]', 'Arkose'], ['iframe[src*="funcaptcha"]', 'Arkose'],
    ['#px-captcha', 'PerimeterX'], ['iframe[src*="captcha-delivery.com"]', 'DataDome'],
  ];
  const markers = [];
  for (const [s, name] of checks) { const e = document.querySelector(s); if (e && visible(e) && !markers.includes(name)) markers.push(name); }
  // Something fixed over the whole viewport (a dialog and its backdrop), with page content behind it.
  const fixedAt = (x, y) => { let f = null; for (let e = document.elementFromPoint(innerWidth * x, innerHeight * y); e && e !== document.documentElement; e = e.parentElement) if (getComputedStyle(e).position === 'fixed') f = e; return f; };
  const over = [[.5, .5], [.1, .1], [.9, .1], [.1, .9], [.9, .9]].map(([x, y]) => fixedAt(x, y));
  const behind = over.every(Boolean) && [...document.querySelectorAll('input,select,textarea,iframe,button,a')].some((e) => e.getClientRects().length && !over.some((o) => o.contains(e)));
  const overlay = behind ? { text: over[0].innerText.replace(/\\s+/g, ' ').trim().slice(0, 200), buttons: [...over[0].querySelectorAll('button,a,[role=button]')].map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim().slice(0, 40)).filter(Boolean).slice(0, 8) } : undefined;
  // What a person can read. Long dropdowns are cut: their options are one click away, not page text.
  let text = document.body.innerText;
  for (const s of document.querySelectorAll('select')) if (s.innerText.length > 120) text = text.replace(s.innerText, () => s.innerText.slice(0, 40).replace(/\\n/g, ' ') + '... (a long list of options)');
  return { fields, markers, overlay, text };
})()`;

const PAGE_TEXT = `(() => document.body.innerText + "\\n" + [...document.querySelectorAll("input,select,textarea")].map((e) => e.tagName === "SELECT" ? e.options[e.selectedIndex]?.text : (e.type === "password" ? "" : e.value)).join("\\n"))()`;

const isNotteId = (ref: string) => /^[A-Z]{1,2}\d+$/.test(ref);
const target = (ref: string) => (isNotteId(ref) ? { id: ref } : { selector: ref });
const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n...[truncated]` : s);
/** Scraped text without what only fills space: frame URLs, and dropdowns pasted as one word ("AlabamaAlaska..."). */
export function condense(text: string): string {
  return text
    .split("\n")
    .filter((l) => !/^IFRAME \S+:?\s*$/.test(l))
    .map((l) => ((l.match(/[a-z)][A-Z]/g)?.length ?? 0) > 8 ? `${l.slice(0, 40)}... (a long list of options)` : l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}
/** The frames' part of a scrape. Its main-page part also holds hidden text ("Thanks for your order!" waiting in
 * a closed panel), which reads like something that happened, so the main page's text comes from the DOM instead. */
const frameText = (scraped: unknown) => {
  const md = String((scraped as { markdown?: string } | undefined)?.markdown ?? "");
  const i = md.search(/^IFRAME /m);
  if (i < 0) return "";
  // A CAPTCHA's frame sits hidden on many pages, "Please try again" included. A shown one is found by PAGE_SCAN.
  return md.slice(i).split(/^(?=IFRAME )/m).filter((f) => !/^IFRAME \S*captcha/i.test(f)).join("");
};
const jsData = (r: { data?: unknown } | undefined) => (r?.data as { markdown?: string } | undefined)?.markdown;

async function toBase64(raw: unknown): Promise<string | undefined> {
  if (!raw) return undefined;
  if (typeof raw === "string") return raw.replace(/^data:image\/\w+;base64,/, "");
  if (typeof Blob !== "undefined" && raw instanceof Blob) return Buffer.from(await raw.arrayBuffer()).toString("base64");
  if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) return Buffer.from(raw as ArrayBuffer).toString("base64");
  return undefined;
}

export class NotteBrowser implements Browser {
  private known = new Map<string, { label: string; inputType?: string }>();
  constructor(readonly sessionId: string) {}

  private get n() {
    return notte().sessions;
  }

  async observe(): Promise<PageState> {
    // Sequential on purpose: two page operations at once on one session can step on each other.
    // Notte's observe sometimes fails with a 500 ("unexpected error within the browser session") and works
    // a moment later: retry twice before letting it end the run.
    let obs!: Awaited<ReturnType<typeof this.n.observe>>;
    for (let i = 0; ; i++) {
      try {
        obs = await this.n.observe(this.sessionId, {});
        break;
      } catch (e) {
        if (i >= 2 || !/\b5\d\d\b|timed? ?out|ECONNRESET|fetch failed/i.test(e instanceof Error ? e.message : String(e))) throw e;
        await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
      }
    }
    const scan = await this.n.execute(this.sessionId, { type: "evaluate_js", code: PAGE_SCAN }).catch(() => undefined);
    const scraped = await this.n.scrape(this.sessionId, {}).catch(() => undefined);
    let fields: Field[] = [];
    let captchaMarkers: string[] = [];
    let overlay: PageState["overlay"];
    let visible: string | undefined;
    try {
      // evaluate_js hands back the result as JSON (sometimes JSON inside a JSON string).
      let parsed: unknown = JSON.parse(String(jsData(scan) ?? "{}"));
      if (typeof parsed === "string") parsed = JSON.parse(parsed);
      const p = parsed as { fields?: Field[]; markers?: string[]; overlay?: PageState["overlay"]; text?: string };
      fields = p.fields ?? [];
      captchaMarkers = p.markers ?? [];
      overlay = p.overlay;
      visible = p.text;
    } catch {}
    this.known.clear();
    const elements: string[] = [];
    for (const a of (obs.space?.interaction_actions ?? []) as Array<Record<string, string>>) {
      const label = (a.text_label || a.accessible_name || a.description || "").replace(/\s+/g, " ").slice(0, 120);
      this.known.set(a.id, { label });
      if (elements.length < 60) elements.push(`${a.id} | ${a.type} | ${label}`);
    }
    for (const f of fields) this.known.set(f.selector, { label: f.label, inputType: f.inputType });
    const shot = await toBase64((obs as { screenshot?: { raw?: unknown } }).screenshot?.raw).catch(() => undefined);
    return {
      url: obs.metadata?.url ?? "",
      title: obs.metadata?.title ?? "",
      // Without the DOM text (the scan failed), the whole scrape is better than nothing.
      text: truncate(condense(visible !== undefined ? `${visible}\n\n${frameText(scraped)}` : String((scraped as { markdown?: string } | undefined)?.markdown ?? "")), 8000),
      fields,
      elements,
      category: obs.space?.category ?? undefined,
      overlay,
      captchaMarkers,
      screenshot: shot ? { base64: shot, mediaType: "image/png" } : undefined,
    };
  }

  private async exec(action: Record<string, unknown>): Promise<ActionResult> {
    const r = await this.n.execute(this.sessionId, action as never);
    // "a[href='/billpay']" matched 2 elements (a nav link and a tile): use the first visible one rather
    // than failing the same way on every retry.
    if (!r.success && typeof action.selector === "string" && /matched \d+ elements/.test(r.message ?? "")) {
      const again = await this.n.execute(this.sessionId, { ...action, selector: `${action.selector} >> visible=true >> nth=0` } as never).catch(() => undefined);
      if (again?.success) return { success: true, message: `${again.message ?? "Done."} (The selector matched several elements; I used the first visible one.)` };
    }
    return { success: r.success, message: r.message };
  }

  goto(url: string) {
    return this.exec({ type: "goto", url });
  }
  fill(ref: string, value: string) {
    return this.exec({ type: "fill", ...target(ref), value });
  }
  select(ref: string, option: string) {
    return this.exec({ type: "select_dropdown_option", ...target(ref), value: option });
  }
  click(ref: string) {
    return this.exec({ type: "click", ...target(ref) });
  }
  pressKey(key: string) {
    return this.exec({ type: "press_key", key });
  }

  private async attr(ref: string, expr: string): Promise<string | undefined> {
    const r = await this.n
      .execute(this.sessionId, { type: "evaluate_js", code: `(() => { const e = document.querySelector(${JSON.stringify(ref)}); return e ? ${expr} : null; })()` })
      .catch(() => undefined);
    const raw = jsData(r);
    return raw && raw !== "null" ? raw.replace(/^"|"$/g, "") : undefined;
  }

  async labelFor(ref: string) {
    const k = this.known.get(ref);
    if (k) return k.label;
    if (isNotteId(ref)) return undefined;
    return this.attr(ref, "(e.value || e.innerText || e.getAttribute('aria-label') || '').trim()");
  }

  async inputTypeFor(ref: string) {
    const k = this.known.get(ref);
    if (k?.inputType) return k.inputType;
    if (isNotteId(ref)) return undefined;
    return this.attr(ref, "(e.getAttribute('type') || '').toLowerCase()");
  }

  /** Text the payment check reads. Hosted checkouts (Stripe) show the total inside a cross-origin iframe,
   * which page JS can't read, so the frames in Notte's scrape are added to the main frame's visible text. */
  async pageText() {
    const r = await this.n.execute(this.sessionId, { type: "evaluate_js", code: PAGE_TEXT });
    const scraped = await this.n.scrape(this.sessionId, {}).catch(() => undefined);
    return `${String(jsData(r) ?? "")}\n${frameText(scraped)}`;
  }

  async saveLogin() {
    await this.n.saveProfile(this.sessionId, {});
  }

  async close() {
    await stopSession(this.sessionId);
  }
}
