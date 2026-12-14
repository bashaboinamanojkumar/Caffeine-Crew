// A plain-HTTP "browser" for personal-agent-bench trials. The bench's sites are server-rendered HTML on the
// trial's private Docker network, so we don't need Chromium: GET pages, parse forms and links, POST forms.
// Every request runs inside the trial's `main` container (curl), through the Harbor bridge, so the agent
// reaches *.example exactly like a bench agent would. Implements the ReAct loop's Browser interface.
import type { ActionResult, Browser, Field, PageState } from "../../lib/react-agent/browser";

export type Http = (method: "GET" | "POST", url: string, form?: Array<[string, string]>) => Promise<{ url: string; status: number; body: string }>;

type FormInput = { name: string; type: string; value: string; label: string; checked: boolean };
type Form = { action: string; method: string; inputs: FormInput[]; buttons: string[] };
type Link = { text: string; href: string };

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
const strip = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? "") : undefined;
};

export function parsePage(html: string, url: string) {
  const title = strip(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html).replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<script[\s\S]*?<\/script>/gi, "");
  const forms: Form[] = [];
  for (const fm of body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const inner = fm[2];
    const labels = new Map<string, string>();
    for (const l of inner.matchAll(/<label\b[^>]*for=["']?([^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/label>/gi)) labels.set(l[1], strip(l[2]));
    const inputs: FormInput[] = [];
    for (const t of inner.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>|<(input|textarea|select)\b([^>]*)>([\s\S]*?<\/(?:textarea|select)>)?/gi)) {
      if (t[1] !== undefined) {
        // A label that wraps its input (radio buttons): the label text describes that input.
        const inp = t[1].match(/<input\b[^>]*>/i)?.[0];
        if (inp) {
          const name = attr(inp, "name");
          if (name) inputs.push({ name, type: (attr(inp, "type") ?? "text").toLowerCase(), value: attr(inp, "value") ?? "", label: strip(t[1]), checked: /\bchecked\b/i.test(inp) });
        }
        continue;
      }
      const tag = `<${t[2]}${t[3]}>`;
      const name = attr(tag, "name");
      if (!name) continue;
      const kind = t[2].toLowerCase();
      const type = kind === "input" ? (attr(tag, "type") ?? "text").toLowerCase() : kind;
      let value = attr(tag, "value") ?? "";
      if (kind === "textarea") value = decode((t[4] ?? "").replace(/<\/textarea>$/i, ""));
      if (kind === "select") value = attr((t[4] ?? "").match(/<option\b[^>]*selected[^>]*>/i)?.[0] ?? (t[4] ?? "").match(/<option\b[^>]*>/i)?.[0] ?? "", "value") ?? "";
      inputs.push({ name, type, value, label: labels.get(attr(tag, "id") ?? "") ?? name, checked: /\bchecked\b/i.test(tag) });
    }
    const buttons = [...inner.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)].map((b) => strip(b[1]));
    forms.push({ action: new URL(attr(fm[1], "action") ?? url, url).toString(), method: (attr(fm[1], "method") ?? "get").toLowerCase(), inputs, buttons });
  }
  const links: Link[] = [];
  for (const a of body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(a[1], "href");
    const text = strip(a[2]);
    if (href && text && !href.startsWith("#")) links.push({ text, href: new URL(href, url).toString() });
  }
  const text = strip(body.replace(/<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, h, t) => ` [${strip(t)}](${h}) `)).slice(0, 6000);
  return { title, text, forms, links };
}

export class HttpBrowser implements Browser {
  private url = "about:blank";
  private html = "";
  private page = parsePage("", "http://localhost/");
  /** Values the agent typed or picked, by input name (radios: the chosen value). */
  private values = new Map<string, string>();
  /** Every page body seen, for receipts and confirmation numbers. */
  readonly seen: string[] = [];

  constructor(private http: Http) {}

  private async load(method: "GET" | "POST", url: string, form?: Array<[string, string]>): Promise<ActionResult> {
    const r = await this.http(method, url, form);
    this.url = r.url || url;
    this.html = r.body;
    this.page = parsePage(r.body, this.url);
    this.values.clear();
    this.seen.push(strip(r.body));
    return { success: r.status > 0 && r.status < 400, message: `${method} ${this.url} -> ${r.status}` };
  }

