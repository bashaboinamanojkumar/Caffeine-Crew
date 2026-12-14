import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseApprovalReply, verifyPrimitiveSignature, verifyStandardWebhook } from "@/lib/adapters/webhooks";
import { parsePhotonInbound } from "@/lib/adapters/photon";

describe("Standard Webhooks (Photon)", () => {
  const key = crypto.randomBytes(24);
  const secret = `whsec_${key.toString("base64")}`;
  const body = JSON.stringify({ type: "message.received" });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac("sha256", key).update(`msg_1.${ts}.${body}`).digest("base64");
  const headers = (s: string, t = ts) => new Headers({ "webhook-id": "msg_1", "webhook-timestamp": t, "webhook-signature": `v1,${s}` });

  it("accepts a valid signature", () => expect(verifyStandardWebhook(secret, headers(sig), body)).toBe(true));
  it("rejects a tampered body", () => expect(verifyStandardWebhook(secret, headers(sig), body + " ")).toBe(false));
  it("rejects an old timestamp", () => expect(verifyStandardWebhook(secret, headers(sig, "1000"), body)).toBe(false));
});

describe("Primitive signature", () => {
  const secret = "s3cret";
  const body = "{}";
  const t = String(Math.floor(Date.now() / 1000));
  const v1 = crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  it("accepts a valid signature", () => expect(verifyPrimitiveSignature(secret, `t=${t},v1=${v1}`, body)).toBe(true));
  it("rejects a wrong one", () => expect(verifyPrimitiveSignature(secret, `t=${t},v1=${"0".repeat(64)}`, body)).toBe(false));
  it("rejects a missing header", () => expect(verifyPrimitiveSignature(secret, null, body)).toBe(false));
});

describe("approval replies", () => {
  it("parses yes with an id", () => expect(parseApprovalReply("yes 3fa9c1")).toEqual({ approve: true, id: "3fa9c1" }));
  it("parses no", () => expect(parseApprovalReply("No")).toEqual({ approve: false, id: undefined }));
  it("ignores other text", () => expect(parseApprovalReply("pay the electric bill")).toBeUndefined());
});

describe("Photon inbound text", () => {
  // The SMS sample from Photon's docs (API 2026-07-01): the author is `sentBy`, its handle is the phone number.
  const sms = {
    id: "pho_evt_1",
    type: "message.received",
    data: {
      object: {
        id: "pho_msg_1",
        platform: "sms",
        content: { type: "text", format: "plain", text: "status" },
        sentBy: { id: "pho_usr_1", kind: "human", handle: "+12025550101" },
        space: { id: "pho_spc_1", kind: "direct" },
      },
    },
  };
  it("reads the phone number from sentBy.handle", () =>
    expect(parsePhotonInbound(sms)).toEqual({ text: "status", from: "+12025550101", spaceId: "pho_spc_1", receivedBy: undefined, eventId: "pho_msg_1" }));
  it("still reads the older sender field", () =>
    expect(parsePhotonInbound({ type: "message.received", data: { object: { content: { text: "hi" }, sender: { id: "u", phoneNumber: "+14155550100" } } } })?.from).toBe("+14155550100"));
  it("ignores other events", () => expect(parsePhotonInbound({ ...sms, type: "message.sent" })).toBeUndefined());
});
