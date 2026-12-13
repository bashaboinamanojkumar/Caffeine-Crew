// What the gear drawer shows about the server's own keys (messaging, approvals, model, browser, tracing):
// set / mock / missing and which pieces are in place, never a value. These keys belong to the deploy (.env locally,
// smol credentials on the server), so the drawer explains how to change them instead of editing them.
import { config } from "./config";
import { read } from "./store";
import { secretProxyStatus } from "./secret-proxy";

export type KeyStatus = "set" | "mock" | "missing" | "off";
export type KeyInfo = {
  id: string;
  /** Which settings tab lists it. */
  tab: "approvals" | "keys";
  name: string;
  /** What the app uses it for, in plain words. */
  use: string;
  status: KeyStatus;
  /** Each piece of configuration and whether it is there. Booleans only. */
  checks: { label: string; ok: boolean }[];
  /** How to fix a mock, missing or off status. */
  fix?: string;
  /** Non-secret details, such as the model name or the secret proxy's hosts. */
  detail?: string;
};

const has = (...names: string[]) => names.some((n) => Boolean(process.env[n]?.trim()));
const WHERE = "in .env (local) or the smol credentials (deploy), then restart";

export function keyStatus(): KeyInfo[] {
  const llm = has("OPENAI_API_KEY", "LLM_API_KEY", "ANTHROPIC_API_KEY");
  const proxy = secretProxyStatus();
  // Same conditions as the adapters (lib/adapters/photon.ts, primitive.ts) use to really send.
  const space = Boolean(read().photonSpace || config.photon.spaceId);
  const photonLive = !config.photon.mock && space;
  const primitiveLive = !config.primitive.mock && Boolean(config.primitive.from && config.primitive.notifyTo);
  return [
    {
      id: "photon",
      tab: "approvals",
      name: "Photon",
      use: "Texts you approval requests (Approve / Deny) and run updates, and takes your replies.",
      status: photonLive ? "set" : "mock",
      checks: [
        { label: "API key", ok: has("PHOTON_API_KEY") },
        { label: "Project", ok: has("PHOTON_PROJECT_ID") },
        { label: "Webhook secret", ok: has("PHOTON_WEBHOOK_SECRET") },
        { label: "Your conversation", ok: space },
      ],
      fix: photonLive
        ? undefined
        : config.photon.mock
          ? `Mock mode: texts are only logged, and you approve in the app. Set PHOTON_API_KEY and PHOTON_PROJECT_ID ${WHERE}.`
          : "Text the agent once from your phone so it knows where to reply (or set PHOTON_SPACE_ID). Until then texts are only logged.",
    },
    {
      id: "primitive",
      tab: "approvals",
      name: "Primitive",
      use: "Emails receipts and summaries, and reads bills and codes that arrive by email.",
      status: primitiveLive ? "set" : "mock",
      checks: [
        { label: "API key", ok: has("PRIMITIVE_API_KEY") },
        { label: "From address", ok: has("PRIMITIVE_FROM") },
        { label: "Your email", ok: has("NOTIFY_EMAIL") },
        { label: "Webhook secret", ok: has("PRIMITIVE_WEBHOOK_SECRET") },
      ],
      fix: primitiveLive ? undefined : `${config.primitive.mock ? "Mock mode" : "Not sending yet"}: emails are only logged. Set PRIMITIVE_API_KEY, PRIMITIVE_FROM and NOTIFY_EMAIL ${WHERE}.`,
    },
    {
      id: "llm",
      tab: "keys",
      name: "Model",
      use: "The agent's brain: reads the page and picks the next step.",
      status: llm ? "set" : "missing",
      detail: `${config.llm.provider} · ${config.llm.model}`,
      checks: [{ label: "API key", ok: llm }],
      fix: llm ? undefined : `Set OPENAI_API_KEY (or LLM_API_KEY) ${WHERE}.`,
    },
    {
      id: "notte",
      tab: "keys",
      name: "Notte",
      use: "The cloud browser the agent drives, and the vault your logins live in.",
      status: config.notte.apiKey ? "set" : "missing",
      checks: [{ label: "API key", ok: Boolean(config.notte.apiKey) }],
      fix: config.notte.apiKey ? undefined : `Set NOTTE_API_KEY ${WHERE}.`,
    },
    {
      id: "secret-proxy",
      tab: "keys",
      name: "Notte secret proxy",
      use: "Optional. Swaps stand-ins for real passwords as requests leave the browser, so not even Notte sees them.",
      status: proxy.on ? "set" : "off",
      detail: proxy.on ? `${proxy.hosts.join(", ")} via ${proxy.server}` : undefined,
      checks: [
        { label: "Hosts", ok: proxy.hosts.length > 0 },
        { label: "Proxy server", ok: proxy.on },
      ],
      fix: proxy.error ?? (proxy.bad.length ? `Ignored hosts: ${proxy.bad.join(", ")}.` : proxy.on ? undefined : "Needs an Evervault or VGS account, or your own proxy. Set NOTTE_SECRET_PROXY_HOSTS (and the server, unless it's saved in the Notte console), then save the proxy's stand-in as that site's password."),
    },
    {
      id: "traceroot",
      tab: "keys",
      name: "traceroot",
      use: "Traces of every run, with secrets masked.",
      status: config.traceroot.enabled ? "set" : "off",
      checks: [{ label: "API key", ok: has("TRACEROOT_API_KEY") }],
      fix: config.traceroot.enabled ? undefined : `Optional. Set TRACEROOT_API_KEY ${WHERE}.`,
    },
  ];
}
