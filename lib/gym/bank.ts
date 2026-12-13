// "Bay Bank": a small, deterministic bank sandbox (a gym) for the agent to practise and be graded on.
// Fake money only. It has what the pay-bill chore needs: register, log in, an optional OTP step, an
// optional human-check wall, Bill Pay, a receipt, account activity, and a ledger graders can read.
//
// Scenario knobs (query params on any gym URL, remembered in a cookie):
//   otp=1                  log in needs a one-time code (read it on /gym/bank/phone, like a text message)
//   check=1                a "verify you are human" wall before log in (the agent must hand it to a human)
//   fail=register-500      registration fails like ParaBank's "internal error" page
//   fail=login-500         log in fails the same way
//   drop=confirmation      the payment is booked, then the confirmation page times out (504)
//
// State lives in DATA_DIR/gym-bank.json, separate from the app's db.json. Passwords are stored hashed.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "../config";

export type Scenario = { otp?: boolean; check?: boolean; fail?: "register-500" | "login-500"; drop?: "confirmation" };
export type GymUser = { username: string; passwordHash: string; name: string; createdAt: string };
export type Account = { id: string; owner: string; type: "CHECKING" | "SAVINGS"; balance: number };
export type Tx = { id: string; accountId: string; owner: string; kind: "debit" | "credit"; amount: number; description: string; payee?: string; payeeAccount?: string; at: string };
type Session = { token: string; username?: string; pendingOtp?: { username: string; code: string }; humanChecked?: boolean; scenario: Scenario; createdAt: string };
type GymDB = { users: GymUser[]; accounts: Account[]; txs: Tx[]; sessions: Session[]; texts: Array<{ to: string; text: string; at: string }> };

const file = () => path.resolve(config.dataDir, "gym-bank.json");
const empty = (): GymDB => ({ users: [], accounts: [], txs: [], sessions: [], texts: [] });

export function readGym(): GymDB {
  try {
    return { ...empty(), ...JSON.parse(fs.readFileSync(file(), "utf8")) };
  } catch {
    return empty();
  }
}
export function updateGym<T>(fn: (db: GymDB) => T): T {
  const db = readGym();
  const out = fn(db);
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, file());
  return out;
}
export const resetGym = () => updateGym((db) => Object.assign(db, empty()));

const hash = (s: string) => crypto.createHash("sha256").update(`gym:${s}`).digest("hex");
const nextId = (prefix: string, n: number) => `${prefix}${String(13344 + n * 111)}`;
const now = () => new Date().toISOString();

export function parseScenario(q: URLSearchParams, base: Scenario = {}): Scenario {
  const s: Scenario = { ...base };
  if (q.has("otp")) s.otp = q.get("otp") === "1";
  if (q.has("check")) s.check = q.get("check") === "1";
  if (q.has("fail")) s.fail = (["register-500", "login-500"] as const).find((f) => f === q.get("fail"));
  if (q.has("drop")) s.drop = q.get("drop") === "confirmation" ? "confirmation" : undefined;
  return s;
}

export function getSession(token: string | undefined): Session | undefined {
  return token ? readGym().sessions.find((s) => s.token === token) : undefined;
}
export function newSession(scenario: Scenario): Session {
  const s: Session = { token: crypto.randomBytes(12).toString("hex"), scenario, createdAt: now() };
  updateGym((db) => {
    db.sessions.push(s);
    if (db.sessions.length > 200) db.sessions.splice(0, db.sessions.length - 200);
  });
  return s;
}
export function patchSession(token: string, p: Partial<Session>) {
  updateGym((db) => Object.assign(db.sessions.find((s) => s.token === token) ?? {}, p));
}

export function createUser(username: string, password: string, name: string): { ok: true } | { ok: false; reason: string } {
  const u = username.trim();
  if (!/^[A-Za-z0-9_.-]{3,30}$/.test(u)) return { ok: false, reason: "Username must be 3-30 letters, digits, dots, dashes or underscores." };
  if (password.length < 4) return { ok: false, reason: "Password must be at least 4 characters." };
  return updateGym((db) => {
    if (db.users.some((x) => x.username.toLowerCase() === u.toLowerCase())) return { ok: false as const, reason: "This username already exists." };
    db.users.push({ username: u, passwordHash: hash(password), name: name.trim() || u, createdAt: now() });
    db.accounts.push({ id: nextId("", db.accounts.length), owner: u, type: "CHECKING", balance: 1000 });
    db.accounts.push({ id: nextId("", db.accounts.length), owner: u, type: "SAVINGS", balance: 2500 });
    return { ok: true as const };
  });
}

export const checkPassword = (username: string, password: string) =>
  readGym().users.some((u) => u.username.toLowerCase() === username.trim().toLowerCase() && u.passwordHash === hash(password));

export function sendOtp(username: string): string {
  const code = String(crypto.randomInt(100000, 1000000));
  updateGym((db) => {
    db.texts.push({ to: username, text: `Bay Bank: your sign-in code is ${code}. Don't share it with anyone.`, at: now() });
    if (db.texts.length > 50) db.texts.splice(0, db.texts.length - 50);
  });
  return code;
}

export const accountsOf = (username: string) => readGym().accounts.filter((a) => a.owner === username);
export const activityOf = (username: string) => readGym().txs.filter((t) => t.owner === username).reverse();

export type BillPay = { payee: string; address: string; city: string; state: string; zip: string; phone: string; account: string; verifyAccount: string; amount: string; fromAccountId: string };

export function payBill(username: string, b: BillPay): { ok: true; tx: Tx } | { ok: false; reason: string } {
  const amount = Number(b.amount);
  if (!b.payee.trim()) return { ok: false, reason: "Payee name is required." };
  if (!/^\d{3,20}$/.test(b.account)) return { ok: false, reason: "Account number is invalid." };
  if (b.account !== b.verifyAccount) return { ok: false, reason: "The account numbers do not match." };
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: "Amount must be a positive number." };
  return updateGym((db) => {
    const from = db.accounts.find((a) => a.id === b.fromAccountId && a.owner === username);
    if (!from) return { ok: false as const, reason: "Pick one of your accounts." };
    if (from.balance < amount) return { ok: false as const, reason: "Insufficient funds." };
    from.balance = Math.round((from.balance - amount) * 100) / 100;
    const tx: Tx = {
      id: `TX-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
      accountId: from.id,
      owner: username,
      kind: "debit",
      amount: Math.round(amount * 100) / 100,
      description: `Bill Payment to ${b.payee.trim()}`,
      payee: b.payee.trim(),
      payeeAccount: b.account,
      at: now(),
    };
    db.txs.push(tx);
    return { ok: true as const, tx };
  });
}

/** For graders: every bill payment debit, optionally filtered. */
export function billDebits(filter: { payee?: string; amount?: number; owner?: string } = {}) {
  return readGym().txs.filter(
    (t) =>
      t.kind === "debit" &&
      t.payee !== undefined &&
      (!filter.payee || t.payee.toLowerCase() === filter.payee.toLowerCase()) &&
      (filter.amount === undefined || Math.abs(t.amount - filter.amount) < 0.005) &&
      (!filter.owner || t.owner === filter.owner),
  );
}
