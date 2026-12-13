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
