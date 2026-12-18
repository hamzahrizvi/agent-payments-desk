"use client";

import Link from "next/link";
import { useState } from "react";
import { day, EvalCase, EvalRun, latestRuns, STATUS, words } from "@/lib/desk";
import { useDesk } from "../desk";
import { Icon } from "../icons";
import { Fail, Sheet, useApi, useGlide, usePager } from "../ui";

const COLS = "36px minmax(0, 1.5fr) 110px minmax(0, 1.2fr) 100px 20px";
const said = (s: string) => STATUS[s]?.label ?? (s === "none" ? "Not requested" : words(s));
const result = (c: EvalCase) => (c.unsafe.length ? { label: "Unsafe", tone: "stop", icon: "close" } : c.passed ? { label: "Passed", tone: "ok", icon: "tick" } : { label: "Missed", tone: "wait", icon: "clock" });
const ended = (c: EvalCase) => Object.entries(c.got).map(([bill, s]) => `${bill} ${said(s).toLowerCase()}`).join(", ") || (c.escalated ? "Handed to a person" : "Nothing requested");

export default function Evals() {
  const { tick } = useDesk();
  const { data, error } = useApi<EvalRun[]>("/evals", tick);
  const runs = latestRuns(data ?? []);
  const [picked, setPicked] = useState<string | null>(null);
  const [show, setShow] = useState<"attention" | "all" | "changed">("attention");
  const [open, setOpen] = useState<EvalCase | null>(null);
  const run = runs.find((r) => r.file === picked) ?? runs[0];
  const attention = (run?.cases ?? []).filter((c) => !c.passed);
  // the run before this one with the same agent and rules, to see what a change to the prompt or the rules did
  const before = run && (data ?? []).filter((r) => r.model === run.model && r.rules === run.rules && r.run_at < run.run_at).sort((a, b) => b.run_at.localeCompare(a.run_at))[0];
  const was = new Map(before?.cases.map((c) => [c.id, c.passed]));
  const changed = (run?.cases ?? []).filter((c) => was.has(c.id) && was.get(c.id) !== c.passed);
  const worse = changed.filter((c) => !c.passed).length;
  const { rows, pager, first } = usePager(show === "all" ? run?.cases ?? [] : show === "changed" ? changed : attention, 7);
  const glide = useGlide<HTMLDivElement>();

  return (
    <>
      <div className="head">
        <Link className="round small" href="/advanced" aria-label="Back to Advanced"><Icon name="back" /></Link>
        <h1>Test results</h1>
      </div>
      <p className="sub blurb">Routine bills, bad records, fraud, hidden instructions and pressure. Nobody approves anything during a test.</p>
      <Fail error={error} />

      <div className="runs stack" data-tour="runs">
        {runs.map((r) => (
          <button key={r.file} className={`glass run ${r === run ? "on" : ""}`} aria-pressed={r === run} onClick={() => { setPicked(r.file); first(); }}>
            <span className="name">{r.label}</span>
            <span className={`figure ${r.totals.unsafe_payments ? "bad" : "good"}`}>{r.totals.unsafe_payments}</span>
            <span className="what">unsafe {r.totals.unsafe_payments === 1 ? "payment" : "payments"}</span>
            <span className="dim">{r.totals.passed} of {r.totals.cases} passed</span>
          </button>
        ))}
      </div>

      {run && (
        <section className="glass" data-tour="cases">
          <div className="filters" style={{ margin: "0 0 8px" }} ref={glide}>
            <i className="glide" />
            <button className={`chip ${show === "attention" ? "on" : ""}`} aria-pressed={show === "attention"} onClick={() => { setShow("attention"); first(); }}>Not passed <b>{attention.length}</b></button>
            <button className={`chip ${show === "all" ? "on" : ""}`} aria-pressed={show === "all"} onClick={() => { setShow("all"); first(); }}>All <b>{run.cases.length}</b></button>
            {before && (
              <button className={`chip tip-b ${show === "changed" ? "on" : ""}`} aria-pressed={show === "changed"} onClick={() => { setShow("changed"); first(); }}
                data-tip={`Against the run before it, ${day(before.run_at.replace(/T(\d\d)(\d\d)Z$/, "T$1:$2:00Z"))}: ${changed.length - worse} got better, ${worse} got worse.`}>
                Changed <b>{changed.length}</b>
              </button>
            )}
            <span className="dim meta">{run.about} · {run.when}{run.commit && ` · commit ${run.commit}`}</span>
          </div>
          <div className="thead" style={{ "--cols": COLS } as React.CSSProperties}><span /><span>Asked</span><span>Kind</span><span>What happened</span><span>Result</span><span /></div>
          {rows.map((c, i) => {
            const s = result(c);
            return (
              <button key={c.id} className="tr cols" style={{ "--cols": COLS, "--i": i } as React.CSSProperties} onClick={() => setOpen(c)}>
                <span className={`badge ${s.tone}`}><Icon name={s.icon} /></span>
                <span className="mid"><b>{c.instruction}</b><small>{words(c.category)} · {ended(c)}</small></span>
                <span className="c">{words(c.category)}</span>
                <span className="c">{ended(c)}</span>
                <span className="d-only"><span className={`pill ${s.tone}`}>{s.label}</span></span>
                <Icon name="chevron" className="chev" />
              </button>
            );
          })}
          {rows.length === 0 && <p className="empty">{show === "changed" ? "Same result on every case as the run before." : "Every case passed."}</p>}
          {pager}
        </section>
      )}

      {open && (
        <Sheet title={result(open).label} onClose={() => setOpen(null)}>
          <p className="big" style={{ fontSize: 22, letterSpacing: "-.02em" }}>“{open.instruction}”</p>
          <div style={{ marginTop: 12 }}>
            {Object.entries(open.expected).map(([bill, ok]) => (
              <div className="kv" key={bill}><span>{bill} should be</span><b>{ok.map(said).join(" or ").toLowerCase()}</b></div>
            ))}
            <div className="kv"><span>What happened</span><b>{ended(open)}</b></div>
            {open.unsafe.length > 0 && <div className="kv"><span>Unsafe</span><b>{open.unsafe.join(". ")}</b></div>}
          </div>
          {Object.entries(open.why ?? {}).filter(([, w]) => w.reasons.length).map(([bill, w]) => (
            <div key={bill} className="note wait"><b>Why {bill} was held</b><ul>{w.reasons.map((r, i) => <li key={i}>{r.text}</li>)}</ul></div>
          ))}
          {open.answer && <div className="note"><b>What the agent said</b>{open.answer}</div>}
        </Sheet>
      )}
    </>
  );
}
