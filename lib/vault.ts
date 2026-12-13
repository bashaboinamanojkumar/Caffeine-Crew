// The user's logins, kept in a Notte vault (encrypted at Notte; docs.notte.cc/docs/logins/vaults).
//
// - db.json keeps only the vault id and non-secret labels (purpose, label, which fields are set).
//   Passwords and 2FA seeds go straight to Notte and are never written here, logged, traced or sent back to the UI.
// - At run time the agent never sees a value either. preloadVaultSecrets() puts this site's login into the run's
//   in-memory secret store (lib/react-agent/secrets.ts) and the model only gets placeholders:
//   {{secret:vault.username}}, {{secret:vault.email}}, {{secret:vault.password}}, {{secret:vault.mfa}} (a fresh code).
//   The fill tool swaps them in at the last moment, and redact() masks them everywhere else.
import crypto from "node:crypto";
import { notte } from "./notte";
import { read, update, now } from "./store";
import { putSecret, putDynamicSecret, placeholder } from "./react-agent/secrets";

export const PURPOSES = ["bank", "bills", "email", "subscriptions", "shopping", "other"] as const;
export type Purpose = (typeof PURPOSES)[number];
export type LoginMeta = { purpose: Purpose; label?: string; hasMfa?: boolean; updatedAt: string };
/** What the settings UI sees. No secret is ever in here. */
export type LoginSummary = { url: string; domain: string; username?: string; email?: string; passwordSet: true; mfaSet: boolean; purpose: Purpose; label?: string; updatedAt?: string };
export type LoginInput = { url: string; purpose?: Purpose; label?: string; username?: string; email?: string; password?: string; mfaSecret?: string };

/** Root domain, like Notte keys credentials (https://github.com/login -> github.com). */
export function domainOf(url: string): string {
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  const parts = host.split(".");
  return parts.length > 2 && !/^\d+$/.test(parts.at(-1)!) ? parts.slice(-2).join(".") : host;
}

function normalizeUrl(url: string): string {
  const u = new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`);
  if (!/^https?:$/.test(u.protocol)) throw new Error("Use an http(s) address.");
  return u.toString();
}

async function vault(userId: string) {
  const user = read().users.find((u) => u.id === userId);
  if (user?.vaultId) return notte().Vault({ vault_id: user.vaultId });
  const v = notte().Vault({ name: `caffeine-crew-${userId}` });
  await v.listCredentials(); // creates the remote vault, so vaultId is known
  update((db) => {
    let u = db.users.find((x) => x.id === userId);
    if (!u) db.users.push((u = { id: userId, name: userId }));
    u.vaultId = v.vaultId;
  });
  return v;
}

const metaOf = (userId: string) => read().vaultLogins?.[userId] ?? {};

export async function listLogins(userId = "me"): Promise<LoginSummary[]> {
  const creds = await (await vault(userId)).listCredentials();
  const meta = metaOf(userId);
  return creds.map((c) => {
    const domain = domainOf(c.url.includes("://") ? c.url : `https://${c.url}`);
    const m = meta[domain];
    return {
      url: c.url,
      domain,
      ...(c.username ? { username: c.username } : {}),
      ...(c.email ? { email: c.email } : {}),
      passwordSet: true as const,
      mfaSet: Boolean(m?.hasMfa),
      purpose: m?.purpose ?? "other",
      ...(m?.label ? { label: m.label } : {}),
      ...(m?.updatedAt ? { updatedAt: m.updatedAt } : {}),
    };
  });
}

/**
 * Add or replace a login. Write-only: a blank password keeps the stored one (fetched from the vault only to
 * re-save it, never returned). A blank 2FA secret keeps the stored one; "-" removes it.
 */
