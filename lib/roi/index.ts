// ROI numbers for the landing page. measured.json is written by a script that runs real gym errands
// in-process and grades them with each gym's own judge; nothing here is typed in by hand.
import measured from "./measured.json";

export type RoiErrand = {
  id: string;
  title: string;
  gym: string;
  /** Clicks and fields a person needs to do the errand by hand, counted from the gym. */
  humanClicks: number;
  /** Tool calls the agent made. */
  agentSteps: number;
  /** Times the agent needed you (login, code, approval). */
  yourTouches: number;
  humanMinutes: number;
  yourMinutes: number;
  /** Dollars unlocked (offer value enrolled). 0 when the errand unlocks none. */
  valueUsd: number;
  /** Bill errands: paid before the due date. */
  onTime?: boolean;
  /** The gym's judge passed the run. */
  pass: boolean;
  detail: string;
};
export type Roi = { generatedAt: string; source: string; demo: boolean; errands: RoiErrand[]; assumptions: string };

export const roi = (): Roi => measured as Roi;

const round1 = (n: number) => Math.round(n * 10) / 10;

export function totals(r: Roi) {
  const bills = r.errands.filter((e) => e.onTime !== undefined);
  return {
    minutesSaved: round1(r.errands.reduce((s, e) => s + e.humanMinutes - e.yourMinutes, 0)),
    clicksSaved: r.errands.reduce((s, e) => s + Math.max(0, e.humanClicks - e.yourTouches), 0),
    valueUsd: r.errands.reduce((s, e) => s + e.valueUsd, 0),
    passed: r.errands.filter((e) => e.pass).length,
    errands: r.errands.length,
    billsOnTime: bills.filter((e) => e.onTime && e.pass).length,
    bills: bills.length,
  };
}
