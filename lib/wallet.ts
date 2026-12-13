// The Wallet: the user's logins and ways to pay, for any website.
//
// Secrets live in the user's Notte vault (https://docs.notte.cc/docs/logins/vaults), never in db.json:
// - Logins (email/username, password, optional TOTP seed), keyed by the site's root domain. A browser
//   session started with the vault fills them inside Notte: the agent types a stand-in and Notte swaps
//   in the real value in the page. Checked live on Dec 13, 2026; neither this server nor the model sees it.
// - One card per vault (Notte's limit). Notte did not swap card stand-ins in our live check, so the card
//   is read from the vault server-side and typed straight into the page; the model only sees "••••".
// db.json keeps only what a human needs to recognise them: the site and username, or the card's last 4.
import { getRootDomain } from "notte-sdk";
import { notte } from "./notte";
import { read, update, id, now, type PaymentMethod, type WalletLogin } from "./store";

/** The vault calls we use. Injectable so tests run without Notte. */
export type VaultApi = {
  create(name: string): Promise<string>;
  addLogin(vaultId: string, url: string, credentials: { email?: string; username?: string; password: string; mfa_secret?: string }): Promise<void>;
  deleteLogin(vaultId: string, url: string): Promise<void>;
  setCard(vaultId: string, card: { card_holder_name: string; card_number: string; card_cvv: string; card_full_expiration: string }): Promise<void>;
  getCard(vaultId: string): Promise<{ card_holder_name: string; card_number: string; card_cvv: string; card_full_expiration: string }>;
  deleteCard(vaultId: string): Promise<void>;
};

const notteVaults: VaultApi = {
  async create(name) {
    const v = (await notte().vaults.create({ name } as never)) as { vault_id: string };
    return v.vault_id;
  },
  async addLogin(vaultId, url, credentials) {
    await notte().vaults.credentialsAdd(vaultId, { url, credentials } as never);
  },
  async deleteLogin(vaultId, url) {
    await notte().vaults.credentialsDelete(vaultId, { url } as never);
  },
  async setCard(vaultId, card) {
    await notte().vaults.creditCardSet(vaultId, { credit_card: card } as never);
  },
  async getCard(vaultId) {
    return ((await notte().vaults.creditCardGet(vaultId)) as { credit_card: Awaited<ReturnType<VaultApi["getCard"]>> }).credit_card;
  },
  async deleteCard(vaultId) {
    await notte().vaults.creditCardDelete(vaultId);
  },
};

const g = globalThis as typeof globalThis & { __vaultApi?: VaultApi };
export const vaultApi = () => g.__vaultApi ?? notteVaults;
export function setVaultApiForTests(api: VaultApi | undefined) {
  g.__vaultApi = api;
}

export const rootDomain = (urlOrHost: string) => {
  const u = /^https?:\/\//i.test(urlOrHost) ? urlOrHost : `https://${urlOrHost}`;
  try {
    return getRootDomain(u) || new URL(u).hostname;
  } catch {
    return urlOrHost.toLowerCase();
  }
};
/** Does `host` belong to the same site as `siteHost` (same root domain)? */
export const sameSite = (host: string, siteHost: string) => {
  const a = host.toLowerCase();
  const b = siteHost.toLowerCase();
  return a === b || a.endsWith(`.${b}`) || rootDomain(a) === rootDomain(b);
};

export const getVaultId = (userId = "me") => read().users.find((u) => u.id === userId)?.vaultId;

/** The user's vault, created on first use. */
export async function ensureVault(userId = "me"): Promise<string> {
  const existing = getVaultId(userId);
  if (existing) return existing;
  const vaultId = await vaultApi().create(`wallet-${userId}`);
  update((db) => {
    let u = db.users.find((x) => x.id === userId);
    if (!u) db.users.push((u = { id: userId, name: userId }));
    u.vaultId = vaultId;
  });
  return vaultId;
}

