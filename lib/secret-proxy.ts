// Notte secret proxy (docs.notte.cc/docs/secret-proxies), as a config stub. Off unless NOTTE_SECRET_PROXY_HOSTS is set.
//
// When it's on, agent sessions send requests for those hosts through the secret proxy. For a login on such a host, the
// vault holds the proxy's stand-in (a VGS alias, an Evervault token, or a browser-secret-proxy stand-in), not the real
// password. The agent types it through the same {{secret:vault.password}} placeholder as any other login, and the proxy
// puts the real value into the request as it leaves the browser. Neither this server, Notte, the browser nor the model
// ever holds the real value. Running the proxy itself (Evervault, VGS, or a self-hosted proxy on a public HTTPS address)
// is outside this app.
//
//   NOTTE_SECRET_PROXY_HOSTS     bank.example.com,*.bank.example.com or @payments   (required to turn it on)
//   NOTTE_SECRET_PROXY_SERVER    https://proxy.example.com:443   (empty = the proxy saved in the Notte console)
//   NOTTE_SECRET_PROXY_USERNAME / NOTTE_SECRET_PROXY_PASSWORD   basic auth for the proxy
//   NOTTE_SECRET_PROXY_CA        PEM of the proxy's CA certificate (never its key)

type Env = Record<string, string | undefined>;

/** Mirrors notte-sdk's SecretProxy session entry. */
export type SecretProxyEntry = { type: "secret"; hosts: string[]; server?: string; username?: string; password?: string; ca_certificate?: string };

// Exact host, a leading "*." wildcard over at least two labels (no "*.com"), a preset such as @payments, or "*" alone.
const HOST = /^(\*\.)?([a-z0-9-]+\.)+[a-z0-9-]+$/i;
const PRESET = /^@[a-z][a-z0-9_-]*$/i;

export function parseHosts(raw = ""): { hosts: string[]; bad: string[] } {
  const items = raw.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (items.includes("*")) return { hosts: ["*"], bad: [] }; // routes every host; replaces any other entry
  const hosts = items.filter((h) => HOST.test(h) || PRESET.test(h));
  return { hosts: [...new Set(hosts)], bad: items.filter((h) => !hosts.includes(h)) };
}

/** The session's secret proxy entry, or undefined when it isn't configured. */
export function secretProxy(env: Env = process.env): SecretProxyEntry | undefined {
  const { hosts } = parseHosts(env.NOTTE_SECRET_PROXY_HOSTS);
  if (!hosts.length) return undefined;
  const server = env.NOTTE_SECRET_PROXY_SERVER?.trim();
  if (server && !/^https?:\/\/[^/@\s]+$/i.test(server.replace(/\/$/, ""))) throw new Error("NOTTE_SECRET_PROXY_SERVER must be http(s)://host:port, with credentials in the USERNAME/PASSWORD variables.");
  const ca = env.NOTTE_SECRET_PROXY_CA?.replace(/\\n/g, "\n").trim();
  if (ca && /PRIVATE KEY/.test(ca)) throw new Error("NOTTE_SECRET_PROXY_CA holds a private key. Pass only the CA certificate, and rotate that key.");
  return {
    type: "secret",
    hosts,
    ...(server ? { server: server.replace(/\/$/, "") } : {}),
    ...(env.NOTTE_SECRET_PROXY_USERNAME ? { username: env.NOTTE_SECRET_PROXY_USERNAME } : {}),
    ...(env.NOTTE_SECRET_PROXY_PASSWORD ? { password: env.NOTTE_SECRET_PROXY_PASSWORD } : {}),
    ...(ca ? { ca_certificate: ca } : {}),
  };
}

/** For the settings drawer: on/off, which hosts, and where the proxy is. Never the proxy's password or CA. */
export function secretProxyStatus(env: Env = process.env): { on: boolean; hosts: string[]; bad: string[]; server?: string; error?: string } {
  const { hosts, bad } = parseHosts(env.NOTTE_SECRET_PROXY_HOSTS);
  try {
    const p = secretProxy(env);
    if (!p) return { on: false, hosts: [], bad };
    return { on: true, hosts: p.hosts, bad, server: p.server ? new URL(p.server).host : "saved in the Notte console" };
  } catch (e) {
    return { on: false, hosts, bad, error: e instanceof Error ? e.message : "Bad secret proxy settings." };
  }
}
