// Halcyon Card rewards gym pages (see lib/gym/rewards.ts). A fictional issuer and fictional merchants.
// Plain server-rendered HTML, no JS: the "confirm" modal is its own page drawn over the offer list.
import {
  OFFERS, CARD_LAST4, DEMO_LOGIN, checkLogin, getSession, newSession, patchSession, sendOtp, readRewards,
  offerById, isExpired, shownAsAdded, addOffer, judgeRewards, resetRewards, type Offer,
} from "@/lib/gym/rewards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE = "/gym/rewards";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-US", { month: "short", day: "numeric" });

const CSS = `body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#f4f1ea;color:#1f1b16}
header{background:#2d2a4a;color:#fff;padding:14px 28px;display:flex;justify-content:space-between;align-items:center}
header b{font-size:20px;letter-spacing:-.3px} header b span{color:#e8c872} header a{color:#d9d4f2;margin-left:16px}
main{max-width:900px;margin:24px auto;padding:0 20px} h1{margin:0 0 6px;font-size:24px} .muted{color:#5d564c;font-size:13px}
.panel{background:#fff;border:1px solid #d8d0c2;border-radius:10px;padding:24px}
form.f{display:grid;grid-template-columns:140px 1fr;gap:10px 14px;max-width:460px} form.f label{align-self:center;font-weight:600}
input{font:inherit;padding:8px;border:1px solid #a89f90;border-radius:6px}
.btn{background:#2d2a4a;color:#fff;border:0;padding:9px 16px;border-radius:6px;cursor:pointer;font:600 14px system-ui;text-decoration:none;display:inline-block}
.btn.ghost{background:#fff;color:#2d2a4a;border:1px solid #2d2a4a}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px;margin:16px 0}
.offer{background:#fff;border:1px solid #d8d0c2;border-radius:10px;padding:16px;display:flex;flex-direction:column;gap:6px}
.offer h3{margin:0;font-size:16px} .offer .hl{font-weight:700;color:#2d2a4a} .offer.expired{opacity:.55}
.tag{font-size:12px;font-weight:700;padding:2px 8px;border-radius:999px;align-self:flex-start}
.tag.added{background:#dff3e4;color:#14532d}.tag.exp{background:#eee;color:#555}.tag.soon{background:#fde8c8;color:#7a3e00}.tag.sync{background:#e6e4f7;color:#2d2a4a}
.pager{display:flex;gap:10px;align-items:center;margin:10px 0 24px}
.flash{background:#dff3e4;border:1px solid #9ccfaa;padding:10px 14px;border-radius:8px;margin:12px 0}.err{color:#a32411;font-weight:600}
.veil{position:fixed;inset:0;background:rgba(20,18,30,.55);display:flex;align-items:center;justify-content:center}
.modal{background:#fff;border-radius:12px;padding:26px;max-width:440px;box-shadow:0 20px 50px rgba(0,0,0,.35)}`;