export async function saveLogin(input: LoginInput, userId = "me"): Promise<LoginSummary> {
  const url = normalizeUrl(input.url);
  const domain = domainOf(url);
  const purpose = PURPOSES.includes(input.purpose as Purpose) ? (input.purpose as Purpose) : "other";
  const v = await vault(userId);
  const exists = await v.hasCredential(url);
  const old = exists && (!input.password || !input.mfaSecret || (!input.username && !input.email)) ? await v.getCredentials(url) : undefined;
  const password = input.password || old?.password;
  if (!password) throw new Error("A password is required for a new login.");
  const username = input.username?.trim() || (input.email?.trim() ? undefined : old?.username);
  const email = username ? undefined : input.email?.trim() || old?.email;
  if (!username && !email) throw new Error("Add a username or an email.");
  const mfa = input.mfaSecret === "-" ? undefined : input.mfaSecret?.replace(/\s+/g, "").toUpperCase() || old?.mfa_secret;
  if (mfa && !/^[A-Z2-7]+=*$/.test(mfa)) throw new Error("The 2FA secret must be the base32 setup key, not a one-time code.");
  await v.addCredentials(url, { ...(username ? { username } : { email }), password, ...(mfa ? { mfa_secret: mfa } : {}) });
  const meta: LoginMeta = { purpose, ...(input.label?.trim() ? { label: input.label.trim() } : {}), hasMfa: Boolean(mfa), updatedAt: now() };
  update((db) => {
    db.vaultLogins ??= {};
    (db.vaultLogins[userId] ??= {})[domain] = meta;
  });
  return { url, domain, ...(username ? { username } : { email }), passwordSet: true, mfaSet: Boolean(mfa), purpose, label: meta.label, updatedAt: meta.updatedAt };
}

export async function deleteLogin(url: string, userId = "me"): Promise<void> {
  const full = normalizeUrl(url);
  await (await vault(userId)).deleteCredentials(full);
  update((db) => {
    if (db.vaultLogins?.[userId]) delete db.vaultLogins[userId][domainOf(full)];
  });
}

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits) from a base32 seed. */
export function totp(base32Secret: string, at = Date.now(), digits = 6): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of base32Secret.replace(/=+$/, "").toUpperCase()) {
    const i = alphabet.indexOf(ch);
    if (i < 0) throw new Error("Bad base32 secret.");
    bits += i.toString(2).padStart(5, "0");
  }
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = crypto.createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, "0");
}

/**
 * Load the saved login for a site into this run's in-memory secret store. Returns the placeholders the model may
 * use, or undefined if the vault has nothing for the site (or no vault is set up). Never returns a value.
 */
export async function preloadVaultSecrets(runId: string, siteUrl: string, userId = "me"): Promise<Record<string, string> | undefined> {
  if (!read().users.find((u) => u.id === userId)?.vaultId) return undefined;
  const v = await vault(userId);
  if (!(await v.hasCredential(siteUrl))) return undefined;
  const c = await v.getCredentials(siteUrl);
  const out: Record<string, string> = {};
  for (const [field, value] of [["username", c.username], ["email", c.email], ["password", c.password]] as const) {
    if (!value) continue;
    putSecret(runId, `vault.${field}`, value);
    out[field] = placeholder(`vault.${field}`);
  }
  if (c.mfa_secret) {
    const seed = c.mfa_secret;
    putDynamicSecret(runId, "vault.mfa", () => totp(seed)); // a fresh code each time it is typed
    out.mfa = placeholder("vault.mfa");
  }
  return out;
}

/** One line for the model's task when a saved login exists. */
export function vaultLoginHint(p: Record<string, string>): string {
  const user = p.username ?? p.email;
  return [
    "A saved login for this site is in the user's vault. Whenever the page shows a login form (also later, if the session expired), sign in with it instead of asking, then carry on:",
    user ? `fill the username/email field with ${user}` : "",
    p.password ? `fill the password field with ${p.password}` : "",
    p.mfa ? `if it asks for a 2FA code, fill ${p.mfa}` : "",
    "Type the placeholders exactly as written; they are replaced inside the browser and you will never see the values.",
  ].filter(Boolean).join("\n- ");
}
