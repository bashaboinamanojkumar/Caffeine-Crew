// ElevenLabs post-call webhook (optional): marks the call over, so what the caller didn't hear goes by text.
// Without it, a call counts as over after 90 quiet seconds (lib/conversations.ts callLive).
import { endCall, verifyElevenLabsSignature, voiceConfig } from "@/lib/voice";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const raw = await req.text();
  const secret = voiceConfig().webhookSecret;
  if (!secret) return new Response("set ELEVENLABS_WEBHOOK_SECRET", { status: 503 });
  if (!verifyElevenLabsSignature(secret, req.headers.get("elevenlabs-signature"), raw)) return new Response("bad signature", { status: 401 });
  let evt: { type?: string; data?: { conversation_id?: string } };
  try {
    evt = JSON.parse(raw);
  } catch {
    return new Response("bad json", { status: 400 });
  }
  if ((evt.type === "post_call_transcription" || evt.type === "call_initiation_failure") && evt.data?.conversation_id) await endCall(evt.data.conversation_id);
  return Response.json({ ok: true });
}
