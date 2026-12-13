// Add or remove a Wallet login for any website. The password (and TOTP seed) go straight to the user's
// Notte vault and are never stored here or logged: never log this request's body.
import { addLogin, removeLogin } from "@/lib/wallet";

export const runtime = "nodejs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const login = await addLogin({ url: str(b.url), username: str(b.username), password: str(b.password), mfaSecret: str(b.mfaSecret) || undefined });
    return Response.json(login);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't save the login." }, { status: 400 });
  }
}

export async function DELETE(req: Request) {
  const host = new URL(req.url).searchParams.get("host") ?? "";
  return (await removeLogin(host)) ? Response.json({ ok: true }) : Response.json({ error: "not found" }, { status: 404 });
}
