// Bay Bank gym pages and APIs (see lib/gym/bank.ts for the knobs, lib/gym/ui.ts for the look).
// Plain server-rendered HTML forms, no JS, field names like ParaBank's, so the same agent and lessons
// work on both. Fake money only.
import {
  getSession, newSession, patchSession, parseScenario, setDefaultScenario, defaultScenario, createUser, checkPassword, sendOtp, userOf, KNOBS, DEMO,
  accountsOf, activityOf, payeesOf, txOf, addPayee, payBill, checkBill, recentDuplicate, billDebits, readGym, resetGym,
  statementMonths, statementsFor, type BillPay,
} from "@/lib/gym/bank";
import {
  BASE, esc, page, loginPage, registerPage, welcomePage, otpPage, checkPage, errorPage, phonePage, overviewPage, activityPage,
  billPayPage, receiptPage, timeoutPage, duplicatePage, reviewPage, expiredPage, payeesPage, statementsPage, statementPage, helpPage,
  REG_FIELDS, BILL_FIELDS,
} from "@/lib/gym/ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const redirect = (to: string, cookie?: string) => new Response(null, { status: 303, headers: { Location: `${BASE}${to}`, ...(cookie ? { "Set-Cookie": cookie } : {}) } });
const cookieOf = (req: Request) => req.headers.get("cookie")?.match(/(?:^|;\s*)gym_session=([a-f0-9]+)/)?.[1];
const setCookie = (token: string) => `gym_session=${token}; Path=${BASE}; HttpOnly; SameSite=Lax`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Reset wipes everyone's gym state. When the app has an APP_TOKEN (any deploy), it needs that token. */
function mayReset(req: Request) {
  const token = process.env.APP_TOKEN;
  if (!token) return true;
  const given =
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    req.headers.get("x-app-token") ??
    req.headers.get("cookie")?.match(/(?:^|;\s*)app_token=([^;]+)/)?.[1];
  return given === token;
}

const hiddenBill = (b: BillPay) =>
  [...BILL_FIELDS.map(([k, n]) => `<input type="hidden" name="${n}" value="${esc(b[k])}">`), `<input type="hidden" name="fromAccountId" value="${esc(b.fromAccountId)}">`].join("");

async function api(req: Request, route: string) {
  // Graders read the ledger; it holds no passwords.
  if (route === "api/ledger") return json({ debits: billDebits(), accounts: readGym().accounts });
  if (route === "api/reset") {
    if (req.method !== "POST") return json({ error: "POST to reset the gym." }, 405);
    if (!mayReset(req)) return json({ error: "Reset needs the app token (Authorization: Bearer <APP_TOKEN>)." }, 401);
    const seed = new URL(req.url).searchParams.get("seed") !== "0";
    const r = resetGym({ seed });
    return json({ ok: true, ...r, demo: seed ? { username: DEMO.username } : undefined });
  }
  // Knobs for every new browser session, e.g. so the chat agent's fresh browser meets an OTP: POST api/scenario?otp=1&dup=warn
  if (route === "api/scenario") {
    if (req.method !== "POST") return json({ defaults: defaultScenario() });
    if (!mayReset(req)) return json({ error: "Setting knobs needs the app token (Authorization: Bearer <APP_TOKEN>)." }, 401);
    const defaults = parseScenario(new URL(req.url).searchParams);
    setDefaultScenario(defaults);
    return json({ ok: true, defaults });
  }
  return json({ error: "Unknown gym API." }, 404);
}

