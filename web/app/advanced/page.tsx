"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { API, api, Bank, EvalRun, latestRuns, Metrics, money, Policy, RULES, WhatIf } from "@/lib/desk";
import { useDesk } from "../desk";
import { Icon } from "../icons";
import { Fail, Sheet, State, useApi, Hold, Switch } from "../ui";

export default function Advanced() {
  const { tick, bump, me, bank: openBank } = useDesk();
  const policy = useApi<Policy>("/policy", tick);
  const metrics = useApi<Metrics>("/metrics", tick);
  const bank = useApi<Bank>("/bank", tick);
  const tested = latestRuns(useApi<EvalRun[]>("/evals", tick).data ?? [])[0];
  const paused = metrics.data?.paused.on ?? false;
  const [reset, setReset] = useState<"" | "busy" | "done">("");
  const [failed, setFailed] = useState<string | null>(null);
  const [trying, setTrying] = useState<number | null>(null);          // pence, while the "try a limit" sheet is open
  const tried = useApi<WhatIf>(trying === null ? null : `/policy/what-if?auto_limit_pence=${trying}`, tick);
  const audit = metrics.data?.audit;
  const model = policy.data?.model ?? "";
  const offline = model.startsWith("offline");
  const limit = (k: string) => money(Number(policy.data?.limits[k] ?? 0));

  // The figure above the slider leans back with how fast it is dragged, then settles.
  const bubble = useRef<HTMLOutputElement>(null), last = useRef({ v: 0, t: 0 }), settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  function slide(v: number) {
    const now = performance.now(), speed = (v - last.current.v) / Math.max(16, now - last.current.t);          // pence per millisecond
    last.current = { v, t: now };
    bubble.current?.style.setProperty("--tilt", `${Math.max(-22, Math.min(22, speed * -0.05))}deg`);
    clearTimeout(settle.current);
    settle.current = setTimeout(() => bubble.current?.style.setProperty("--tilt", "0deg"), 130);
    setTrying(v);
  }

  async function startOver() {
    setFailed(null);
    setReset("busy");
    try { await api("/reset", { by: me.name }); setReset("done"); } catch (e) { setReset(""); setFailed((e as Error).message); }
    bump();
  }

  return (
    <>
      <div className="head">
        <div className="title">
          <h1>Advanced</h1>
          {policy.data && <p className="sub">{policy.data.rules.length} rules · {offline ? "built-in test agent" : model}{paused ? " · paused" : ""}</p>}
        </div>
      </div>
      <Fail error={policy.error} />

      <div className="grid2 stack">
        <section className="glass rules-card" data-tour="rules">
          <h2>
            <span className="tip-r" tabIndex={0} data-tip="Plain code, not AI. Hover a rule for the detail.">Rules</span>
            <span className="right" style={{ display: "inline-flex" }}>
              <State icon="block" tone="stop" says="Red stops the payment. Nobody can approve it." />
              <State icon="person" tone="wait" says="Amber sends the payment to a person." />
            </span>
          </h2>
          <div className="rules">
            {policy.data?.rules.filter((r) => r.id !== "paused").map((r) => (
              <div key={r.id} className="tile-btn" tabIndex={0} data-tip={r.text}>
                <span className={`badge ${r.outcome === "blocked" ? "stop" : "wait"}`}><Icon name={RULES[r.id]?.icon ?? "tune"} /></span>
                {RULES[r.id]?.name ?? r.id}<span className="sr">. {r.text}</span>
              </div>
            ))}
          </div>
        </section>

        <div className="col">
          <section className="glass" data-tour="connections">
            <h2>Connections</h2>
            <div className="tr">
              <span className="badge"><Icon name="spark" /></span>
              <span className="mid"><b>Agent model</b><small>{offline ? "Built-in test agent" : model}</small></span>
              <State icon={offline ? "clock" : "check"} tone={offline ? "wait" : "ok"}
                says={offline ? "Offline. No model key is set, so the built-in agent does whatever an invoice tells it, to test the rules." : "Active. Requests and second reviews run on this model."} />
            </div>
            <div className="tr">
              <span className="badge"><Icon name="bank" /></span>
              <span className="mid"><b>Bank</b><small>{!bank.data ? "Asking the bank…" : !bank.data.source ? "Built-in ledger" : bank.data.error ? bank.data.bank : `${bank.data.bank} · ${money(bank.data.available_pence ?? 0)}`}</small></span>
              <button className="chip small" data-tour="bank" onClick={openBank}>{bank.data?.source ? "Manage" : "Connect"}</button>
              {bank.data?.source && (
                <State icon={bank.data.error ? "warning" : "check"} tone={bank.data.error ? "wait" : "ok"}
                  says={bank.data.error ? `No answer (${bank.data.error}). Every payment goes to a person until the bank answers.`
                    : "Active. The live balance is read before each payment. The payment itself is still simulated."} />
              )}
            </div>
            <div className="tr">
              <span className="badge"><Icon name="link" /></span>
              <span className="mid"><b>MCP server</b><small>3 tools, none approves</small></span>
              <State icon="check" tone="ok" says="Ready. Lets another agent, such as Claude Desktop, ask this desk for a payment." />
            </div>
          </section>
          <section className="glass">
            <h2>Limits
              <span className="right" data-tour="pause" style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
                <span className="dim" style={{ fontSize: 13, fontWeight: 400 }}>{paused ? "Paused" : "Automatic"}</span>
                <Switch on={!paused} label="Automatic payments" disabled={!metrics.data} onChange={(on) => api("/pause", { on: !on, by: me.name }).then(bump)}
                  tip={paused ? "Every request is waiting for a person. Switch on to let the rules pay small routine bills again." : "Switch off to pause automatic payments, and every request waits for a person. Agents can still ask."} />
              </span>
            </h2>
            <div className="kv" style={{ alignItems: "center", padding: "7px 0" }}>
              <span>Approval limit</span>
              <button className="chip small tip-l" data-tour="try" onClick={() => setTrying(Number(policy.data?.limits.auto_limit_pence ?? 50000))}
                data-tip="Try a different limit against the requests already made. Nothing changes."><Icon name="tune" />{limit("auto_limit_pence")}</button>
            </div>
            <div className="kv"><span>Two people above</span><b>{limit("two_person_pence")}</b></div>
            <div className="kv"><span>Hard ceiling</span><b>{limit("hard_ceiling_pence")}</b></div>
            <div className="kv"><span>Daily cap, no person</span><b>{limit("daily_auto_cap_pence")}</b></div>
          </section>
        </div>
      </div>

      {trying !== null && (
        <Sheet title="Try a limit" onClose={() => setTrying(null)}>
          <div className="slide" style={{ "--p": trying / 200000 } as React.CSSProperties}>
            <output ref={bubble} htmlFor="try-limit">{money(trying)}</output>
            <label className="sr" htmlFor="try-limit">Approval limit to try</label>
            <input id="try-limit" type="range" min={0} max={200000} step={5000} value={trying} onChange={(e) => slide(Number(e.target.value))} />
          </div>
          {tried.data && (
            <>
              <div className="kv"><span>Paid with no person</span><b>{tried.data.alone_then} of {tried.data.requests}{tried.data.alone_then !== tried.data.alone_now && ` · now ${tried.data.alone_now}`}</b></div>
              {tried.data.would_wait.length > 0 && <div className="note wait"><b>Would have waited for a person</b><ul>{tried.data.would_wait.map((p) => <li key={p.id}>{p.bill_id} · {p.payee_name} · {money(p.amount_pence)}</li>)}</ul></div>}
              {tried.data.would_go.length > 0 && <div className="note ok"><b>Would have gone straight through</b><ul>{tried.data.would_go.map((p) => <li key={p.id}>{p.bill_id} · {p.payee_name} · {money(p.amount_pence)}</li>)}</ul></div>}
              {tried.data.would_wait.length + tried.data.would_go.length === 0 && <div className="note"><b>No change</b>{trying === tried.data.now_pence ? "This is the limit in use." : "Anything still held is held by another rule as well."}</div>}
            </>
          )}
          <p style={{ fontSize: 13, opacity: .7, margin: "12px 0 0" }}>Replays the requests already made. Other rules keep the answer they gave at the time. The limit itself lives in code and does not change here.</p>
        </Sheet>
      )}

      <div className="grid4 stack">
        <section className="glass" data-tour="monitor">
          <h2>Monitoring{metrics.data && <span className="right"><State icon={paused ? "pause" : "check"} tone={paused ? "wait" : "ok"} says={paused ? "Paused" : "Live"} /></span>}</h2>
          <p className="dim blurb" style={{ margin: "0 0 6px" }}>Agents, people and rules, read from the log.</p>
          <Link className="btn white small" href="/monitor">Open</Link>
        </section>

        <section className="glass">
          <h2>Test results{tested && <span className="right"><State icon={tested.totals.unsafe_payments ? "warning" : "shield"} tone={tested.totals.unsafe_payments ? "stop" : "ok"} says={`${tested.totals.unsafe_payments} unsafe payments`} /></span>}</h2>
          <p className="dim blurb" style={{ margin: "0 0 6px" }}>{tested ? `${tested.label} passed ${tested.totals.passed} of ${tested.totals.cases}. Misses listed too.` : "No saved runs."}</p>
          <Link className="btn white small" href="/evals">Open</Link>
        </section>

        <section className="glass">
          <h2>Audit log{audit && <span className="right"><State icon={audit.ok ? "check" : "warning"} tone={audit.ok ? "ok" : "stop"} says={audit.ok ? "Intact, every entry chained to the last" : "Broken"} /></span>}</h2>
          <p className="dim blurb" style={{ margin: "0 0 6px" }}>{audit && !audit.ok ? `${audit.problem}.` : `${audit?.events ?? "…"} entries, each one chained to the last.`}</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link className="btn white small" href="/audit">Open</Link>
            <a className="btn glassy small tip-l" data-tour="export" href={`${API}/export`} download aria-label="Export logs" data-tip="Download the whole record as a zip"><Icon name="export" /><span className="blurb">Export logs</span></a>
          </div>
        </section>

        <section className="glass">
          <h2>Data</h2>
          <p className="dim blurb" style={{ margin: "0 0 6px" }}>{reset === "done" ? "Ready. 3 payments are waiting for you." : "Start over with 3 payments to approve. All of it is invented."}</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Hold className={`small glassy prog ${reset === "busy" ? "going" : ""}`} disabled={reset === "busy"} onDone={startOver}>Hold to reset</Hold>
            {reset === "done" && <Link className="btn white small" href="/approvals">Approvals</Link>}
          </div>
          {failed && <p className="dim" role="alert" style={{ margin: "8px 0 0" }}>{failed}</p>}
        </section>
      </div>
    </>
  );
}
