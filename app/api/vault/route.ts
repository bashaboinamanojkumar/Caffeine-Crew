// Settings: the user's logins in their Notte vault, plus which messaging/model keys are configured.
// Behind APP_TOKEN like every other route (proxy.ts). Write-only for secrets: nothing here ever returns a
// password, a 2FA seed or an API key, only whether one is set.
import { config } from "@/lib/config";
import { listLogins, saveLogin, deleteLogin, PURPOSES, type LoginInput } from "@/lib/vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Env-configured keys, as set / mock / missing. Values never leave the server. */
function channels() {
  const llmKey = Boolean(process.env.OPENAI_API_KEY || process.env.LLM_API_KEY || process.env.ANTHROPIC_API_KEY);
  return [
    { id: "notte", name: "Notte browser + vault", purpose: "browser", status: config.notte.apiKey ? "set" : "missing", note: "NOTTE_API_KEY" },
    { id: "llm", name: `Model (${config.llm.provider}, ${config.llm.model})`, purpose: "model", status: llmKey ? "set" : "missing", note: "OPENAI_API_KEY / LLM_API_KEY" },
    { id: "photon", name: "Photon: texts and approvals", purpose: "approvals", status: config.photon.mock ? "mock" : "set", note: "PHOTON_API_KEY" },
    { id: "primitive", name: "Primitive: email and receipts", purpose: "approvals", status: config.primitive.mock ? "mock" : "set", note: "PRIMITIVE_API_KEY" },
    { id: "traceroot", name: "traceroot: traces", purpose: "tracing", status: config.traceroot.enabled ? "set" : "missing", note: "TRACEROOT_API_KEY" },
  ];
}

/** Our own validation messages are safe to show; anything else (e.g. an API error that might echo a request) is not. */
function fail(e: unknown, status = 400) {
  const msg = e instanceof Error ? e.message : "";
  const safe = /^(A password is required|Add a username|The 2FA secret|Use an http|Invalid URL|Set NOTTE_API_KEY)/.test(msg);
  console.warn("[vault]", e instanceof Error ? e.name : "error");
  return Response.json({ error: safe ? msg : "The Notte vault refused the request. Check the address and try again." }, { status: safe ? status : 502 });
}

export async function GET() {
  if (!config.notte.apiKey) return Response.json({ configured: false, purposes: PURPOSES, logins: [], channels: channels() });
  try {
    return Response.json({ configured: true, purposes: PURPOSES, logins: await listLogins(), channels: channels() });
  } catch (e) {
    return fail(e, 502);
  }
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Partial<LoginInput>;
  if (typeof body.url !== "string" || !body.url.trim()) return Response.json({ error: "Add the website address." }, { status: 400 });
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  try {
    const login = await saveLogin({
      url: body.url,
      purpose: body.purpose,
      label: str(body.label),
      username: str(body.username),
      email: str(body.email),
      password: str(body.password),
      mfaSecret: str(body.mfaSecret),
    });
    return Response.json({ login });
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(req: Request) {
  const url = new URL(req.url).searchParams.get("url");
  if (!url) return Response.json({ error: "Which login? Pass ?url=" }, { status: 400 });
  try {
    await deleteLogin(url);
    return Response.json({ ok: true });
  } catch (e) {
    return fail(e);
  }
}
