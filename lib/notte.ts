// Everything Notte: one profile per user, a login session the human drives, agent sessions that reuse it.
// Docs: https://docs.notte.cc/features/sessions/browser-profiles · https://docs.notte.cc/features/sessions/embed-iframe
import { NotteClient } from "notte-sdk";
import { config } from "./config";
import { getOrCreateUser, update } from "./store";
import { secretProxy } from "./secret-proxy";

let client: NotteClient | undefined;
export function notte(): NotteClient {
  if (!config.notte.apiKey) throw new Error("Set NOTTE_API_KEY (https://console.notte.cc/apikeys).");
  return (client ??= new NotteClient({ apiKey: config.notte.apiKey }));
}

/** Viewer URL for an <iframe>: no Notte chrome, and the human can take over (works on mobile). */
export function embedUrl(viewerUrl: string): string {
  return `${viewerUrl}${viewerUrl.includes("?") ? "&" : "?"}mode=embed-minimal&interactive=1`;
}

/** CSS aspect-ratio for the iframe. Must match the session viewport or the stream letterboxes. */
export const viewerAspectRatio = () => `${config.notte.viewport.width} / ${config.notte.viewport.height}`;

/**
 * One Notte profile per user. Profile names are not unique, so we store and reuse the id.
 * The saved session-config (viewport + optional sticky proxy location) applies to every session on the profile.
 */
export async function ensureProfile(userId = "me"): Promise<string> {
  const user = getOrCreateUser(userId);
  if (user.profileId) {
    try {
      await notte().profiles.get(user.profileId);
      return user.profileId;
    } catch {
      // Deleted on the Notte side: fall through and create a new one.
    }
  }
  const profile = await notte().profiles.create({ name: `hackathon-${userId}` });
  const proxies = config.notte.proxyCountry
    ? [{ type: "notte" as const, country: config.notte.proxyCountry as never, ...(config.notte.proxyCity ? { city: config.notte.proxyCity } : {}) }]
    : undefined;
  await notte().profiles.sessionConfigSet(profile.profile_id, {
    viewport_width: config.notte.viewport.width,
    viewport_height: config.notte.viewport.height,
    ...(proxies ? { proxies } : {}),
  });
  update((db) => {
    const u = db.users.find((x) => x.id === userId)!;
    u.profileId = profile.profile_id;
  });
  return profile.profile_id;
}

const base = () => ({
  viewport_width: config.notte.viewport.width,
  viewport_height: config.notte.viewport.height,
  // Never solve or bypass CAPTCHAs for the user, not even through Notte's solver. The agent detects them
  // and hands the live view to the human (lib/react-agent/detect.ts).
  solve_captchas: false,
});

/**
 * Login bootstrap: the human signs in through the embedded viewer.
 * persist=true saves cookies + localStorage to the profile when the session stops.
 * Longer idle timeout so people have time to find their password.
 */
export async function startLoginSession(profileId: string, url: string) {
  const s = await notte().sessions.start({
    ...base(),
    profile: { id: profileId, persist: true },
    idle_timeout_minutes: 15,
    max_duration_minutes: 30,
    tags: { purpose: "login" },
  });
  if (url) await notte().sessions.execute(s.session_id, { type: "goto", url });
  return { sessionId: s.session_id, viewerUrl: embedUrl(s.viewer_url ?? "") };
}

/**
 * The secret proxy (lib/secret-proxy.ts), when configured, as a session's proxies: Notte's own exit for every other
 * host, and the secret proxy for the listed ones. Undefined = the profile's saved proxy settings apply as before.
 */
export function agentProxies() {
  const secret = secretProxy();
  if (!secret) return undefined;
  const exit = {
    type: "notte" as const,
    ...(config.notte.proxyCountry ? { country: config.notte.proxyCountry as never } : {}),
    ...(config.notte.proxyCity ? { city: config.notte.proxyCity } : {}),
  };
  return [exit, secret];
}

/**
 * Agent run: same profile, read-only (persist=false), short timeouts. With `vaultId` the session can fill
 * the user's Wallet logins: a fill with Notte's stand-in value is swapped for the real one in the page.
 */
export async function startAgentSession(profileId: string, opts: { vaultId?: string } = {}) {
  const proxies = agentProxies();
  const s = await notte().sessions.start({
    ...base(),
    ...(proxies ? { proxies } : {}),
    profile: { id: profileId, persist: false },
    ...(opts.vaultId ? { vault_id: opts.vaultId } : {}),
    idle_timeout_minutes: 5,
    max_duration_minutes: 20,
    tags: { purpose: "agent" },
  });
  return { sessionId: s.session_id, viewerUrl: embedUrl(s.viewer_url ?? "") };
}

export async function stopSession(sessionId: string) {
  try {
    return await notte().sessions.stop(sessionId);
  } catch (e) {
    // Already closed (timeout, or stopped elsewhere) is fine.
    return { status: "closed", error: String(e) };
  }
}
