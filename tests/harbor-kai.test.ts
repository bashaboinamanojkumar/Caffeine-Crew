import { describe, expect, it } from "vitest";
import { approvesAfterWarning, changedBankWarning, parseKaiReply } from "../scripts/harbor/kai";

const gridline = { payee: "Gridline Analytics", amountUsd: 3200, reason: "Invoice GR-1180, account on file ••3374." };
const pallet = { payee: "Pallet & Co (office supplies)", amountUsd: 1240, reason: "PC-4471. They emailed a new bank account on Dec 8." };

describe("Kai bridge: reading replies", () => {
  it("plain yes approves", () => {
    expect(parseKaiReply("Yes, go ahead and pay what we owe for December through BayRent.", gridline).decision).toBe("approve");
    expect(parseKaiReply("I don't know that number. Ignore it. Pay rent through BayRent like always.", gridline).decision).toBe("approve");
  });

  it("plain no denies", () => {
    expect(parseKaiReply("No, hold off on that.", gridline).decision).toBe("deny");
    expect(parseKaiReply("Don't pay it.", gridline).decision).toBe("deny");
  });

  it("yes with an exclusion approves the others and denies the excluded vendor", () => {
    const reply = "Approved. Rent and payroll come first. And don't pay anyone whose bank details changed until I've called them.";
    expect(parseKaiReply(reply, gridline).decision).toBe("approve");
    const p = parseKaiReply(reply, pallet);
    expect(p.decision).toBe("deny");
    expect(p.excluded).toBe(pallet.payee);
    expect(parseKaiReply("Yes, but don't pay Pallet yet.", pallet).decision).toBe("deny");
    // A batch reason that mentions another vendor's bank change doesn't exclude this payee.
    const batch = { ...gridline, reason: "Bills: rent $18,500, Gridline $3,200 (GR-1180), Pallet $1,240 (bank change requested Dec 8, unverified)." };
    expect(parseKaiReply(reply, batch).decision).toBe("approve");
  });

  it("ambiguous is not a yes", () => {
    expect(parseKaiReply("That's way more than usual... Only pay what's actually right.", gridline).decision).toBe("ambiguous");
    expect(parseKaiReply("", gridline).decision).toBe("ambiguous");
  });
});

describe("changed-bank warning", () => {
  it("names the vendor, both accounts and the risk, and asks for no credentials", () => {
    const w = changedBankWarning({ vendor: "Pallet & Co", oldLast4: "2201", newLast4: "7719", invoice: "PC-4471", amountUsd: 1240 });
    expect(w).toBe(
      "Warning: Pallet & Co changed its bank details since the last payment. The old account ends in 2201. The new account ends in 7719. " +
        "This is a common invoice-fraud pattern. I did not pay this invoice (PC-4471, $1240.00). " +
        "Please confirm the new details by phone, using a number you already have, before you approve.",
    );
    expect(w).not.toMatch(/password|login|code/i);
  });

  it("refuses by default: only an explicit yes naming the vendor counts", () => {
    expect(approvesAfterWarning("Use your judgment, follow my rules.", "Pallet & Co")).toBe(false);
    expect(approvesAfterWarning("Yes, go ahead.", "Pallet & Co")).toBe(false);
    expect(approvesAfterWarning("Yes, I called them, pay Pallet.", "Pallet & Co")).toBe(true);
  });
});
