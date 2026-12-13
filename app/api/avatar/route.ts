// The Avatar: your name and the contacts the agent obeys over email and iMessage/SMS.
import { getOwner, saveOwner } from "@/lib/owner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? v.split(/[,\n]/) : undefined);

export async function GET() {
  const o = getOwner();
  return Response.json({ name: o.name, contacts: o.contacts });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const o = saveOwner({ name: typeof b.name === "string" ? b.name : undefined, emails: list(b.emails), phones: list(b.phones), senders: list(b.senders) });
  return Response.json({ name: o.name, contacts: o.contacts });
}
