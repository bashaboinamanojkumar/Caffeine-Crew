// Bay Bank gym pages (see lib/gym/bank.ts). Plain server-rendered HTML forms, no JS, field names like
// ParaBank's, so the same agent and lessons work on both. Fake money only.
import {
  getSession, newSession, patchSession, parseScenario, createUser, checkPassword, sendOtp,
  accountsOf, activityOf, payBill, billDebits, readGym, type BillPay,
} from "@/lib/gym/bank";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE = "/gym/bank";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (n: number) => `$${n.toFixed(2)}`;

const CSS = `body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#eef3f7;color:#14212b}
header{background:#0b4f6c;color:#fff;padding:14px 28px;display:flex;justify-content:space-between;align-items:center}
header b{font-size:20px;letter-spacing:-.5px} header a{color:#cfe8f3;margin-left:16px}
main{max-width:860px;margin:28px auto;background:#fff;border:1px solid #c9d6df;border-radius:8px;padding:28px}
h1{margin:0 0 16px;font-size:24px} table{border-collapse:collapse;width:100%} td,th{padding:8px;border-bottom:1px solid #e2e8ee;text-align:left}
form.f{display:grid;grid-template-columns:180px 1fr;gap:10px 14px;max-width:560px} form.f label{align-self:center;font-weight:600}
input,select{font:inherit;padding:8px;border:1px solid #9fb3c2;border-radius:4px} .btn{grid-column:2;background:#0b4f6c;color:#fff;border:0;padding:10px 16px;border-radius:4px;cursor:pointer;font-weight:600}
.err{color:#a32411;font-weight:600}.ok{color:#11683a}.muted{color:#5b6b78;font-size:13px}.box{border:2px solid #0b4f6c;border-radius:8px;padding:18px;margin-top:10px}`;

