import { describe, expect, it } from "vitest";
import { askToSurface, handoffSurface, validateAnswer, secretFieldNames } from "@/lib/react-agent/genui";
import { detectCaptcha, detectSiteError, asksForOtp } from "@/lib/react-agent/detect";
import { putSecret, resolveSecrets, redact, clearSecrets, placeholder } from "@/lib/react-agent/secrets";
import { hardenAsk } from "@/lib/react-agent/loop";
import { isStopIntent } from "@/lib/react-agent/chat";
import { taskForText } from "@/lib/react-agent/tasks";
import { buildMessages } from "@/lib/react-agent/brain";
import { PAGE_SCAN } from "@/lib/react-agent/notte-browser";
import type { PageState } from "@/lib/react-agent/browser";

const page = (p: Partial<PageState>): PageState => ({ url: "https://x.test/", title: "", text: "", fields: [], ...p });

describe("generative UI surfaces", () => {
  const ask = {
    title: "Log in",
    reason: "Needed.",
    fields: [
      { name: "username", label: "Username", kind: "text" as const },
      { name: "password", label: "Password", kind: "secret" as const },
      { name: "account", label: "Account", kind: "choice" as const, options: ["Log in", "Register"] },
    ],
  };

  it("builds an A2UI-shaped surface from a closed catalog", () => {
    const s = askToSurface("s1", ask);
    expect(s.components.map((c) => c.component)).toEqual(["Text", "TextField", "TextField", "ChoicePicker"]);
    expect(s.actions.map((a) => a.id)).toEqual(["submit", "cancel"]);
    expect(secretFieldNames(s)).toEqual(["password"]);
  });

  it("rejects malformed asks", () => {
    expect(() => askToSurface("s", { ...ask, fields: [{ name: "a", label: "A", kind: "choice" }] })).toThrow(/no options/);
    expect(() => askToSurface("s", { ...ask, fields: [{ name: "a b", label: "A", kind: "text" }] })).toThrow();
    expect(() => askToSurface("s", { ...ask, fields: [] })).toThrow();
    expect(() => askToSurface("s", { ...ask, fields: [ask.fields[0], ask.fields[0]] })).toThrow(/Duplicate/);
    expect(() => askToSurface("s", { ...ask, fields: [{ name: "x", label: "X", kind: "html" as never }] })).toThrow();
  });

  it("validates answers", () => {
    const s = askToSurface("s1", ask);
    expect(validateAnswer(s, { username: "a", password: "b", account: "Nope" })).toMatchObject({ ok: false });
    expect(validateAnswer(s, { username: "a", account: "Log in" })).toMatchObject({ ok: false, reason: "Password is required." });
    expect(validateAnswer(s, { username: " a ", password: "b", account: "Log in", extra: "ignored" })).toEqual({ ok: true, values: { username: "a", password: "b", account: "Log in" } });
  });

  it("hand-off cards only offer done or stop", () => {
    expect(handoffSurface("h", "t", "x").actions.map((a) => a.id)).toEqual(["done", "cancel"]);
  });

  it("masks passwords and codes even when the model labels them as plain text", () => {
    const h = hardenAsk({
      title: "t",
      reason: "r",
      fields: [
        { name: "pw", label: "Your password", kind: "text" },
        { name: "code", label: "Verification code", kind: "text" },
        { name: "pin", label: "PIN", kind: "number" },
        { name: "user", label: "Username", kind: "text" },
      ],
    });
    expect(h.fields.map((f) => f.kind)).toEqual(["secret", "otp", "secret", "text"]);
  });
});

