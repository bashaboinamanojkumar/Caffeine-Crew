// Expose only the phone-call endpoints of a local dev server, for an ElevenLabs agent to reach:
//   npx tsx scripts/voice-tunnel.ts [local-port=3210] [listen-port=3299]
//   cloudflared tunnel --url http://localhost:3299        # prints https://<random>.trycloudflare.com
// Everything except /api/voice/ gets a 404, so the rest of the app (Wallet, chat) stays private even
// without APP_TOKEN. /api/voice/llm checks VOICE_LLM_SECRET; /api/voice/elevenlabs checks the signature.
import http from "node:http";

const target = Number(process.argv[2] ?? 3210);
const listen = Number(process.argv[3] ?? 3299);

http
  .createServer((req, res) => {
    if (!req.url?.startsWith("/api/voice/") || req.method !== "POST") {
      res.writeHead(404).end("not found");
      return;
    }
    const up = http.request({ host: "127.0.0.1", port: target, path: req.url, method: req.method, headers: { ...req.headers, host: `localhost:${target}` } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => res.writeHead(502).end("app not running"));
    req.pipe(up);
  })
  .listen(listen, "127.0.0.1", () => console.log(`voice-tunnel: :${listen} -> localhost:${target} (POST /api/voice/* only)`));
