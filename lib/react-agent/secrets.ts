// Passwords and one-time codes the human typed into the chat. They live in this process's memory only,
// for one run, and are never written to db.json, the step log, traces, Slack or the model's context.
//
// The model only ever sees a placeholder such as {{secret:ask_ab12.password}}. The fill tool swaps the
// placeholder for the real value at the last moment, and everything we log or show passes through redact().
//
// Kept on globalThis because Next.js can load this module more than once (one copy per route bundle);
// the chat answer route and the running loop must see the same store.
type Store = Map<string, Map<string, string>>;
const g = globalThis as typeof globalThis & { __reactAgentSecrets?: Store };
const store = (): Store => (g.__reactAgentSecrets ??= new Map());

export const MASK = "••••";
const PLACEHOLDER = /\{\{secret:([a-zA-Z0-9_.-]+)\}\}/g;

export const placeholder = (key: string) => `{{secret:${key}}}`;
export const hasPlaceholder = (s: string) => new RegExp(PLACEHOLDER.source).test(s);

export function putSecret(runId: string, key: string, value: string) {
  let m = store().get(runId);
  if (!m) store().set(runId, (m = new Map()));
  m.set(key, value);
}

/** Replace placeholders with the real values. Throws if one is unknown (e.g. after a restart). */
export function resolveSecrets(runId: string, text: string): string {
  const m = store().get(runId);
  return text.replace(PLACEHOLDER, (_, key: string) => {
    const v = m?.get(key);
    if (v === undefined) throw new Error(`The secret "${key}" is not available any more. Ask the human again.`);
    return v;
  });
}

/** Mask every secret value of this run inside a string or any JSON-like value. */
export function redact<T>(runId: string, value: T): T {
  const secrets = [...(store().get(runId)?.values() ?? [])].filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
  if (!secrets.length) return value;
  const mask = (s: string) => secrets.reduce((acc, sec) => acc.split(sec).join(MASK), s);
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return mask(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/**
 * Mask every live secret, from any run, in a set of span attributes. Passed to traceroot's
 * initialize({ redact }) as a second net: the loop already redacts what it records.
 */
export function redactAllSecrets<T extends Record<string, unknown>>(attributes: T): T {
  const secrets = [...store().values()].flatMap((m) => [...m.values()]).filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
  if (!secrets.length) return attributes;
  const mask = (v: unknown): unknown =>
    typeof v === "string" ? secrets.reduce((acc, sec) => acc.split(sec).join(MASK), v) : Array.isArray(v) ? v.map(mask) : v;
  return Object.fromEntries(Object.entries(attributes).map(([k, v]) => [k, mask(v)])) as T;
}

/** Forget every secret of a run. Called when the run ends, however it ends. */
export function clearSecrets(runId: string) {
  store().delete(runId);
}
