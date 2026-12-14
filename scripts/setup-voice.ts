// Set up phone calls end to end, from the APIs (no dashboards):
//   1. an ElevenLabs agent whose "custom LLM" is this app (app/api/voice/llm), so every turn runs our agent;
//   2. the Photon line that takes calls, imported into ElevenLabs as a SIP-trunk number for that agent;
//   3. the Photon voice profile, sending inbound calls to ElevenLabs over SIP/TLS with digest credentials.
// Re-run it whenever the public URL changes (a new tunnel): it updates the same agent and number.
//
//   npx tsx --env-file-if-exists=.env scripts/setup-voice.ts https://<public-url> [+14155550100]
//
// Needs ELEVENLABS_API_KEY, PHOTON_API_KEY, PHOTON_PROJECT_ID. Generated values (VOICE_LLM_SECRET,
// ELEVENLABS_AGENT_ID, PHOTON_VOICE_NUMBER) are appended to .env; secrets are never printed.
import { appendFileSync, readFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { VOICE_FIRST_MESSAGE, VOICE_KEYWORDS, VOICE_PROMPT } from "../lib/voice";

const EL = "https://api.elevenlabs.io";
const PH = `https://api.photon.codes/v1/projects/${process.env.PHOTON_PROJECT_ID}/platforms`;
const ENV_FILE = ".env";

function saveEnv(key: string, value: string) {
  process.env[key] = value;
  const cur = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  if (new RegExp(`^${key}=.+$`, "m").test(cur)) {
    console.log(`  ${key} is already in .env: update it there by hand if it changed.`);
    return;
  }
  appendFileSync(ENV_FILE, `${cur.endsWith("\n") || !cur ? "" : "\n"}${key}=${value}\n`);
  console.log(`  saved ${key} to .env`);
}

async function api(base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${JSON.stringify(json).slice(0, 600)}`);
  return json as Record<string, any>;
}
const el = (method: string, path: string, body?: unknown) => api(EL, method, path, body, { "xi-api-key": process.env.ELEVENLABS_API_KEY! });
const ph = (method: string, path: string, body?: unknown) =>
  api(PH, method, path, body, { Authorization: `Bearer ${process.env.PHOTON_API_KEY}`, "Photon-Version": "2026-07-01" });

process.env.ELEVENLABS_API_KEY ||= process.env.ELEVEN_LABS_API_KEY;

async function main() {
  const base = process.argv[2]?.replace(/\/$/, "");
  if (!base || !/^https:\/\//.test(base)) throw new Error("Pass the app's public https URL (a deploy or a tunnel) as the first argument.");
  for (const k of ["ELEVENLABS_API_KEY", "PHOTON_API_KEY", "PHOTON_PROJECT_ID"]) if (!process.env[k]) throw new Error(`${k} is missing from .env`);
  if (!process.env.VOICE_LLM_SECRET) saveEnv("VOICE_LLM_SECRET", randomBytes(24).toString("base64url"));

  // 1. The ElevenLabs agent. It never thinks for itself: every turn is a request to our endpoint.
  console.log("1. ElevenLabs agent");
  const agentBody = {
    name: "Personal agent (phone)",
    conversation_config: {
      // Ask us only once the caller has finished speaking: a speculative request carries half a sentence,
      // and our answer can start a purchase, so it must not act on one.
      turn: { speculative_turn: false },
      asr: { keywords: VOICE_KEYWORDS },
      agent: {
        first_message: VOICE_FIRST_MESSAGE,
        language: "en",
        prompt: {
          prompt: VOICE_PROMPT,
          llm: "custom-llm",
          custom_llm: { url: `${base}/api/voice/llm`, model_id: "personal-agent", request_headers: { "x-voice-secret": process.env.VOICE_LLM_SECRET } },
        },
      },
    },
  };
  let agentId = process.env.ELEVENLABS_AGENT_ID;
  if (agentId) {
    await el("PATCH", `/v1/convai/agents/${agentId}`, agentBody);
    console.log(`  updated agent ${agentId} -> ${base}/api/voice/llm`);
  } else {
    agentId = (await el("POST", "/v1/convai/agents/create", agentBody)).agent_id as string;
    console.log(`  created agent ${agentId} -> ${base}/api/voice/llm`);
    saveEnv("ELEVENLABS_AGENT_ID", agentId);
  }

  // 2. The Photon line that takes calls.
  console.log("2. Photon line");
  let number = process.argv[3] || process.env.PHOTON_VOICE_NUMBER;
  if (!number) {
    const lines = (await ph("GET", "/resources?ability=pstn_voice&state=active")).resources as Array<{ detail?: { phoneNumber?: string } }>;
    number = lines.find((l) => l.detail?.phoneNumber)?.detail?.phoneNumber;
  }
  if (!number) {
    console.log("  No Photon line can take calls yet. Buy a US number in Photon (the org needs a card), then run this again.");
    console.log("  Meanwhile you can talk to the agent in the ElevenLabs dashboard (set VOICE_ALLOW_BROWSER_TESTS=1 for that).");
    return;
  }
  console.log(`  line ${number}`);
  if (!process.env.PHOTON_VOICE_NUMBER) saveEnv("PHOTON_VOICE_NUMBER", number);

  // 3. Import it into ElevenLabs as a SIP-trunk number, answered by the agent. Photon authenticates with
  //    fresh digest credentials, so nobody else can push calls to it.
  console.log("3. ElevenLabs phone number (SIP trunk)");
  const creds = { username: `photon${randomBytes(4).toString("hex")}`, password: randomBytes(18).toString("base64url") };
  const inbound = { media_encryption: "allowed", credentials: creds };
  const existing = ((await el("GET", "/v1/convai/phone-numbers")) as unknown as Array<{ phone_number: string; phone_number_id: string }>).find(
    (p) => p.phone_number === number,
  );
  if (existing) {
    await el("PATCH", `/v1/convai/phone-numbers/${existing.phone_number_id}`, { agent_id: agentId, inbound_trunk_config: inbound });
    console.log(`  updated ${existing.phone_number_id}`);
  } else {
    const r = await el("POST", "/v1/convai/phone-numbers", { provider: "sip_trunk", label: "Photon line", phone_number: number, agent_id: agentId, inbound_trunk_config: inbound });
    console.log(`  imported ${r.phone_number_id}`);
  }

  // 4. Photon sends the line's inbound calls to ElevenLabs (the project's default voice profile).
  console.log("4. Photon voice profile");
  const profiles = (await ph("GET", "/voice/profiles?default=true")).profiles as Array<{ id: string; version: number }>;
  const profile = profiles[0];
  if (!profile) throw new Error("The Photon project has no default voice profile. Open Platforms -> Voice once in the dashboard.");
  await ph("PUT", `/voice/profiles/${profile.id}/inbound`, {
    destinationUri: `sip:${number}@sip.rtc.elevenlabs.io:5061;transport=tls`,
    credentials: creds,
    expectedVersion: profile.version,
  });
  console.log(`  ${profile.id}: inbound -> sip:${number}@sip.rtc.elevenlabs.io:5061;transport=tls`);
  console.log(`\nDone. Add your own number in the Avatar (or OWNER_PHONE), then call ${number}.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
