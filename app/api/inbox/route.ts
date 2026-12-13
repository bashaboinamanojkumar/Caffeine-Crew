// Everything the home screen needs at a glance: conversations on every channel, the agent's channels,
// the Avatar, the Wallet (no secrets) and today's spending.
import { inbox } from "@/lib/inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(inbox());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