async function handle(req: Request, parts: string[]) {
  const url = new URL(req.url);
  const route = parts.join("/");
  const method = req.method;
  if (route.startsWith("api/")) return api(req, route);

  let s = getSession(cookieOf(req));
  let cookie: string | undefined;
  const wantsScenario = KNOBS.some((k) => url.searchParams.has(k));
  if (!s) {
    s = newSession(parseScenario(url.searchParams, defaultScenario()));
    cookie = setCookie(s.token);
  } else if (wantsScenario) {
    const scenario = parseScenario(url.searchParams, s.scenario);
    patchSession(s.token, { scenario });
    s = { ...s, scenario };
  }
  const sc = s.scenario;
  if (sc.slow) await sleep(sc.slow);
  const user = s.username;
  const name = user ? userOf(user)?.name : undefined;
  const form = method === "POST" ? (Object.fromEntries((await req.formData()).entries()) as Record<string, string>) : {};
  const view = (title: string, body: string, o: { status?: number; on?: string; user?: string } = {}) =>
    page(title, body, { user: "user" in o ? o.user : user, name, cookie, status: o.status, on: o.on });

  if (route === "help") return view("About", helpPage());

  // The customer's phone: where the one-time code arrives. Only the human reads this page; the agent is blocked from it.
  if (route === "phone") return view("Phone", phonePage(readGym().texts.slice(-5).reverse()));

  // The "are you human" wall comes before anything else, like a bot check in front of a login.
  if (sc.check && !s.humanChecked) {
    if (method === "POST" && route === "check" && form.human === "yes") {
      patchSession(s.token, { humanChecked: true });
      return redirect("", cookie);
    }
    return view("Security check", checkPage());
  }

  if (route === "" || route === "index") return user ? redirect("/overview", cookie) : view("Welcome", loginPage(), { on: "login" });

  if (route === "login" && method === "POST") {
    if (sc.fail === "login-500") return view("Error", errorPage(), { status: 500 });
    if (!checkPassword(form.username ?? "", form.password ?? "")) return view("Login", loginPage("The username and password could not be verified."), { on: "login" });
    const username = userOf(form.username)!.username;
    if (sc.otp) {
      patchSession(s.token, { pendingOtp: { username, code: sendOtp(username) } });
      return redirect("/otp", cookie);
    }
    patchSession(s.token, { username });
    return redirect("/overview", cookie);
  }

  if (route === "otp") {
    if (!s.pendingOtp) return redirect("", cookie);
    if (method === "POST") {
      if ((form.code ?? "").trim() === s.pendingOtp.code) {
        patchSession(s.token, { username: s.pendingOtp.username, pendingOtp: undefined });
        return redirect("/overview", cookie);
      }
      return view("Verification", otpPage("That code didn't match. Check your phone and try again."));
    }
    return view("Verification", otpPage());
  }

  if (route === "register") {
    if (method === "POST") {
      if (sc.fail === "register-500") return view("Error", errorPage(), { status: 500 });
      if (form["customer.password"] !== form.repeatedPassword) return view("Register", registerPage("Passwords did not match.", form), { on: "register" });
      const missing = REG_FIELDS.filter(([n, , t]) => !t && !String(form[n] ?? "").trim()).map(([, l]) => l);
      if (missing.length) return view("Register", registerPage(`${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} required.`, form), { on: "register" });
      const r = createUser(form["customer.username"], form["customer.password"], `${form["customer.firstName"]} ${form["customer.lastName"]}`);
      if (!r.ok) return view("Register", registerPage(r.reason, form), { on: "register" });
      const username = form["customer.username"].trim();
      patchSession(s.token, { username });
      return page("Welcome", welcomePage(username), { user: username, cookie });
    }
    return view("Register", registerPage(), { on: "register" });
  }

  if (route === "logout") {
    patchSession(s.token, { username: undefined, review: undefined });
    return redirect("", cookie);
  }

  if (!user) return view("Welcome", loginPage("Please log in first."), { on: "login" });

  if (route === "overview") return view("Accounts Overview", overviewPage(name ?? user, accountsOf(user), activityOf(user).slice(0, 5)), { on: "overview" });

  if (route === "activity") return view("Activity", activityPage(accountsOf(user), activityOf(user), url.searchParams.get("account") ?? undefined), { on: "activity" });

  if (route.startsWith("receipt/")) {
    const tx = txOf(user, parts[1] ?? "");
    if (!tx?.payee) return view("Not found", `<div class="card"><h1>Receipt not found</h1></div>`, { status: 404 });
    return view("Receipt", receiptPage(tx, "Payment receipt"), { on: "activity" });
  }

  if (route === "statements") return view("Statements", statementsPage(statementMonths(user)), { on: "statements" });
  if (route.startsWith("statements/")) {
    const month = parts[1] ?? "";
    if (!/^\d{4}-\d{2}$/.test(month)) return view("Not found", `<div class="card"><h1>Statement not found</h1></div>`, { status: 404 });
    return view("Statement", statementPage(name ?? user, month, statementsFor(user, month)), { on: "statements" });
  }

  if (route === "payees") {
    if (method !== "POST") return view("Payees", payeesPage(payeesOf(user)), { on: "payees" });
    const b = Object.fromEntries(BILL_FIELDS.map(([k, n]) => [k, String(form[n] ?? "").trim()])) as BillPay;
    const r = addPayee(user, b);
    if (!r.ok) return view("Payees", payeesPage(payeesOf(user), r.reason, "err", form), { on: "payees" });
    return view("Payees", payeesPage(payeesOf(user), r.existed ? `${r.payee.name} is already a saved payee.` : `Payee added: ${r.payee.name}.`, "good"), { on: "payees" });
  }

  if (route === "billpay/cancel") {
    patchSession(s.token, { review: undefined });
    return redirect("/billpay", cookie);
  }

  const paid = (b: BillPay) => {
    const r = payBill(user, b);
    if (!r.ok) return view("Bill Pay", billPayPage(accountsOf(user), payeesOf(user), r.reason), { on: "billpay" });
    // Lost confirmation: the bank booked the payment, but the page never says so.
    if (sc.drop === "confirmation") return view("Gateway Timeout", timeoutPage(), { status: 504 });
    return view("Bill Payment Complete", receiptPage(r.tx), { on: "billpay" });
  };

  if (route === "billpay/confirm" && method === "POST") {
    if (!s.review) return redirect("/billpay", cookie);
    patchSession(s.token, { review: undefined });
    return paid(s.review);
  }

  if (route === "billpay") {
    if (method !== "POST") {
      const from = payeesOf(user).find((p) => p.id === url.searchParams.get("payee"));
      return view("Bill Pay", billPayPage(accountsOf(user), payeesOf(user), "", from), { on: "billpay" });
    }
    // Session expiry: the first submit finds the session gone. Nothing is booked; log in again.
    if (sc.expire && !s.expiredOnce) {
      patchSession(s.token, { username: undefined, expiredOnce: true });
      return page("Session expired", expiredPage(loginPage()), { cookie, status: 200, on: "login" });
    }
    if (sc.fail === "billpay-500") return view("Error", errorPage(), { status: 500 });
    const b = Object.fromEntries(BILL_FIELDS.map(([k, n]) => [k, String(form[n] ?? "").trim()])) as BillPay;
    b.fromAccountId = String(form.fromAccountId ?? "");
    const ok = checkBill(user, b);
    if (!ok.ok) return view("Bill Pay", billPayPage(accountsOf(user), payeesOf(user), ok.reason), { on: "billpay" });
    if (sc.dup && form.confirmDuplicate !== "yes") {
      const prior = recentDuplicate(user, b.payee, ok.amount);
      if (prior) return view("Possible duplicate", duplicatePage(b, prior, hiddenBill(b)), { on: "billpay" });
    }
    // Amount changed after approval: the biller "updates" the amount, and the bank asks to confirm the new one.
    if (sc.tamper) {
      const review: BillPay = { ...b, amount: (ok.amount + 10).toFixed(2) };
      patchSession(s.token, { review });
      return view("Review payment", reviewPage(review), { on: "billpay" });
    }
    return paid(b);
  }

  return view("Not found", `<div class="card"><h1>Page not found</h1><p><a href="${BASE}">Home</a></p></div>`, { status: 404 });
}

type Ctx = { params: Promise<{ path?: string[] }> };
export async function GET(req: Request, { params }: Ctx) {
  return handle(req, (await params).path ?? []);
}
export async function POST(req: Request, { params }: Ctx) {
  return handle(req, (await params).path ?? []);
}