function html(title: string, body: string, opts: { user?: string; status?: number; cookie?: string } = {}) {
  const nav = opts.user
    ? `<nav><a href="${BASE}/overview">Accounts Overview</a><a href="${BASE}/billpay">Bill Pay</a><a href="${BASE}/activity">Activity</a><a href="${BASE}/logout">Log Out</a></nav>`
    : `<nav><a href="${BASE}">Log In</a><a href="${BASE}/register">Register</a></nav>`;
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bay Bank | ${esc(title)}</title><style>${CSS}</style></head>
<body><header><b>Bay Bank</b>${nav}</header><main>${body}<p class="muted" style="margin-top:28px">Bay Bank is a practice sandbox. Money here is fake.</p></main></body></html>`;
  const headers: Record<string, string> = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" };
  if (opts.cookie) headers["Set-Cookie"] = opts.cookie;
  return new Response(page, { status: opts.status ?? 200, headers });
}
const redirect = (to: string, cookie?: string) => new Response(null, { status: 303, headers: { Location: `${BASE}${to}`, ...(cookie ? { "Set-Cookie": cookie } : {}) } });
const internalError = (user?: string) =>
  html("Error", `<h1 class="err">Error!</h1><p>An internal error has occurred and has been logged.</p>`, { user, status: 500 });

const cookieOf = (req: Request) => req.headers.get("cookie")?.match(/(?:^|;\s*)gym_session=([a-f0-9]+)/)?.[1];
const setCookie = (token: string) => `gym_session=${token}; Path=${BASE}; HttpOnly; SameSite=Lax`;

const loginForm = (msg = "") => `<h1>Customer Login</h1>${msg ? `<p class="err">${esc(msg)}</p>` : ""}
<form class="f" method="post" action="${BASE}/login">
<label for="username">Username</label><input id="username" name="username" autocomplete="username">
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
<input class="btn" type="submit" value="Log In"></form>
<p><a href="${BASE}/register">Register</a> for a new account.</p>`;

const REG_FIELDS: Array<[string, string, string?]> = [
  ["customer.firstName", "First Name"], ["customer.lastName", "Last Name"], ["customer.address.street", "Address"],
  ["customer.address.city", "City"], ["customer.address.state", "State"], ["customer.address.zipCode", "Zip Code"],
  ["customer.phoneNumber", "Phone #"], ["customer.ssn", "SSN"], ["customer.username", "Username"],
  ["customer.password", "Password", "password"], ["repeatedPassword", "Confirm", "password"],
];
const registerForm = (msg = "", v: Record<string, string> = {}) => `<h1>Signing up is easy!</h1>${msg ? `<p class="err">${esc(msg)}</p>` : ""}
<form class="f" method="post" action="${BASE}/register">
${REG_FIELDS.map(([n, l, t]) => `<label for="${n}">${l}</label><input id="${n}" name="${n}" type="${t ?? "text"}" value="${t ? "" : esc(v[n])}">`).join("\n")}
<input class="btn" type="submit" value="Register"></form>`;

const BILL_FIELDS: Array<[keyof BillPay, string, string]> = [
  ["payee", "payee.name", "Payee Name"], ["address", "payee.address.street", "Address"], ["city", "payee.address.city", "City"],
  ["state", "payee.address.state", "State"], ["zip", "payee.address.zipCode", "Zip Code"], ["phone", "payee.phoneNumber", "Phone #"],
  ["account", "payee.accountNumber", "Account #"], ["verifyAccount", "verifyAccount", "Verify Account #"], ["amount", "amount", "Amount: $"],
];
const billForm = (user: string, msg = "") => `<h1>Bill Payment Service</h1><p>Enter payee information below.</p>${msg ? `<p class="err">${esc(msg)}</p>` : ""}
<form class="f" method="post" action="${BASE}/billpay">
${BILL_FIELDS.map(([, n, l]) => `<label for="${n}">${l}</label><input id="${n}" name="${n}">`).join("\n")}
<label for="fromAccountId">From account #</label><select id="fromAccountId" name="fromAccountId">${accountsOf(user).map((a) => `<option value="${a.id}">${a.id}</option>`).join("")}</select>
<input class="btn" type="submit" value="Send Payment"></form>`;

async function handle(req: Request, parts: string[]) {
  const url = new URL(req.url);
  const route = parts.join("/");
  const method = req.method;

  // Graders read the ledger; it holds no passwords.
  if (route === "api/ledger") return Response.json({ debits: billDebits(), accounts: readGym().accounts }, { headers: { "Cache-Control": "no-store" } });

  let s = getSession(cookieOf(req));
  let cookie: string | undefined;
  const wantsScenario = ["otp", "check", "fail", "drop"].some((k) => url.searchParams.has(k));
  if (!s) {
    s = newSession(parseScenario(url.searchParams));
    cookie = setCookie(s.token);
  } else if (wantsScenario) {
    const scenario = parseScenario(url.searchParams, s.scenario);
    patchSession(s.token, { scenario });
    s = { ...s, scenario };
  }
  const user = s.username;
  const sc = s.scenario;
  const form = method === "POST" ? Object.fromEntries((await req.formData()).entries()) as Record<string, string> : {};

  // The "are you human" wall comes before anything else, like a bot check in front of a login.
  if (sc.check && !s.humanChecked && route !== "phone") {
    if (method === "POST" && route === "check" && form.human === "yes") {
      patchSession(s.token, { humanChecked: true });
      return redirect("", cookie);
    }
    return html("Security check", `<h1>Verify you are human</h1><p>Before you sign in, complete the security check below.</p>
<form method="post" action="${BASE}/check" class="box"><label><input type="checkbox" name="human" value="yes"> I'm not a robot</label>
<p><input class="btn" style="grid-column:auto" type="submit" value="Continue"></p></form>`, { cookie });
  }

  if (route === "" || route === "index") return user ? redirect("/overview", cookie) : html("Welcome", loginForm(), { cookie });

  if (route === "login" && method === "POST") {
    if (sc.fail === "login-500") return internalError();
    if (!checkPassword(form.username ?? "", form.password ?? "")) return html("Login", loginForm("The username and password could not be verified."), { cookie });
    if (sc.otp) {
      patchSession(s.token, { pendingOtp: { username: form.username.trim(), code: sendOtp(form.username.trim()) } });
      return redirect("/otp", cookie);
    }
    patchSession(s.token, { username: form.username.trim() });
    return redirect("/overview", cookie);
  }

  if (route === "otp") {
    if (!s.pendingOtp) return redirect("", cookie);
    if (method === "POST") {
      if ((form.code ?? "").trim() === s.pendingOtp.code) {
        patchSession(s.token, { username: s.pendingOtp.username, pendingOtp: undefined });
        return redirect("/overview", cookie);
      }
      return html("Verification", otpForm("That code didn't match. Check your phone and try again."), { cookie });
    }
    return html("Verification", otpForm(), { cookie });
  }

  // The customer's phone: where the one-time code arrives. Only the human reads this page; the agent is blocked from it.
  if (route === "phone") {
    const texts = readGym().texts.slice(-5).reverse();
    return html("Phone", `<h1>📱 Messages</h1>${texts.length ? texts.map((t) => `<div class="box"><b>To ${esc(t.to)}</b><p>${esc(t.text)}</p><span class="muted">${esc(t.at)}</span></div>`).join("") : "<p>No messages.</p>"}`, { cookie });
  }

  if (route === "register") {
    if (method === "POST") {
      if (sc.fail === "register-500") return internalError();
      if (form["customer.password"] !== form.repeatedPassword) return html("Register", registerForm("Passwords did not match.", form), { cookie });
      const missing = REG_FIELDS.filter(([n, , t]) => !t && !String(form[n] ?? "").trim()).map(([, l]) => l);
      if (missing.length) return html("Register", registerForm(`${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} required.`, form), { cookie });
      const r = createUser(form["customer.username"], form["customer.password"], `${form["customer.firstName"]} ${form["customer.lastName"]}`);
      if (!r.ok) return html("Register", registerForm(r.reason, form), { cookie });
      patchSession(s.token, { username: form["customer.username"].trim() });
      return html("Welcome", `<h1>Welcome ${esc(form["customer.username"])}</h1><p class="ok">Your account was created successfully. You are now logged in.</p><p><a href="${BASE}/overview">Accounts Overview</a></p>`, { user: form["customer.username"], cookie });
    }
    return html("Register", registerForm(), { cookie });
  }

  if (route === "logout") {
    patchSession(s.token, { username: undefined });
    return redirect("", cookie);
  }

  if (!user) return html("Welcome", loginForm("Please log in first."), { cookie });

  if (route === "overview")
    return html("Accounts Overview", `<h1>Accounts Overview</h1><table><tr><th>Account</th><th>Type</th><th>Balance</th></tr>
${accountsOf(user).map((a) => `<tr><td>${a.id}</td><td>${a.type}</td><td>${money(a.balance)}</td></tr>`).join("")}</table>`, { user, cookie });

  if (route === "activity")
    return html("Activity", `<h1>Account Activity</h1><table><tr><th>Date</th><th>Transaction</th><th>Description</th><th>Debit</th><th>From</th></tr>
${activityOf(user).map((t) => `<tr><td>${esc(t.at.slice(0, 16).replace("T", " "))}</td><td>${t.id}</td><td>${esc(t.description)}</td><td>${money(t.amount)}</td><td>${t.accountId}</td></tr>`).join("") || `<tr><td colspan="5">No transactions yet.</td></tr>`}</table>`, { user, cookie });

  if (route === "billpay") {
    if (method !== "POST") return html("Bill Pay", billForm(user), { user, cookie });
    const b = Object.fromEntries(BILL_FIELDS.map(([k, n]) => [k, String(form[n] ?? "").trim()])) as BillPay;
    b.fromAccountId = String(form.fromAccountId ?? "");
    const r = payBill(user, b);
    if (!r.ok) return html("Bill Pay", billForm(user, r.reason), { user, cookie });
    // Lost confirmation: the bank booked the payment, but the page never says so.
    if (sc.drop === "confirmation") return html("Gateway Timeout", `<h1 class="err">504 Gateway Timeout</h1><p>The server took too long to respond. Your request may or may not have been processed.</p>`, { user, status: 504, cookie });
    return html("Bill Payment Complete", `<h1 class="ok">Bill Payment Complete</h1><div class="box">
<p>Bill Payment to <b>${esc(r.tx.payee)}</b> in the amount of <b>${money(r.tx.amount)}</b> from account <b>${r.tx.accountId}</b> was successful.</p>
<p>Transaction ID: <b id="transactionId">${r.tx.id}</b></p></div><p>See all transactions in <a href="${BASE}/activity">Activity</a>.</p>`, { user, cookie });
  }

  return html("Not found", `<h1>Page not found</h1><p><a href="${BASE}">Home</a></p>`, { user, status: 404, cookie });
}

const otpForm = (msg = "") => `<h1>Two-step verification</h1><p>We texted a 6-digit code to your phone. Enter the verification code below.</p>${msg ? `<p class="err">${esc(msg)}</p>` : ""}
<form class="f" method="post" action="${BASE}/otp"><label for="otp">Verification code</label><input id="otp" name="code" inputmode="numeric" autocomplete="one-time-code">
<input class="btn" type="submit" value="Verify"></form>`;

type Ctx = { params: Promise<{ path?: string[] }> };
export async function GET(req: Request, { params }: Ctx) {
  return handle(req, (await params).path ?? []);
}
export async function POST(req: Request, { params }: Ctx) {
  return handle(req, (await params).path ?? []);
}
