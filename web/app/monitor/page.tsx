"use client";

import Link from "next/link";
import { api, day, Monitor, RULES } from "@/lib/desk";
import { useDesk } from "../desk";
import { Icon } from "../icons";
import { Fail, useApi, Switch } from "../ui";

const secs = (ms: number | null) => (ms === null ? "No runs yet" : `${(ms / 1000).toFixed(1)} s`);
const waited = (s: number | null) => (s === null ? "Nothing decided yet" : s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`);
const share = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : "0%");
const ICON: Record<string, string> = { requester: "spark", reviewer: "shield", external_agent: "link" };
const SLOW_MS = 20_000, STOP_SHARE = 0.3;

export default function Monitoring() {
  const { tick, bump, me } = useDesk();
  const { data: m, error } = useApi<Monitor>("/monitor", tick);
  const top = Math.max(1, ...(m?.rules ?? []).map((r) => r.n));
  // ponytail: three fixed thresholds checked when the page loads, shown here only. Nothing is sent anywhere.
  const checks = m ? [
    { ok: m.audit.ok, name: "Audit log", says: m.audit.ok ? `${m.audit.events} entries, chain intact` : m.audit.problem ?? "Broken" },
    { ok: !m.requests || m.stopped / m.requests <= STOP_SHARE, name: "Stopped", says: `${share(m.stopped, m.requests)} of requests, look above ${STOP_SHARE * 100}%` },
    { ok: (m.runs.ms_p95 ?? 0) <= SLOW_MS, name: "Slowest runs", says: `${secs(m.runs.ms_p95)}, look above ${SLOW_MS / 1000} s` },
    { ok: !!m.pause_last_tested, name: "Pause switch", says: m.pause_last_tested ? `Last used ${day(m.pause_last_tested)}` : "Not tried since the reset" },
  ] : [];

  return (
    <>
      <div className="head">
        <Link className="round small" href="/advanced" aria-label="Back to Advanced"><Icon name="back" /></Link>
        <h1>Monitoring</h1>
      </div>
      <p className="sub blurb">Worked out from the audit log each time this page opens.</p>
      <Fail error={error} />

      {m && (
        <>
          <div className="runs stack" data-tour="figures">
            <div className="glass run"><span className="name">Paid with no person</span><span className="figure">{m.alone}</span><span className="what">of {m.requests} requests</span><span className="dim">{share(m.alone, m.requests)} went straight through</span></div>
            <div className="glass run"><span className="name">Sent to a person</span><span className="figure">{m.held}</span><span className="what">held by a rule</span><span className="dim">{m.handed_over} more handed over by the agent</span></div>
            <div className="glass run"><span className="name">Stopped</span><span className={`figure ${m.stopped ? "bad" : "good"}`}>{m.stopped}</span><span className="what">blocked outright</span><span className="dim">No person can approve these</span></div>
          </div>

          <div className="grid2 lean-r stack">
            <section className="glass" data-tour="agents">
              <h2>Agents<span className="right dim d-only blurb" style={{ fontSize: 13, fontWeight: 400 }}>Switch one off without pausing the rest</span></h2>
              {m.agents.map((a) => (
                <div key={a.id} className="tr">
                  <span className={`badge ${a.off_by ? "stop" : ""}`}><Icon name={ICON[a.id]} /></span>
                  <span className="mid tip-r" tabIndex={0} data-tip={`${a.role}. Can use: ${a.tools.join(", ")}.`}>
                    <b>{a.name}</b>
                    <small>{a.off_by ? `Switched off by ${a.off_by}` : a.id === "reviewer"
                      ? `${a.requests} reviews · ${(a.medium ?? 0) + (a.high ?? 0)} flagged · ${a.failed} failed`
                      : `${a.requests} asked · ${a.alone} paid · ${a.held} held · ${a.stopped} stopped`}</small>
                  </span>
                  {a.prompt && <span className="c mono tip-l" tabIndex={0} data-tip={`${a.model}. The prompt version is logged with every run.`}>{a.prompt}</span>}
                  {a.id !== "reviewer" && (
                    <Switch on={!a.off_by} label={a.name} onChange={(on) => api(`/agents/${a.id}`, { on, by: me.name }).then(bump)}
                      tip={a.off_by ? "Switch on to let it ask for payments again." : "Switch off and everything it asks for is stopped and logged, and what it already has waiting cannot be approved. The other agent carries on."} />
                  )}
                </div>
              ))}
            </section>

            <section className="glass" data-tour="people">
              <h2>People<span className="right dim d-only blurb" style={{ fontSize: 13, fontWeight: 400 }}>Is the approval step doing anything</span></h2>
              <div className="kv"><span>Approved</span><b>{m.people.approved}</b></div>
              <div className="kv"><span>Rejected</span><b>{m.people.rejected}</b></div>
              <div className="kv"><span>Time to decide</span><b>{waited(m.people.median_seconds)}</b></div>
              <div className="kv">
                <span className="tip-r" tabIndex={0} data-tip="If people approve everything the reviewer flags, the approval is a rubber stamp. If they reject nearly all of it, the reviewer is right and could be trusted more.">Flagged, then approved</span>
                <b>{m.people.flagged ? `${m.people.flagged_then_approved} of ${m.people.flagged}` : "None flagged yet"}</b>
              </div>
            </section>
          </div>

          <div className="grid3 stack">
            <section className="glass">
              <h2>Rules that fired</h2>
              {m.rules.length === 0 && <p className="empty">No rule has held or stopped anything yet.</p>}
              <div className="bars">
                {m.rules.slice(0, 4).map((r) => (
                  <div key={r.rule}><p><span>{RULES[r.rule]?.name ?? r.rule}</span><b>{r.n}</b></p><i style={{ "--w": `${(100 * r.n) / top}%` } as React.CSSProperties} /></div>
                ))}
              </div>
            </section>
            <section className="glass">
              <h2>Speed and cost</h2>
              <div className="kv"><span>Agent runs</span><b>{m.runs.n}</b></div>
              <div className="kv"><span>Typical run</span><b>{secs(m.runs.ms_median)}</b></div>
              <div className="kv"><span className="tip-r" tabIndex={0} data-tip="95 in 100 runs finish faster than this">Slowest runs</span><b>{secs(m.runs.ms_p95)}</b></div>
              <div className="kv"><span>Tokens a run</span><b>{(m.runs.tokens_median ?? 0).toLocaleString("en-GB")}</b></div>
              <div className="kv"><span>Tokens in all</span><b>{m.runs.tokens_total.toLocaleString("en-GB")}</b></div>
            </section>
            <section className="glass" data-tour="checks">
              <h2>Checks<span className="right dim d-only blurb" style={{ fontSize: 13, fontWeight: 400 }}>Shown here only</span></h2>
              {checks.map((c) => (
                <div key={c.name} className="kv tip-r" tabIndex={0} data-tip={c.says} style={{ alignItems: "center", padding: "7px 0" }}>
                  <span style={{ color: "inherit" }}>{c.name}<small className="dim blurb" style={{ display: "block", fontSize: 12 }}>{c.says}</small></span>
                  <span className={`state ${c.ok ? "ok" : "wait"}`} role="img" aria-label={c.ok ? "Fine" : "Needs a look"}><Icon name={c.ok ? "check" : "warning"} /></span>
                </div>
              ))}
            </section>
          </div>
        </>
      )}
    </>
  );
}