// --- Logins ----------------------------------------------------------------------------------------

export type LoginInput = { url: string; username: string; password: string; mfaSecret?: string };

export async function addLogin(input: LoginInput, userId = "me"): Promise<WalletLogin> {
  const url = /^https?:\/\//i.test(input.url.trim()) ? input.url.trim() : `https://${input.url.trim()}`;
  let host: string;
  try {
    host = rootDomain(new URL(url).hostname);
  } catch {
    throw new Error("That doesn't look like a website address.");
  }
  const username = input.username.trim();
  if (!username) throw new Error("Enter the email or username you sign in with.");
  if (!input.password) throw new Error("Enter the password.");
  const vaultId = await ensureVault(userId);
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username);
  await vaultApi().addLogin(vaultId, url, {
    ...(isEmail ? { email: username } : { username }),
    password: input.password,
    ...(input.mfaSecret?.trim() ? { mfa_secret: input.mfaSecret.trim().replace(/\s/g, "").toUpperCase() } : {}),
  });
  const login: WalletLogin = { url, host, username, addedAt: now() };
  update((db) => {
    db.wallet.logins = db.wallet.logins.filter((l) => l.host !== host);
    db.wallet.logins.push(login);
  });
  return login;
}

export async function removeLogin(host: string, userId = "me") {
  const l = read().wallet.logins.find((x) => x.host === host);
  if (!l) return false;
  const vaultId = getVaultId(userId);
  if (vaultId) await vaultApi().deleteLogin(vaultId, l.url).catch((e) => console.error("[wallet] delete login", e instanceof Error ? e.message : e));
  update((db) => void (db.wallet.logins = db.wallet.logins.filter((x) => x.host !== host)));
  return true;
}

export const loginFor = (host: string) => read().wallet.logins.find((l) => sameSite(host, l.host));

// --- Payment methods --------------------------------------------------------------------------------

