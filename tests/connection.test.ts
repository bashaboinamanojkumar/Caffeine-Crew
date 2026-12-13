// The pages poll the server every second or few, and every deploy restarts it, so for a few seconds the
// smol proxy answers 502. One failed poll must not leave "The server answered 502." on screen for good.
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAILS_BEFORE_SHOWN, LOGIN_FIRST, getJson, pollStatus, sendJson } from "@/app/connection";

/** Feed statuses through pollStatus the way usePoll does; return the banner after each one. */
function banners(statuses: number[]): string[] {
  let fails = 0;
  let message = "";
  return statuses.map((status) => {
    const next = pollStatus(fails, status);
    fails = next.fails;
    if (next.message !== undefined) message = next.message;
    return message;
  });
}

describe("pollStatus", () => {
  it("rides out a restart without showing anything", () => {
    const blip = Array<number>(FAILS_BEFORE_SHOWN - 1).fill(502);
    expect(banners([200, ...blip, 200])).toEqual(["", ...blip.map(() => ""), ""]);
  });

  it("shows an outage that lasts, then clears it on the first good poll", () => {
    const out = banners([200, 502, 0, 502, 0, 200]);
    expect(out.slice(0, 3)).toEqual(["", "", ""]);
    expect(out[3]).toBe("The server answered 502. Retrying…");
    expect(out[4]).toBe("Can't reach the server. Retrying…");
    expect(out[5]).toBe("");
  });

  it("asks you to log in at once, and keeps asking through a restart", () => {
    expect(banners([401, 502, 401])).toEqual([LOGIN_FIRST, LOGIN_FIRST, LOGIN_FIRST]);
    expect(banners([401, 200])).toEqual([LOGIN_FIRST, ""]);
  });
});

describe("getJson and sendJson", () => {
  afterEach(() => vi.unstubAllGlobals());
  const proxyPage = () => new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } });

  it("getJson reports the status of a proxy error page and no data", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => proxyPage()));
    expect(await getJson("/api/inbox")).toEqual({ status: 502 });
  });

  it("getJson reports 0 when the connection drops or a 200 isn't JSON", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await getJson("/api/inbox")).toEqual({ status: 0 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html></html>", { status: 200 })));
    expect(await getJson("/api/inbox")).toEqual({ status: 0 });
  });

  it("getJson returns the data on success", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ conversations: [] })));
    expect(await getJson("/api/inbox")).toEqual({ status: 200, data: { conversations: [] } });
  });

  it("sendJson never throws, so the Send button can't stay stuck on busy", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await sendJson("/api/messages", "POST", { text: "hi" })).toEqual({ ok: false, data: { error: "Can't reach the server. Try again in a moment." } });
    vi.stubGlobal("fetch", vi.fn(async () => proxyPage()));
    expect(await sendJson("/api/messages", "POST", { text: "hi" })).toEqual({ ok: false, data: { error: "The server answered 502. Try again in a moment." } });
  });
});
