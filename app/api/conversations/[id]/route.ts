// One conversation: its chat events, its latest run (live view), approvals and purchases.
import { thread } from "@/lib/inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = thread(id);
  return t ? Response.json(t) : Response.json({ error: "not found" }, { status: 404 });
}
