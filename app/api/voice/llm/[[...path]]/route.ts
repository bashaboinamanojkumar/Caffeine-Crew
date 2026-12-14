// ElevenLabs "custom LLM" for phone calls (lib/voice.ts). ElevenLabs posts an OpenAI chat-completions request
// for every caller turn (to this URL plus /chat/completions or /v1/chat/completions; any suffix lands here)
// and reads the reply as server-sent events. We answer with what the agent says, not with a model's guess.
import { parseVoiceRequest, voiceAuthorized, voiceTurn } from "@/lib/voice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** If the agent takes longer than this, say a filler first so the caller doesn't hear dead air. */
const FILLER_AFTER_MS = 1200;

const chunk = (id: string, content: string | undefined, finish: "stop" | null = null) =>
  `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "personal-agent",
    choices: [{ index: 0, delta: content === undefined ? {} : { role: "assistant", content }, finish_reason: finish }],
  })}\n\n`;

export async function POST(req: Request) {
  if (!voiceAuthorized(req.headers)) return new Response("unauthorized", { status: 401 });
  const body = (await req.json().catch(() => undefined)) as { stream?: boolean } | undefined;
  const turn = parseVoiceRequest(body);
  const reply = turn ? voiceTurn(turn).catch((e) => (console.error("[voice]", e instanceof Error ? e.message : e), "Sorry, something went wrong on my side.")) : Promise.resolve("Hi, what can I do for you?");
  const id = `chatcmpl-${Date.now().toString(36)}`;

  if (body?.stream === false) {
    const text = await reply;
    return Response.json({
      id,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "personal-agent",
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    });
  }

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (s: string) => controller.enqueue(enc.encode(s));
      let done = false;
      // ElevenLabs' tip: a filler that ends in "... " (with the space) avoids clipped audio.
      const filler = setTimeout(() => !done && send(chunk(id, "One moment... ")), FILLER_AFTER_MS);
      const text = await reply;
      done = true;
      clearTimeout(filler);
      send(chunk(id, text || "...")); // never empty: ElevenLabs hangs up on an empty answer
      send(chunk(id, undefined, "stop"));
      send("data: [DONE]\n\n");
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}
