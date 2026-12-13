// Live view for CHAT_BROWSER=local runs: mirrors the local Chrome's latest screenshot. (Notte runs use
// Notte's own viewer instead.) Take over in the real Chrome window that opened on this machine.
import { screens } from "@/lib/react-agent/start";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const runId = url.searchParams.get("runId") ?? "";
  if (url.searchParams.has("img")) {
    const shot = screens().get(runId)?.lastScreenshot;
    return shot ? new Response(new Uint8Array(shot), { headers: { "Content-Type": "image/png", "Cache-Control": "no-store" } }) : new Response(null, { status: 204 });
  }
  const src = `/api/chat/screen?img=1&runId=${encodeURIComponent(runId)}`;
  return new Response(
    `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#fff}img{width:100%;height:100vh;object-fit:contain;display:block}</style>
<img id="s" alt="Local browser"><script>const i=document.getElementById("s");const tick=()=>{const n=new Image();n.onload=()=>{i.src=n.src};n.src=${JSON.stringify(src)}+"&t="+Date.now()};tick();setInterval(tick,800);</script>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}