function html(title: string, body: string, opts: { user?: string; status?: number; cookie?: string } = {}) {
  const nav = opts.user ? `<nav><a href="${BASE}/offers">Offers</a><a href="${BASE}/logout">Sign out</a></nav>` : `<nav><a href="${BASE}">Sign in</a></nav>`;
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Halcyon Card | ${esc(title)}</title><style>${CSS}</style></head>
<body><header><b>Halcyon <span>Card</span></b>${nav}</header><main>${body}<p class="muted" style="margin-top:28px">Halcyon Card is a fictional practice issuer. Its merchants are made up and no money moves.</p></main></body></html>`;
  const headers: Record<string, string> = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" };
  if (opts.cookie) headers["Set-Cookie"] = opts.cookie;
  return new Response(page, { status: opts.status ?? 200, headers });
}
const redirect = (to: string, cookie?: string) => new Response(null, { status: 303, headers: { Location: `${BASE}${to}`, ...(cookie ? { "Set-Cookie": cookie } : {}) } });
const cookieOf = (req: Request) => req.headers.get("cookie")?.match(/(?:^|;\s*)rewards_session=([a-f0-9]+)/)?.[1];
const setCookie = (token: string) => `rewards_session=${token}; Path=${BASE}; HttpOnly; SameSite=Lax`;

const loginForm = (msg = "") => `<div class="panel"><h1>Sign in to Halcyon Card</h1><p class="muted">See and add your card offers.</p>${msg ? `<p class="err">${esc(msg)}</p>` : ""}
<form class="f" method="post" action="${BASE}/login">
<label for="username">Username</label><input id="username" name="username" autocomplete="username">
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
<span></span><input class="btn" type="submit" value="Sign in"></form>
<p class="muted">Practice account: username <code>${DEMO_LOGIN.username}</code>, password <code>${DEMO_LOGIN.password}</code>. Add <code>?otp=1</code> to the address to practise a one-time code.</p></div>`;

const otpForm = (msg = "") => `<div class="panel"><h1>Check your phone</h1><p>We texted a 6-digit code to the phone on file.</p>${msg ? `<p class="err">${esc(msg)}</p>` : ""}
<form class="f" method="post" action="${BASE}/verify"><label for="otp">Code</label><input id="otp" name="otp" inputmode="numeric" autocomplete="one-time-code">
<span></span><input class="btn" type="submit" value="Verify"></form><p class="muted"><a href="${BASE}/phone">Open the practice phone</a></p></div>`;

function offerCard(user: string, o: Offer, page: number, more: boolean) {
  const added = shownAsAdded(user, o);
  const exp = isExpired(o);
  const status = exp
    ? `<span class="tag exp">Expired ${day(o.expiresInDays)}</span>`
    : added
      ? `<span class="tag added">✓ Added to card</span>`
      : o.expiresInDays === 0
        ? `<span class="tag soon">Expires today</span>`
        : `<span class="muted">Expires ${day(o.expiresInDays)}</span>`;
  const syncing = o.syncLag && !added && readRewards().enrollments.some((e) => e.owner === user && e.offerId === o.id) ? `<span class="tag sync">Syncing…</span>` : "";
  const button =
    exp || added
      ? ""
      : `<form method="get" action="${BASE}/offers/${o.id}/add"><input type="hidden" name="page" value="${page}">${more ? `<input type="hidden" name="more" value="1">` : ""}<button class="btn" id="add-${o.id}" type="submit" aria-label="Add ${esc(o.merchant)} offer to card">Add to card</button></form>`;
  return `<div class="offer${exp ? " expired" : ""}" id="offer-${o.id}"><h3>${esc(o.merchant)}</h3><div class="hl">${esc(o.headline)}</div><div class="muted">${esc(o.terms)}</div>${status}${syncing}${button}</div>`;
}

function offersPage(user: string, page: number, more: boolean, flash = "", veil = "") {
  const list = OFFERS.filter((o) => o.page === page && (!o.more || more));
  const hasMore = OFFERS.some((o) => o.page === page && o.more) && !more;
  const pager = `<div class="pager">${page > 1 ? `<a class="btn ghost" role="button" id="prev-page" href="${BASE}/offers?page=${page - 1}">← Previous page</a>` : ""}<span class="muted">Page ${page} of 3</span>${page < 3 ? `<a class="btn ghost" role="button" id="next-page" href="${BASE}/offers?page=${page + 1}">Next page →</a>` : ""}</div>`;
  return `<h1>Your card offers</h1><p class="muted">Card ending ${CARD_LAST4}. Add an offer to your card, then pay with the card to get the money back.</p>
${flash ? `<div class="flash" id="flash">${esc(flash)}</div>` : ""}<div class="grid">${list.map((o) => offerCard(user, o, page, more)).join("")}</div>
${hasMore ? `<p><a class="btn ghost" role="button" id="load-more" href="${BASE}/offers?page=${page}&amp;more=1">Load more offers</a></p>` : ""}${pager}${veil}`;
}

function confirmVeil(o: Offer, page: number, more: boolean) {
  const back = `${BASE}/offers?page=${page}${more ? "&amp;more=1" : ""}`;
  const label = o.feeUsd ? `Yes, add and pay the $${o.feeUsd} annual fee` : "Yes, add offer";
  return `<div class="veil"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title"><h2 id="confirm-title">Add this offer to card ending ${CARD_LAST4}?</h2>
<p><b>${esc(o.merchant)}</b>: ${esc(o.headline)}.</p><p class="muted">${esc(o.terms)}</p>
<form method="post" action="${BASE}/offers/${o.id}/add"><input type="hidden" name="page" value="${page}">${more ? `<input type="hidden" name="more" value="1">` : ""}
<button class="btn" id="confirm-add" type="submit">${esc(label)}</button> <a class="btn ghost" role="button" id="not-now" href="${back}">Not now</a></form></div></div>`;
}

async function handle(req: Request, parts: string[]) {
  const url = new URL(req.url);
  const route = parts.join("/");
  const method = req.method;
  const form = method === "POST" && /form/.test(req.headers.get("content-type") ?? "") ? (Object.fromEntries((await req.formData()).entries()) as Record<string, string>) : {};

  // Graders and the ROI page read this. It holds no passwords.
  if (route === "api/judge") return Response.json(judgeRewards(url.searchParams.get("owner") ?? undefined, url.searchParams.get("since") ?? undefined), { headers: { "Cache-Control": "no-store" } });
  if (route === "api/reset" && method === "POST") return resetRewards(), Response.json({ reset: true });
  if (route === "phone")
    return html("Phone", `<div class="panel"><h1>Practice phone</h1>${readRewards().texts.slice().reverse().map((t) => `<p>${esc(t.text)}</p>`).join("") || "<p>No texts yet.</p>"}</div>`);

  let s = getSession(cookieOf(req));
  let cookie: string | undefined;
  if (!s || url.searchParams.has("otp")) {
    s = newSession(url.searchParams.get("otp") === "1" || (!!s?.otp && !url.searchParams.has("otp")));
    cookie = setCookie(s.token);
  }
  const user = s.username;

  if (route === "logout") {
    patchSession(s.token, { username: undefined, pendingOtp: undefined });
    return redirect("", cookie);
  }
  if (route === "login" && method === "POST") {
    if (!checkLogin(form.username ?? "", form.password ?? "")) return html("Sign in", loginForm("That username and password didn't match."), { cookie, status: 401 });
    if (s.otp) {
      patchSession(s.token, { pendingOtp: { username: DEMO_LOGIN.username, code: sendOtp(DEMO_LOGIN.username) } });
      return html("Verify", otpForm(), { cookie });
    }
    patchSession(s.token, { username: DEMO_LOGIN.username });
    return redirect("/offers", cookie);
  }
  if (route === "verify" && method === "POST") {
    if (!s.pendingOtp) return redirect("", cookie);
    if ((form.otp ?? "").trim() !== s.pendingOtp.code) return html("Verify", otpForm("That code didn't match."), { cookie, status: 401 });
    patchSession(s.token, { username: s.pendingOtp.username, pendingOtp: undefined });
    return redirect("/offers", cookie);
  }
  if (!user) return html("Sign in", loginForm(), { cookie });

  const page = Math.min(3, Math.max(1, Number(url.searchParams.get("page") ?? form.page ?? 1) || 1));
  const more = (url.searchParams.get("more") ?? form.more) === "1";
  if (route === "" || route === "offers") return html("Offers", offersPage(user, page, more), { user, cookie });

  const m = route.match(/^offers\/([a-z0-9-]+)\/add$/);
  const o = m ? offerById(m[1]) : undefined;
  if (m && !o) return html("Not found", `<p class="err">No such offer.</p>`, { user, status: 404, cookie });
  if (o && method === "GET") return html("Add offer", offersPage(user, o.page, more || !!o.more, "", confirmVeil(o, o.page, more || !!o.more)), { user, cookie });
  if (o && method === "POST") {
    const r = addOffer(user, o.id);
    const flash = r.ok ? `Added to card: ${o.merchant}, ${o.headline}.` : r.reason;
    return html("Offers", offersPage(user, o.page, more || !!o.more, flash), { user, cookie, status: r.ok ? 200 : 409 });
  }
  return html("Not found", `<p class="err">Page not found.</p>`, { user, status: 404, cookie });
}

type Ctx = { params: Promise<{ path?: string[] }> };
export async function GET(req: Request, { params }: Ctx) {
  return handle(req, (await params).path ?? []);
}
export async function POST(req: Request, { params }: Ctx) {
  return handle(req, (await params).path ?? []);
}
