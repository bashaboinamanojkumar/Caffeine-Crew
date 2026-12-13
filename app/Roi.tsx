// "What it saves you": the landing page's ROI section. Every number comes from lib/roi/measured.json,
// which a script writes after running real errands on our practice gyms and grading them with each gym's judge.
import { roi, totals } from "@/lib/roi";

const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const min = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 1 })} min`;

export function Roi() {
  const r = roi();
  const t = totals(r);
  const day = new Date(r.generatedAt).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  const tiles: Array<[string, string]> = [
    [min(t.minutesSaved), "of your time saved on these errands"],
    [String(t.clicksSaved), "clicks and fields you skip"],
    [usd(t.valueUsd), "of card offers unlocked"],
    [`${t.billsOnTime}/${t.bills}`, "bills paid in the run, no duplicates"],
  ];
  return (
    <section className="roi" aria-labelledby="roi-title">
      <div className="bar"><span className="title">Return on time</span></div>
      <div className="roi-body">
        <div className="row roi-head">
          <h2 id="roi-title">What it saves you</h2>
          {r.demo && <span className="tag">Demo data: scripted replay on our practice gyms</span>}
        </div>
        <div className="tiles">
          {tiles.map(([v, l]) => <div key={l} className="tile"><strong>{v}</strong><span>{l}</span></div>)}
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Errand</th><th>By hand</th><th>With the agent</th><th>Value</th><th>Judge</th></tr>
            </thead>
            <tbody>
              {r.errands.map((e) => (
                <tr key={e.id}>
                  <td><strong>{e.title}</strong><br /><span className="muted">{e.gym}</span></td>
                  <td>{e.humanClicks} clicks · {min(e.humanMinutes)}</td>
                  <td>{e.yourTouches} {e.yourTouches === 1 ? "touch" : "touches"} · {min(e.yourMinutes)}<br /><span className="muted">{e.agentSteps} agent steps</span></td>
                  <td>{e.valueUsd ? usd(e.valueUsd) : e.onTime ? "Paid on time" : "–"}</td>
                  <td><span className={e.pass ? "connected" : "fail"}>{e.pass ? "✓ Pass" : "✗ Fail"}</span><br /><span className="muted">{e.detail}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small">{r.assumptions} Measured {day}: {r.source}.</p>
        <p className="small">
          <a href="/chat">Try it in chat →</a> Practice gyms: <a href="/gym/rewards">/gym/rewards</a>, <a href="/gym/bank">/gym/bank</a>,
          and seven more errands with <code>./gyms.sh</code> on :8710.
        </p>
      </div>
    </section>
  );
}
