// Photon inbound: an iMessage/SMS to the agent. Same pipeline as the web chat (lib/inbound.ts): only the
// Avatar's contacts are obeyed, and the answer goes back to this same conversation.
import { config } from "@/lib/config";
import { verifyStandardWebhook } from "@/lib/adapters/webhooks";
import { parsePhotonInbound, type PhotonEvent } from "@/lib/adapters/photon";
import { handleInbound } from "@/lib/inbound";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const raw = await req.text();
  if (!config.photon.mock && !verifyStandardWebhook(config.photon.webhookSecret, req.headers, raw))
    return new Response("bad signature", { status: 401 });
  let evt: PhotonEvent;
  try {
    evt = JSON.parse(raw) as PhotonEvent;
  } catch {
    return new Response("bad json", { status: 400 });
  }
  const m = parsePhotonInbound(evt);
  if (m) await handleInbound({ channel: "photon", text: m.text, from: m.from, spaceId: m.spaceId, agentLine: m.receivedBy, eventId: m.eventId ?? req.headers.get("webhook-id") ?? undefined });
  return Response.json({ ok: true });
}
