// Talking to the server from the pages, in a way that rides out restarts.
// Every deploy restarts the server, and for those few seconds the smol proxy answers 502 (or the
// request gets no answer at all). The pages poll every second or few, so one failed poll is normal:
// it shows only after FAILS_BEFORE_SHOWN in a row, and the next poll that works clears it.
import { useCallback, useRef, useState } from "react";

export const FAILS_BEFORE_SHOWN = 3;
export const LOGIN_FIRST = "Log in first: open /?token=<APP_TOKEN> once.";

/**
 * The banner after one poll. `status` is the HTTP status, or 0 when no usable answer came back.
 * `message` undefined means leave the banner as it is.
 */
export function pollStatus(fails: number, status: number): { fails: number; message?: string } {
  if (status >= 200 && status < 300) return { fails: 0, message: "" };
  if (status === 401) return { fails: 0, message: LOGIN_FIRST };
  const n = fails + 1;
  if (n < FAILS_BEFORE_SHOWN) return { fails: n };
  return { fails: n, message: status ? `The server answered ${status}. Retrying…` : "Can't reach the server. Retrying…" };
}

/** GET a JSON endpoint. `status` is 0 when the request got no answer, or an answer that isn't JSON. */
export async function getJson<T>(url: string): Promise<{ status: number; data?: T }> {
  let status = 0;
  try {
    const r = await fetch(url, { cache: "no-store" });
    status = r.status;
    if (r.ok) return { status, data: (await r.json()) as T };
  } catch {
    if (status < 300) status = 0;
  }
  return { status };
}

/** Poll endpoints with one shared banner: `message` is what to show, "" when the server is fine. */
export function usePoll() {
  const fails = useRef(0);
  const [message, setMessage] = useState("");
  const poll = useCallback(async <T>(url: string): Promise<T | undefined> => {
    const r = await getJson<T>(url);
    const next = pollStatus(fails.current, r.status);
    fails.current = next.fails;
    if (next.message !== undefined) setMessage(next.message);
    return r.data;
  }, []);
  return { message, poll };
}

/** POST or DELETE JSON. Never throws: a dropped connection or a proxy error page comes back as `error`. */
export async function sendJson(url: string, method: "POST" | "DELETE" = "POST", body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  try {
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json().catch(() => ({ error: r.status >= 500 ? `The server answered ${r.status}. Try again in a moment.` : `HTTP ${r.status}` }));
    return { ok: r.ok, data };
  } catch {
    return { ok: false, data: { error: "Can't reach the server. Try again in a moment." } };
  }
}