export function luhnOk(num: string) {
  const d = num.replace(/\D/g, "");
  if (d.length < 12 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

export const cardBrand = (num: string) => {
  const d = num.replace(/\D/g, "");
  if (/^4/.test(d)) return "Visa";
  if (/^(5[1-5]|2[2-7])/.test(d)) return "Mastercard";
  if (/^3[47]/.test(d)) return "Amex";
  if (/^6(011|5)/.test(d)) return "Discover";
  return "Card";
};

/** "12/28", "12/2028", "1228" -> { mm: 12, yy: 28 }. */
export function parseExpiry(exp: string): { mm: number; yy: number } | undefined {
  const m = exp.trim().match(/^(\d{1,2})\s*\/?\s*(\d{2}|\d{4})$/);
  if (!m) return undefined;
  const mm = Number(m[1]);
  const yy = Number(m[2]) % 100;
  return mm >= 1 && mm <= 12 ? { mm, yy } : undefined;
}

/** Expired after the last day of its month. */
export function cardExpired(exp: string | undefined, at = new Date()) {
  const e = exp ? parseExpiry(exp) : undefined;
  if (!e) return true;
  const y = at.getFullYear() % 100;
  const m = at.getMonth() + 1;
  return e.yy < y || (e.yy === y && e.mm < m);
}

export type CardInput = { holder: string; number: string; exp: string; cvv: string; label?: string };

/** Store the card in the vault. Notte keeps one card per vault, so a new card replaces the old one. */
export async function setCard(input: CardInput, userId = "me"): Promise<PaymentMethod> {
  const number = input.number.replace(/[\s-]/g, "");
  const e = parseExpiry(input.exp);
  if (!input.holder.trim()) throw new Error("Enter the name on the card.");
  if (!luhnOk(number)) throw new Error("That card number isn't valid.");
  if (!e) throw new Error("Expiry should look like 12/28.");
  const exp = `${String(e.mm).padStart(2, "0")}/${String(e.yy).padStart(2, "0")}`;
  if (cardExpired(exp)) throw new Error("That card has expired.");
  if (!/^\d{3,4}$/.test(input.cvv.trim())) throw new Error("The security code is 3 or 4 digits.");
  const vaultId = await ensureVault(userId);
  await vaultApi().setCard(vaultId, { card_holder_name: input.holder.trim(), card_number: number, card_cvv: input.cvv.trim(), card_full_expiration: exp });
  const brand = cardBrand(number);
  const pm: PaymentMethod = { id: id("pm"), kind: "card", label: input.label?.trim() || `${brand} ••${number.slice(-4)}`, brand, last4: number.slice(-4), exp, addedAt: now() };
  update((db) => {
    db.wallet.paymentMethods = db.wallet.paymentMethods.filter((p) => p.kind !== "card");
    db.wallet.paymentMethods.push(pm);
  });
  return pm;
}

/** A bank account a site already holds (e.g. "Bay Bank checking"). No secret: the agent picks it on that site. */
export function addBankAccount(input: { label: string; site: string; last4?: string }): PaymentMethod {
  const site = input.site.trim();
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`).hostname.toLowerCase();
  } catch {
    throw new Error("Which site holds this account? Enter its address.");
  }
  if (!input.label.trim()) throw new Error("Give the account a name, e.g. “Checking”.");
  const last4 = input.last4?.replace(/\D/g, "").slice(-4) || undefined;
  const pm: PaymentMethod = { id: id("pm"), kind: "bank_account", label: input.label.trim().slice(0, 60), host, ...(last4 ? { last4 } : {}), addedAt: now() };
  update((db) => void db.wallet.paymentMethods.push(pm));
  return pm;
}

export async function removePaymentMethod(pmId: string, userId = "me") {
  const pm = read().wallet.paymentMethods.find((p) => p.id === pmId);
  if (!pm) return false;
  if (pm.kind === "card") {
    const vaultId = getVaultId(userId);
    if (vaultId) await vaultApi().deleteCard(vaultId).catch((e) => console.error("[wallet] delete card", e instanceof Error ? e.message : e));
  }
  update((db) => void (db.wallet.paymentMethods = db.wallet.paymentMethods.filter((p) => p.id !== pmId)));
  return true;
}

export const isValidMethod = (pm: PaymentMethod, at = new Date()) => (pm.kind === "card" ? !cardExpired(pm.exp, at) : Boolean(pm.host));

/**
 * The payment method a purchase on `host` would use, or why there is none.
 * A bill paid from a bank's own site needs an account at that bank; anything else can use the card.
 */
export function pickPaymentMethod(host: string, opts: { needsBankAccount?: boolean } = {}): { method: PaymentMethod } | { reason: string } {
  const all = read().wallet.paymentMethods;
  const bank = all.find((p) => p.kind === "bank_account" && p.host && sameSite(host, p.host));
  if (bank) return { method: bank };
  if (opts.needsBankAccount)
    return { reason: `This bill is paid from your account at ${host}, and your Wallet has no account there. Add it in your Wallet (Bank account, site ${host}).` };
  const card = all.find((p) => p.kind === "card");
  if (card && isValidMethod(card)) return { method: card };
  if (card) return { reason: `Your card ${card.label} expired (${card.exp}). Add a new card in your Wallet.` };
  return { reason: "Your Wallet has no payment method yet. Add a card in your Wallet." };
}

/** Wallet card for a run, read from the vault at fill time. Never stored or logged. */
export async function readCard(userId = "me") {
  const vaultId = getVaultId(userId);
  if (!vaultId) throw new Error("No vault yet: add a card in the Wallet.");
  return vaultApi().getCard(vaultId);
}

/** What the UI shows. No secrets in here. */
export function walletSummary() {
  const w = read().wallet;
  return {
    hasVault: Boolean(getVaultId()),
    logins: w.logins,
    paymentMethods: w.paymentMethods.map((p) => ({ ...p, valid: isValidMethod(p) })),
  };
}
