// One message on the agent's email or SMS channel, and what the agent did about it: the home page's message drawer.
import { messageDetail } from "@/lib/inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const m = messageDetail(id);
  return m ? Response.json(m) : Response.json({ error: "This message is gone. The inbox keeps the last 500." }, { status: 404 });
}