describe("page checks", () => {
  it("spots CAPTCHAs and bot checks", () => {
    expect(detectCaptcha(page({ category: "captcha" }))).toBeTruthy();
    expect(detectCaptcha(page({ captchaMarkers: ["hCaptcha"] }))).toMatch(/hCaptcha/);
    expect(detectCaptcha(page({ title: "Just a moment...", text: "Verify you are human by completing the action below." }))).toBeTruthy();
    expect(detectCaptcha(page({ text: "Please check the box: I'm not a robot" }))).toBeTruthy();
    expect(detectCaptcha(page({ text: "Bill Payment Service. Enter payee information." }))).toBeUndefined();
    expect(detectCaptcha(page({ text: "This site is protected by reCAPTCHA and the Google Privacy Policy." }))).toBeUndefined();
  });

  it("spots site error pages like ParaBank's", () => {
    expect(detectSiteError(page({ text: "Error! An internal error has occurred and has been logged." }))).toMatch(/internal error/i);
    expect(detectSiteError(page({ title: "500 Internal Server Error" }))).toBeTruthy();
    expect(detectSiteError(page({ text: "Accounts Overview" }))).toBeUndefined();
  });

  it("spots OTP prompts", () => {
    expect(asksForOtp(page({ fields: [{ selector: "#c", kind: "input", label: "Enter the verification code", value: "" }] }))).toBe(true);
    expect(asksForOtp(page({ fields: [{ selector: "#u", kind: "input", label: "Username", value: "" }] }))).toBe(false);
  });

  it("the DOM scan is valid JavaScript", () => expect(() => new Function(`return ${PAGE_SCAN}`)).not.toThrow());
});

describe("secrets", () => {
  it("resolve placeholders, mask values everywhere, and are gone after the run", () => {
    putSecret("r1", "a.pw", "hunter2");
    expect(resolveSecrets("r1", placeholder("a.pw"))).toBe("hunter2");
    expect(redact("r1", { msg: "Filled with hunter2", list: ["hunter2"], n: 1 })).toEqual({ msg: "Filled with ••••", list: ["••••"], n: 1 });
    expect(redact("other-run", "hunter2")).toBe("hunter2");
    clearSecrets("r1");
    expect(() => resolveSecrets("r1", placeholder("a.pw"))).toThrow(/not available/);
  });
});

describe("traceroot redact hook", () => {
  it("masks any live secret in span attributes, and leaves other values alone", async () => {
    const { redactAllSecrets } = await import("@/lib/react-agent/secrets");
    putSecret("r9", "x.code", "987654");
    expect(redactAllSecrets({ "input.value": '{"value":"987654"}', n: 3, list: ["a 987654"] })).toEqual({ "input.value": '{"value":"••••"}', n: 3, list: ["a ••••"] });
    clearSecrets("r9");
    expect(redactAllSecrets({ v: "987654" })).toEqual({ v: "987654" });
  });
});

describe("chat intents", () => {
  it("stop wins", () => {
    for (const t of ["stop", "STOP the bill payment", "cancel", "don't pay the bill", "abort!", "do not send it"]) expect(isStopIntent(t)).toBe(true);
    for (const t of ["pay my electric bill", "status", "yes"]) expect(isStopIntent(t)).toBe(false);
  });
  it("maps requests to tasks", () => {
    expect(taskForText("pay my electric bill")).toEqual({ id: "pay-bill", target: "gym" });
    expect(taskForText("register me on parabank")).toEqual({ id: "connect", target: "parabank" });
    expect(taskForText("log in")).toEqual({ id: "connect", target: "gym" });
    expect(taskForText("hello")).toBeUndefined();
  });
});

describe("LLM messages", () => {
  it("send the latest page with its screenshot, and earlier turns as tool calls", () => {
    const msgs = buildMessages(
      {
        task: "Pay",
        lessons: ["Use the first account"],
        skills: [],
        turns: [{ decision: { tool: "observe", input: {} }, result: { url: "u" } }],
        page: page({ title: "Bill Pay", screenshot: { base64: "AAAA", mediaType: "image/png" } }),
        notes: ["hurry"],
        step: 2,
        maxSteps: 40,
      },
      true,
    );
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user"]);
    const lastMsg = msgs.at(-1)!.content as Array<{ type: string }>;
    expect(lastMsg.map((p) => p.type)).toEqual(["text", "image"]);
    expect(JSON.stringify(msgs)).toContain("hurry");
  });
});
