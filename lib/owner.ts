// The Avatar: the human the agent works for, and the contacts it obeys.
// A message over email or iMessage/SMS only counts if it comes from one of these. Anyone else who writes
// to the agent's address is recorded and ignored: they can't start a run, approve a payment or stop one.
import { config } from "./config";
import { read, update, type User } from "./store";

export type Contacts = NonNullable<User["contacts"]>;
export type Channel = "web" | "photon" | "email" | "voice";

/** "Name <a@b.com>" -> "a@b.com". */
export const emailAddress = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
/** Phone numbers compare on their last 10 digits, so "+1 (415) 555-0100" matches "4155550100". */
export const phoneKey = (s: string) => s.replace(/\D/g, "").slice(-10);

const seed = (): Contacts => ({
  emails: config.primitive.notifyTo ? [config.primitive.notifyTo.toLowerCase()] : [],
  phones: process.env.OWNER_PHONE ? [process.env.OWNER_PHONE] : [],
  senders: [],
});

export function getOwner(userId = "me"): User & { contacts: Contacts } {
  const u = read().users.find((x) => x.id === userId);
  return { id: userId, name: u?.name ?? "me", ...u, contacts: u?.contacts ?? seed() };
}

export function saveOwner(patch: { name?: string; emails?: string[]; phones?: string[]; senders?: string[] }, userId = "me") {
  const clean = (xs: string[] | undefined, f: (s: string) => string) =>
    xs ? [...new Set(xs.map((x) => f(x.trim())).filter(Boolean))].slice(0, 10) : undefined;
  return update((db) => {
    let u = db.users.find((x) => x.id === userId);
    if (!u) db.users.push((u = { id: userId, name: userId }));
    const c = u.contacts ?? seed();
    u.contacts = {
      emails: clean(patch.emails, (s) => s.toLowerCase()) ?? c.emails,
      phones: clean(patch.phones, (s) => s) ?? c.phones,
      senders: clean(patch.senders, (s) => s) ?? c.senders,
    };
    if (patch.name?.trim()) u.name = patch.name.trim().slice(0, 60);
    return { ...u, contacts: u.contacts };
  });
}

/** Add one sender (an email address or a Photon sender id) to the trusted contacts. */
export function trustSender(channel: Channel, from: string, userId = "me") {
  const o = getOwner(userId);
  if (channel === "email") return saveOwner({ emails: [...o.contacts.emails, emailAddress(from)] }, userId);
  if (channel === "voice") return saveOwner({ phones: [...o.contacts.phones, from] }, userId);
  return saveOwner({ senders: [...o.contacts.senders, from] }, userId);
}

/** Does this message come from the human? The web app is gated by APP_TOKEN, so it always does. */
export function isTrusted(channel: Channel, from: string | undefined, userId = "me"): boolean {
  if (channel === "web") return true;
  if (!from) return false;
  const c = getOwner(userId).contacts;
  if (channel === "email") return c.emails.includes(emailAddress(from));
  // A phone call only counts from one of the human's own numbers (caller ID).
  if (channel !== "voice" && c.senders.includes(from)) return true;
  const k = phoneKey(from);
  return k.length >= 7 && c.phones.some((p) => phoneKey(p) === k);
}
