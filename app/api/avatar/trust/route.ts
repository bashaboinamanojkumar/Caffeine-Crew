// "Trust this sender": add an address or Photon sender id that wrote to the agent to your contacts.
import { trustSender } from "@/lib/owner";
import { isPlaceholderSender } from "@/lib/message-view";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const { channel, from } = (await req.json().catch(() => ({}))) as { channel?: unknown; from?: unknown };
  if ((channel !== "email" && channel !== "photon") || typeof from !== "string" || !from.trim())
    return Response.json({ error: "Expected channel (email or photon) and from." }, { status: 400 });
  // sender@example.com and friends belong to nobody: test tools (Primitive's test webhook) send from them.
  if (channel === "email" && isPlaceholderSender(from))
    return Response.json({ error: "That's a placeholder address anyone can send from, so it can't be trusted." }, { status: 400 });
  const o = trustSender(channel, from.trim());
  return Response.json({ name: o.name, contacts: o.contacts });
}
