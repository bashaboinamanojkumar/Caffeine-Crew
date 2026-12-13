// A tiny headless "browser" for our own server-rendered gyms (Bay Bank, Halcyon Card): no JS, just HTML
// forms, links and cookies. It implements the ReAct loop's Browser, so the real loop, gates and brain run
// a whole errand offline and deterministically (tests, the ROI measurement). Not a general browser:
// it only understands the plain markup our gyms emit.
import type { ActionResult, Browser, Field, PageState } from "../react-agent/browser";

export type Fetcher = (req: Request) => Promise<Response>;

type El = { tag: string; attrs: Record<string, string>; text: string; start: number };
const attrsOf = (s: string) => Object.fromEntries([...s.matchAll(/([a-zA-Z_:.-]+)="([^"]*)"/g)].map((m) => [m[1], decode(m[2])]));
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const strip = (s: string) => decode(s.replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();

export class HtmlBrowser implements Browser {
  url = "";
  html = "";
  status = 0;
  values: Record<string, string> = {};
  cookies = new Map<string, string>();
  /** Every request made, for counting and assertions. */
  log: Array<{ method: string; url: string; status: number }> = [];
  clicks: string[] = [];
  closed = false;

  constructor(private fetcher: Fetcher = (r) => fetch(r)) {}

  private async request(method: string, url: string, body?: URLSearchParams): Promise<ActionResult> {
    if (this.closed) throw new Error("Session closed.");
    let next: string | undefined = url;
    let m = method;
    let b = body;
    for (let hop = 0; next && hop < 5; hop++) {
      const req = new Request(next, {
        method: m,
        redirect: "manual",
        headers: { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "), ...(b ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
        body: b?.toString(),
      });
      const res = await this.fetcher(req);
      const set = res.headers.get("set-cookie");
      if (set) for (const c of set.split(/,(?=\s*[a-z_]+=)/i)) { const [kv] = c.split(";"); const i = kv.indexOf("="); this.cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
      this.log.push({ method: m, url: next, status: res.status });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        next = new URL(res.headers.get("location")!, next).toString();
        m = "GET";
        b = undefined;
        continue;
      }
      this.url = next;
      this.status = res.status;
      this.html = await res.text();
      this.values = {};
      return { success: res.status < 500, message: res.status >= 400 ? `HTTP ${res.status}` : undefined };
    }
    return { success: false, message: "Too many redirects." };
  }

  private elements(): El[] {
    const out: El[] = [];
    for (const m of this.html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) out.push({ tag: m[1], attrs: attrsOf(m[2]), text: "", start: m.index! });
    for (const m of this.html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)) out.push({ tag: m[1], attrs: attrsOf(m[2]), text: strip(m[3]), start: m.index! });
    return out.sort((a, b) => a.start - b.start);
  }

  private selectorOf(e: El) {
    if (e.attrs.id) return `#${e.attrs.id}`;
    if (e.tag === "input" && e.attrs.type === "submit") return `input[value="${e.attrs.value}"]`;
    if (e.attrs.name) return `${e.tag}[name="${e.attrs.name}"]`;
    if (e.tag === "a" && e.attrs.href) return `a[href="${e.attrs.href}"]`;
    return undefined;
  }

  private find(target: string): El | undefined {
    const els = this.elements();
    const id = target.match(/^#([\w.-]+)$/)?.[1];
    if (id) return els.find((e) => e.attrs.id === id);
    const a = target.match(/^(\w+)\[(\w+)="([^"]*)"\]$/);
    if (a) return els.find((e) => e.tag === a[1] && e.attrs[a[2]] === a[3]);
    return els.find((e) => (e.tag === "button" || e.tag === "a") && e.text === target);
  }

  private labelText(e: El) {
    if (e.tag === "button" || e.tag === "a") return e.attrs["aria-label"] ?? e.text;
    if (e.tag === "input" && e.attrs.type === "submit") return e.attrs.value ?? "";
    const l = e.attrs.id ? this.html.match(new RegExp(`<label for="${e.attrs.id.replace(/\./g, "\\.")}">([^<]*)</label>`))?.[1] : undefined;
    return decode(l ?? e.attrs.name ?? "");
  }

  async observe(): Promise<PageState> {
    if (this.closed) throw new Error("Session closed.");
    const fields: Field[] = [];
    for (const e of this.elements()) {
      if (e.tag === "input" && e.attrs.type === "hidden") continue;
      // Same rule as the real DOM scan (PAGE_SCAN): plain links aren't controls, only role=button or a.button.
      if (e.tag === "a" && e.attrs.role !== "button" && !/\bbutton\b/.test(e.attrs.class ?? "")) continue;
      const selector = this.selectorOf(e);
      if (!selector) continue;
      const button = e.tag === "button" || e.tag === "a" || (e.tag === "input" && e.attrs.type === "submit");
      fields.push({
        selector,
        kind: button ? "button" : e.tag === "select" ? "select" : "input",
        inputType: e.tag === "input" ? (e.attrs.type ?? "text") : undefined,
        label: this.labelText(e),
        value: e.attrs.type === "password" ? "" : (this.values[selector] ?? ""),
      });
    }
    const title = strip(this.html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "");
    const body = this.html.replace(/<head>[\s\S]*?<\/head>/, "").replace(/<(?:div|p|h\d|tr|li|section)\b/g, "\n$&");
    return { url: this.url, title, text: strip(body).slice(0, 6000), fields };
  }

  goto(url: string) {
    return this.request("GET", url);
  }
  async fill(target: string, value: string): Promise<ActionResult> {
    const e = this.find(target);
    if (!e || !["input", "textarea", "select"].includes(e.tag)) return { success: false, message: `No field ${target}.` };
    this.values[this.selectorOf(e)!] = value;
    return { success: true };
  }
  select(target: string, option: string) {
    return this.fill(target, option);
  }
  async click(target: string): Promise<ActionResult> {
    const e = this.find(target);
    if (!e) return { success: false, message: `Nothing to click at ${target}.` };
    this.clicks.push(target);
    if (e.tag === "a") return this.request("GET", new URL(e.attrs.href, this.url).toString());
    // A submit: send its form, with what was filled in, hidden inputs and select defaults.
    const form = [...this.html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].find((f) => f.index! < e.start && e.start < f.index! + f[0].length);
    if (!form) return { success: false, message: "That button isn't in a form." };
    const fa = attrsOf(form[1]);
    const data = new URLSearchParams();
    for (const m of form[2].matchAll(/<input\b([^>]*)>|<select\b([^>]*)>([\s\S]*?)<\/select>/g)) {
      const isSelect = m[2] !== undefined;
      const a = attrsOf(isSelect ? m[2] : m[1]);
      if (!a.name || a.type === "submit") continue;
      const sel = a.id ? `#${a.id}` : `${isSelect ? "select" : "input"}[name="${a.name}"]`;
      const first = isSelect ? attrsOf(m[3].match(/<option\b([^>]*)>/)?.[1] ?? "").value : undefined;
      data.set(a.name, this.values[sel] ?? a.value ?? first ?? "");
    }
    const action = new URL(fa.action || this.url, this.url);
    if ((fa.method ?? "get").toLowerCase() === "post") return this.request("POST", action.toString(), data);
    for (const [k, v] of data) action.searchParams.set(k, v);
    return this.request("GET", action.toString());
  }
  async labelFor(target: string) {
    const e = this.find(target);
    return e ? this.labelText(e) : undefined;
  }
  async inputTypeFor(target: string) {
    const e = this.find(target);
    return e?.tag === "input" ? (e.attrs.type ?? "text") : undefined;
  }
  async pageText() {
    return `${(await this.observe()).text}\n${Object.values(this.values).join("\n")}`;
  }
  async saveLogin() {}
  async close() {
    this.closed = true;
  }
}

/** Serve our gyms in-process: route a Request straight to the Next.js route handlers, no server needed. */
export async function inProcessGyms(): Promise<Fetcher> {
  const bank = await import("../../app/gym/bank/[[...path]]/route");
  const rewards = await import("../../app/gym/rewards/[[...path]]/route");
  return async (req) => {
    const u = new URL(req.url);
    const m = u.pathname.match(/^\/gym\/(bank|rewards)\/?(.*)$/);
    if (!m) return new Response("not found", { status: 404 });
    const mod = m[1] === "bank" ? bank : rewards;
    const parts = m[2].split("/").filter(Boolean);
    return (req.method === "POST" ? mod.POST : mod.GET)(req, { params: Promise.resolve({ path: parts }) });
  };
}
