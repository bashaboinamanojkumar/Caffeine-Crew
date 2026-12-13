// Landing-page ROI totals: computed from the measured gym runs, nothing typed in by hand.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { roi, totals, type Roi } from "@/lib/roi";
import { Roi as RoiSection } from "@/app/Roi";

const sample: Roi = {
  generatedAt: "2026-12-13T00:00:00.000Z",
  source: "test",
  demo: true,
  assumptions: "",
  errands: [
    { id: "a", title: "Offers", gym: "g", humanClicks: 40, agentSteps: 50, yourTouches: 2, humanMinutes: 9.5, yourMinutes: 0.5, valueUsd: 212, pass: true, detail: "" },
    { id: "b", title: "Bill", gym: "g", humanClicks: 14, agentSteps: 18, yourTouches: 2, humanMinutes: 4, yourMinutes: 0.3, valueUsd: 0, onTime: true, pass: true, detail: "" },
    { id: "c", title: "Late bill", gym: "g", humanClicks: 10, agentSteps: 9, yourTouches: 1, humanMinutes: 2, yourMinutes: 0.2, valueUsd: 0, onTime: false, pass: false, detail: "" },
  ],
};

describe("ROI totals", () => {
  it("adds up minutes, clicks, value and passes", () => {
    const t = totals(sample);
    expect(t.minutesSaved).toBe(14.5);
    expect(t.clicksSaved).toBe(38 + 12 + 9);
    expect(t.valueUsd).toBe(212);
    expect(t.passed).toBe(2);
    expect(t.errands).toBe(3);
    expect(t.billsOnTime).toBe(1);
    expect(t.bills).toBe(2);
  });

  it("the shipped measured.json is labelled demo and every errand has a judge result", () => {
    const r = roi();
    expect(r.demo).toBe(true);
    expect(r.errands.length).toBeGreaterThan(0);
    for (const e of r.errands) expect(typeof e.pass).toBe("boolean");
  });

  it("the landing-page section renders the demo label, the totals and each errand", () => {
    const html = renderToStaticMarkup(createElement(RoiSection));
    expect(html).toContain("Demo data: scripted replay on our practice gyms");
    for (const e of roi().errands) expect(html).toContain(e.title);
    expect(html).toContain(`$${totals(roi()).valueUsd}`);
  });
});