  async observe(): Promise<PageState> {
    const fields: Field[] = [];
    for (const f of this.page.forms) {
      for (const i of f.inputs) {
        if (i.type === "hidden" || i.type === "submit") continue;
        if (i.type === "radio") {
          const chosen = this.values.get(i.name) ?? (i.checked ? i.value : "");
          fields.push({ selector: `[name="${i.name}"][value="${i.value}"]`, kind: "input", inputType: "radio", label: i.label, value: chosen === i.value ? "checked" : "" });
          continue;
        }
        fields.push({ selector: `[name="${i.name}"]`, kind: i.type === "select" ? "select" : "input", inputType: i.type, label: i.label, value: i.type === "password" ? "" : (this.values.get(i.name) ?? i.value) });
      }
      for (const b of f.buttons) fields.push({ selector: `text=${b}`, kind: "button", label: b, value: "" });
    }
    const elements = this.page.links.slice(0, 60).map((l) => `text=${l.text} | link | ${l.href}`);
    return { url: this.url, title: this.page.title, text: this.page.text, fields, elements };
  }

  goto(url: string) {
    return this.load("GET", url);
  }

  private input(target: string) {
    const m = target.match(/^\[name="([^"]+)"\](?:\[value="([^"]*)"\])?$/);
    if (!m) return undefined;
    for (const f of this.page.forms) {
      const i = f.inputs.find((x) => x.name === m[1] && (m[2] === undefined || x.value === m[2]));
      if (i) return { form: f, input: i, radioValue: m[2] };
    }
    return undefined;
  }

  async fill(target: string, value: string): Promise<ActionResult> {
    const hit = this.input(target);
    if (!hit) return { success: false, message: `No field ${target}` };
    this.values.set(hit.input.name, value);
    return { success: true };
  }

  async select(target: string, option: string): Promise<ActionResult> {
    return this.fill(target, option);
  }

  private button(target: string) {
    const label = target.replace(/^text=/, "").trim().toLowerCase();
    const form = this.page.forms.find((f) => f.buttons.some((b) => b.toLowerCase() === label));
    const link = this.page.links.find((l) => l.text.toLowerCase() === label);
    return { form, link };
  }

  async click(target: string): Promise<ActionResult> {
    const hit = this.input(target);
    if (hit?.radioValue !== undefined) {
      this.values.set(hit.input.name, hit.radioValue);
      return { success: true };
    }
    const { form, link } = this.button(target);
    if (form) {
      const pairs: Array<[string, string]> = [];
      for (const i of form.inputs) {
        if (i.type === "radio") {
          const v = this.values.get(i.name) ?? (i.checked ? i.value : undefined);
          if (v === i.value) pairs.push([i.name, i.value]);
        } else if (i.type === "checkbox") {
          // Unticked checkboxes aren't sent; fill a checkbox with "" to untick it, any value to tick it.
          const v = this.values.has(i.name) ? this.values.get(i.name) : i.checked ? i.value || "on" : "";
          if (v) pairs.push([i.name, v]);
        } else if (i.type !== "submit") pairs.push([i.name, this.values.get(i.name) ?? i.value]);
      }
      if (form.method === "post") return this.load("POST", form.action, pairs);
      const u = new URL(form.action);
      for (const [k, v] of pairs) u.searchParams.set(k, v);
      return this.load("GET", u.toString());
    }
    if (link) return this.load("GET", link.href);
    return { success: false, message: `Nothing to click at ${target}` };
  }

  async labelFor(target: string) {
    const hit = this.input(target);
    if (hit) return hit.input.label;
    const { form, link } = this.button(target);
    if (form) return target.replace(/^text=/, "");
    return link?.text;
  }

  async inputTypeFor(target: string) {
    return this.input(target)?.input.type;
  }

  async pageText() {
    const typed = [...this.values.entries()].filter(([name]) => !this.page.forms.some((f) => f.inputs.some((i) => i.name === name && i.type === "password")));
    return `${this.page.title}\n${this.page.text}\n${typed.map(([, v]) => v).join("\n")}`;
  }

  async close() {}

  get currentHtml() {
    return this.html;
  }
}
