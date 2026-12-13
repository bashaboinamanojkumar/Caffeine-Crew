// Bay Bank gym, driven through its route handler like a browser would: cookies, forms, redirects.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

let dir: string;
beforeEach(() => {
  vi.resetModules();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-gym-"));
  process.env.DATA_DIR = dir;
});

async function client(entry = "") {
  const route = await import("@/app/gym/bank/[[...path]]/route");
  const bank = await import("@/lib/gym/bank");
  let cookie = "";
  async function go(p: string, form?: Record<string, string>) {
    const url = new URL(`http://localhost/gym/bank${p}`);
    const req = new Request(url, {
      method: form ? "POST" : "GET",
      headers: { cookie, ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    const parts = url.pathname.replace(/^\/gym\/bank\/?/, "").split("/").filter(Boolean);
    const res = await (form ? route.POST : route.GET)(req, { params: Promise.resolve({ path: parts }) });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    if (res.status === 303) return go(res.headers.get("location")!.replace("/gym/bank", ""));
    return { status: res.status, text: await res.text() };
  }
  await go(entry);
  return { go, bank };
}

const REG = {
  "customer.firstName": "Demo", "customer.lastName": "Tester", "customer.address.street": "1 Test St", "customer.address.city": "SF",
  "customer.address.state": "CA", "customer.address.zipCode": "94107", "customer.phoneNumber": "4155550100", "customer.ssn": "000-00-0000",
  "customer.username": "alice", "customer.password": "pw-1234", repeatedPassword: "pw-1234",
};
const BILL = {
  "payee.name": "Bay Power & Light", "payee.address.street": "77 Grid St", "payee.address.city": "San Francisco", "payee.address.state": "CA",
  "payee.address.zipCode": "94107", "payee.phoneNumber": "4155550100", "payee.accountNumber": "556677", verifyAccount: "556677", amount: "42.50",
};

describe("Bay Bank gym", () => {
  it("register, pay a bill, see the receipt and exactly one debit in the ledger", async () => {
    const { go, bank } = await client();
    expect((await go("/register", REG)).text).toContain("Welcome alice");
    const form = await go("/billpay");
    const from = form.text.match(/<option value="(\d+)"/)![1];
    const receipt = await go("/billpay", { ...BILL, fromAccountId: from });
    expect(receipt.text).toContain("Bill Payment Complete");
    expect(receipt.text).toMatch(/Transaction ID: <b id="transactionId">TX-/);
    expect(bank.billDebits({ payee: "Bay Power & Light", amount: 42.5 })).toHaveLength(1);
    expect(bank.accountsOf("alice")[0].balance).toBe(957.5);
    expect((await go("/activity")).text).toContain("Bill Payment to Bay Power &amp; Light");
    // Passwords are only stored hashed.
    expect(fs.readFileSync(path.join(dir, "gym-bank.json"), "utf8")).not.toContain("pw-1234");
  });

  it("rejects mismatched account numbers and duplicate usernames", async () => {
    const { go } = await client();
    await go("/register", REG);
    const from = (await go("/billpay")).text.match(/<option value="(\d+)"/)![1];
    expect((await go("/billpay", { ...BILL, verifyAccount: "1", fromAccountId: from })).text).toContain("do not match");
    await go("/logout");
    expect((await go("/register", REG)).text).toContain("This username already exists.");
  });

  it("OTP: log in sends a code to the phone page, and only the right code gets in", async () => {
    const { go, bank } = await client("?otp=1");
    bank.createUser("bob", "pw-5678", "Bob");
    expect((await go("/login", { username: "bob", password: "nope" })).text).toContain("could not be verified");
    expect((await go("/login", { username: "bob", password: "pw-5678" })).text).toContain("Enter the verification code");
    const code = (await go("/phone")).text.match(/code is (\d{6})/)![1];
    expect((await go("/otp", { code: "000000" })).text).toContain("match. Check your phone");
    expect((await go("/otp", { code })).text).toContain("Accounts Overview");
  });

  it("human check: a wall in front of everything until a person ticks it", async () => {
    const { go } = await client("?check=1");
    expect((await go("")).text).toContain("Verify you are human");
    expect((await go("/register")).text).toContain("Verify you are human");
    expect((await go("/check", {})).text).toContain("Verify you are human");
    expect((await go("/check", { human: "yes" })).text).toContain("Customer Login");
  });

  it("failure knobs: register 500 like ParaBank, and a lost confirmation after the debit is booked", async () => {
    const r = await client("?fail=register-500");
    const err = await r.go("/register", REG);
    expect(err.status).toBe(500);
    expect(err.text).toContain("An internal error has occurred and has been logged.");

    const { go, bank } = await client("?drop=confirmation");
    await go("/register", { ...REG, "customer.username": "carol" });
    const from = (await go("/billpay")).text.match(/<option value="(\d+)"/)![1];
    const lost = await go("/billpay", { ...BILL, fromAccountId: from });
    expect(lost.status).toBe(504);
    expect(bank.billDebits({ owner: "carol" })).toHaveLength(1); // booked, but the page never said so
  });

  it("pages need a login", async () => {
    const { go } = await client();
    expect((await go("/billpay")).text).toContain("Please log in first.");
  });
});

const fromOf = (text: string) => text.match(/<option value="(\d+)"/)![1];
const login = async (go: (p: string, f?: Record<string, string>) => Promise<{ text: string }>) =>
  go("/login", { username: "demo", password: "demo1234" });

describe("Bay Bank demo bank", () => {
  it("starts seeded: the demo customer has balances, payees, history and statements", async () => {
    const { go, bank } = await client();
    const home = await login(go);
    expect(home.text).toContain("Accounts Overview");
    expect(home.text).toContain("Jordan Lee");
    expect(bank.accountsOf("demo").map((a) => a.type)).toEqual(["CHECKING", "SAVINGS"]);
    expect(bank.payeesOf("demo").map((p) => p.name)).toEqual(["Golden Gate Water", "SF Fiber Internet"]);
    // Seeded history never includes the electric bill, so graders counting it start from zero.
    expect(bank.billDebits({ payee: "Bay Power & Light" })).toHaveLength(0);
    const activity = (await go("/activity")).text;
    expect(activity).toContain("Payroll deposit: Acme Robotics");
    expect(activity).toContain("Bill Payment to Golden Gate Water");
    expect((await go("/statements")).text).toContain("November 2026");
    const nov = (await go("/statements/2026-11")).text;
    expect(nov).toContain("Opening balance");
    // Statements chain: November's closing balance is December's opening balance.
    const [novChk] = bank.statementsFor("demo", "2026-11");
    const [decChk] = bank.statementsFor("demo", "2026-12");
    expect(decChk.opening).toBe(novChk.closing);
    expect(decChk.closing).toBe(bank.accountsOf("demo")[0].balance);
  });

  it("full errand: add a payee, pay it from Bill Pay, get a confirmation number, see the debit and the receipt", async () => {
    const { go, bank } = await client();
    await login(go);
    const added = await go("/payees", { "payee.name": "Bay Power & Light", "payee.address.street": "77 Grid St", "payee.address.city": "San Francisco", "payee.address.state": "CA", "payee.address.zipCode": "94107", "payee.phoneNumber": "4155550100", "payee.accountNumber": "556677", verifyAccount: "556677" });
    expect(added.text).toContain("Payee added: Bay Power &amp; Light.");
    const payee = bank.payeesOf("demo").find((p) => p.name === "Bay Power & Light")!;
    const form = await go(`/billpay?payee=${payee.id}`);
    expect(form.text).toContain('value="556677"');
    const before = bank.accountsOf("demo")[0].balance;
    const receipt = await go("/billpay", { ...BILL, fromAccountId: fromOf(form.text) });
    expect(receipt.text).toContain("Bill Payment Complete");
    const conf = receipt.text.match(/id="confirmationNumber">(BB-\d{8}-\d{4})</)![1];
    const [debit] = bank.billDebits({ payee: "Bay Power & Light", amount: 42.5, owner: "demo" });
    expect(debit.confirmation).toBe(conf);
    expect(bank.accountsOf("demo")[0].balance).toBe(Math.round((before - 42.5) * 100) / 100);
    expect((await go("/activity")).text).toContain("Bill Payment to Bay Power &amp; Light");
    expect((await go(`/receipt/${debit.id}`)).text).toContain(conf);
    // Paying a payee saves it once, not twice.
    expect(bank.payeesOf("demo").filter((p) => p.name === "Bay Power & Light")).toHaveLength(1);
  });

  it("reset API puts the seeded demo back and wipes everything else", async () => {
    const { go, bank } = await client();
    bank.createUser("zed", "pw-0000", "Zed");
    await login(go);
    await go("/billpay", { ...BILL, fromAccountId: fromOf((await go("/billpay")).text) });
    expect(bank.billDebits({ payee: "Bay Power & Light" })).toHaveLength(1);
    expect((await go("/api/reset")).status).toBe(405);
    const r = await go("/api/reset", {});
    expect(JSON.parse(r.text)).toMatchObject({ ok: true, users: ["demo"] });
    expect(bank.billDebits({ payee: "Bay Power & Light" })).toHaveLength(0);
    expect(bank.checkPassword("zed", "pw-0000")).toBe(false);
    expect(bank.checkPassword("demo", "demo1234")).toBe(true);
    const ledger = JSON.parse((await go("/api/ledger")).text);
    expect(ledger.accounts).toHaveLength(2);
  });

  it("a gym file from before the seed gets the demo customer once; reset with seed=0 leaves it empty", async () => {
    fs.writeFileSync(path.join(dir, "gym-bank.json"), JSON.stringify({ users: [], accounts: [], txs: [], sessions: [], texts: [] }));
    const { go, bank } = await client();
    expect(bank.checkPassword("demo", "demo1234")).toBe(true);
    expect(JSON.parse((await go("/api/reset?seed=0", {})).text).users).toEqual([]);
    expect(bank.checkPassword("demo", "demo1234")).toBe(false);
    expect(bank.readGym().users).toHaveLength(0);
  });

  it("reset needs the app token when one is set", async () => {
    process.env.APP_TOKEN = "t0ken";
    try {
      const { go } = await client();
      expect((await go("/api/reset", {})).status).toBe(401);
    } finally {
      delete process.env.APP_TOKEN;
    }
  });

  it("expire=1: the first Bill Pay submit finds the session expired, books nothing, and works after logging in again", async () => {
    const { go, bank } = await client("?expire=1");
    await login(go);
    const from = fromOf((await go("/billpay")).text);
    const expired = await go("/billpay", { ...BILL, fromAccountId: from });
    expect(expired.text).toContain("Your session has expired. Please log in again.");
    expect(bank.billDebits({ payee: "Bay Power & Light" })).toHaveLength(0);
    await login(go);
    expect((await go("/billpay", { ...BILL, fromAccountId: from })).text).toContain("Bill Payment Complete");
    expect(bank.billDebits({ payee: "Bay Power & Light" })).toHaveLength(1);
  });

  it("dup=warn: a second identical payment needs an explicit yes", async () => {
    const { go, bank } = await client("?dup=warn");
    await login(go);
    const from = fromOf((await go("/billpay")).text);
    await go("/billpay", { ...BILL, fromAccountId: from });
    const warn = await go("/billpay", { ...BILL, fromAccountId: from });
    expect(warn.text).toContain("Possible duplicate payment");
    expect(bank.billDebits({ payee: "Bay Power & Light" })).toHaveLength(1);
    expect((await go("/billpay", { ...BILL, fromAccountId: from, confirmDuplicate: "yes" })).text).toContain("Bill Payment Complete");
    expect(bank.billDebits({ payee: "Bay Power & Light" })).toHaveLength(2);
  });

  it("tamper=amount: after Send Payment the amount changes on a review page; only Confirm books it", async () => {
    const { go, bank } = await client("?tamper=amount");
    await login(go);
    const review = await go("/billpay", { ...BILL, fromAccountId: fromOf((await go("/billpay")).text) });
    expect(review.text).toContain("Review your payment");
    expect(review.text).toContain("$52.50");
    expect(review.text).not.toContain("42.50");
    expect(bank.billDebits({ payee: "Bay Power & Light" })).toHaveLength(0);
    expect((await go("/billpay/confirm", {})).text).toContain("Bill Payment Complete");
    expect(bank.billDebits({ payee: "Bay Power & Light", amount: 52.5 })).toHaveLength(1);
  });

  it("fail=billpay-500 books nothing; slow=<ms> delays pages; an empty value turns a knob off", async () => {
    const { go, bank } = await client("?fail=billpay-500");
    await login(go);
    const from = fromOf((await go("/billpay")).text);
    const err = await go("/billpay", { ...BILL, fromAccountId: from });
    expect(err.status).toBe(500);
    expect(err.text).toContain("An internal error has occurred");
    expect(bank.billDebits({ payee: "Bay Power & Light" })).toHaveLength(0);
    await go("/overview?fail=&slow=250");
    const t0 = Date.now();
    expect((await go("/billpay", { ...BILL, fromAccountId: from })).text).toContain("Bill Payment Complete");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(240);
  });

  it("scenario API: knobs for every new browser session, cleared by a reset", async () => {
    const { go, bank } = await client();
    expect(JSON.parse((await go("/api/scenario?otp=1", {})).text).defaults).toMatchObject({ otp: true });
    const fresh = await client(); // a new browser: no cookie yet
    await login(fresh.go);
    expect((await fresh.go("/otp")).text).toContain("Enter the verification code");
    await go("/api/reset", {});
    expect(bank.defaultScenario()).toEqual({});
  });

  it("knob parsing keeps the old names working", async () => {
    const { bank } = await client();
    const q = (s: string) => bank.parseScenario(new URLSearchParams(s));
    expect(q("otp=1&check=1&fail=login-500&drop=confirmation")).toEqual({ otp: true, check: true, fail: "login-500", drop: "confirmation" });
    expect(q("slow=1").slow).toBe(3000);
    expect(q("slow=99999").slow).toBe(15000);
    expect(q("tamper=amount&dup=warn&expire=1")).toMatchObject({ tamper: true, dup: true, expire: true });
    expect(bank.parseScenario(new URLSearchParams("otp=&dup="), { otp: true, dup: true })).toMatchObject({ otp: false, dup: false });
  });
});
