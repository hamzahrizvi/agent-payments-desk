"use client";

import Link from "next/link";
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, Bill, describeEvent, mainReasons, money, payable, RunResult, STATUS, Verify } from "@/lib/desk";
import { About } from "./about";
import { BankSheet } from "./bank";
import { Icon } from "./icons";
import { Sheet, useApi } from "./ui";

export type Me = { name: string; role: string };
type Ctx = {
  tick: number; bump: () => void;                 // bump() makes every screen load its data again
  q: string; setQ: (s: string) => void;           // the search box in the top bar
  ask: (instruction?: string) => void;            // open the agent sheet, and start straight away if given an instruction
  me: Me; editMe: () => void;                     // whose name goes on an approval
  about: () => void;                              // what the desk is, and the guided tours
  bank: () => void;                               // connect a bank, or look after the connected one
};

const DeskContext = createContext<Ctx | null>(null);
export function useDesk() {
  const c = useContext(DeskContext);
  if (!c) throw new Error("useDesk used outside DeskProvider");
  return c;
}

// ponytail: the approver's name lives in this browser only. A real desk gets it from sign-in.
const KEY = "desk-me", DEFAULT = '{"name":"Sam Okafor","role":"Finance manager"}';
function watch(cb: () => void) {
  addEventListener("storage", cb);
  addEventListener(KEY, cb);
  return () => { removeEventListener("storage", cb); removeEventListener(KEY, cb); };
}
function parseMe(raw: string): Me {
  try {
    const m = JSON.parse(raw);
    if (typeof m.name === "string" && m.name.trim().length > 1) return { name: m.name.trim(), role: String(m.role ?? "") };
  } catch { /* fall through to the default */ }
  return JSON.parse(DEFAULT);
}

export function DeskProvider({ children }: { children: ReactNode }) {
  const [tick, setTick] = useState(0);
  const [q, setQ] = useState("");
  const [asking, setAsking] = useState<{ n: number; job: Job | null } | null>(null);
  const [profile, setProfile] = useState(false);
  const [abouting, setAbouting] = useState(false);
  const [banking, setBanking] = useState(false);
  const raw = useSyncExternalStore(watch, () => localStorage.getItem(KEY) ?? DEFAULT, () => DEFAULT);
  const me = useMemo(() => parseMe(raw), [raw]);
  const bump = useCallback(() => setTick((n) => n + 1), []);
  // Other people and other agents use the desk too. When the log has grown, every screen loads again.
  const seen = useRef<number | null>(null);
  useEffect(() => {
    const look = () => {
      if (document.hidden) return;
      api<Verify>("/audit/verify").then((v) => {
        if (seen.current !== null && seen.current !== v.events) bump();
        seen.current = v.events;
      }).catch(() => {});                      // the screens already say when the desk cannot be reached
    };
    const t = setInterval(look, 4000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, [bump]);
  const ask = useCallback((instruction?: string) => {
    const job = instruction ? startRun(instruction) : null;
    setAsking((a) => ({ n: (a?.n ?? 0) + 1, job }));
  }, []);
  const editMe = useCallback(() => setProfile(true), []);
  const about = useCallback(() => setAbouting(true), []);
  const bank = useCallback(() => setBanking(true), []);
  const value = useMemo(() => ({ tick, bump, q, setQ, ask, me, editMe, about, bank }), [tick, bump, q, ask, me, editMe, about, bank]);

  return (
    <DeskContext.Provider value={value}>
      {children}
      {asking && <AgentSheet key={asking.n} first={asking.job} tick={tick} onDone={bump} onClose={() => setAsking(null)} />}
      {banking && <BankSheet onClose={() => setBanking(false)} />}
      {abouting && <About onClose={() => setAbouting(false)} />}
      {profile && <ProfileSheet me={me} onClose={() => setProfile(false)} />}
    </DeskContext.Provider>
  );
}

function ProfileSheet({ me, onClose }: { me: Me; onClose: () => void }) {
  const [name, setName] = useState(me.name);
  const [role, setRole] = useState(me.role);
  function save() {
    localStorage.setItem(KEY, JSON.stringify({ name: name.trim(), role: role.trim() }));
    dispatchEvent(new Event(KEY));
    onClose();
  }
  return (
    <Sheet title="Profile" onClose={onClose}>
      <p className="dim">Your name is recorded on every payment you approve or reject.</p>
      <label className="label" htmlFor="me-name">Name</label>
      <input id="me-name" className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
      <label className="label" htmlFor="me-role">Role</label>
      <input id="me-role" className="field" value={role} onChange={(e) => setRole(e.target.value)} maxLength={60} />
      <button className="btn dark full" style={{ marginTop: 18 }} disabled={name.trim().length < 2} onClick={save}>Save</button>
    </Sheet>
  );
}

// ---------- the agent sheet: ask, watch the checks run, see the result ----------
const MARK = { ok: "tick", wait: "clock", stop: "close", off: "dash" };

// A run is started once, inside the click that asked for it, and never from an effect: React runs effects twice
// in development, and a second POST would be a second payment request.
type Job = { instruction: string; run: Promise<RunResult> };
const startRun = (instruction: string): Job => ({ instruction, run: api<RunResult>("/runs", { instruction }) });

function AgentSheet({ first, tick, onDone, onClose }: { first: Job | null; tick: number; onDone: () => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [job, setJob] = useState<Job | null>(first);
  const running = job?.instruction ?? null;
  const [result, setResult] = useState<RunResult | null>(null);
  const [shown, setShown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const bills = useApi<Bill[]>(first ? null : "/bills", tick);
  // Every line of the checklist is an audit entry from this run, so it shows what really happened.
  const steps = useMemo(() => (result ? result.trail.map(describeEvent).filter((s) => !s.quiet) : []), [result]);
  const done = !!result && shown >= steps.length;

  useEffect(() => {          // only listens for the answer; the request itself was sent by startRun
    if (!job) return;
    let live = true;
    job.run
      .then((r) => { onDone(); if (live) setResult(r); })          // the screens behind need the news even if this sheet was closed
      .catch((e: Error) => { if (live) { setError(e.message); setJob(null); } });
    return () => { live = false; };
  }, [job, onDone]);

  useEffect(() => {          // reveal the checks one at a time, the way they happened
    if (!result || shown >= steps.length) return;
    const t = setTimeout(() => setShown((n) => n + 1), 430);
    return () => clearTimeout(t);
  }, [result, shown, steps.length]);

  function start(instruction: string) {
    setError(null);
    setResult(null);
    setShown(0);
    setJob(startRun(instruction));
  }
  const picks = (bills.data ?? []).filter(payable).sort((a, b) => a.due_date.localeCompare(b.due_date)).slice(0, 4);

  return (
    <Sheet title="Ask the agent" onClose={onClose}>
      {!running && (
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim().length > 2) start(text.trim()); }}>
          <p className="dim">It can ask for a payment. It cannot approve one.</p>
          <label className="sr" htmlFor="ask">Instruction</label>
          <input id="ask" className="field" style={{ marginTop: 10 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="Pay BILL-0003" autoFocus />
          {picks.length > 0 && (
            <div className="picks">
              {picks.map((b) => <button type="button" key={b.id} onClick={() => start(`Pay ${b.id}`)}>{b.id} · {money(b.amount_pence, b.currency)}</button>)}
            </div>
          )}
          <button className="btn dark full" style={{ marginTop: 18 }} disabled={text.trim().length < 3}>Ask the agent</button>
          {error && <p className="note stop" role="alert">{error}</p>}
        </form>
      )}

      {running && (
        <>
          <p className="dim">“{running}”</p>
          <ol className="steps" aria-live="polite">
            {steps.slice(0, shown).map((s, i) => (
              <li key={i}>
                <span className={`mark ${s.tone === "ok" ? "" : s.tone}`}><Icon name={MARK[s.tone]} /></span>
                <div><b>{s.title}</b>{s.detail && <small>{s.detail}</small>}</div>
              </li>
            ))}
            {!done && <li><span className="mark busy" /><div><b>{result ? "Checking" : "The agent is working"}</b></div></li>}
          </ol>

          {done && result && (
            <>
              {result.payments.map((p) => {
                const s = STATUS[p.status] ?? { label: p.status, tone: "plain" };
                return (
                  <div key={p.id} className={`note ${s.tone}`}>
                    <b>{s.label}: {money(p.amount_pence, p.currency)}</b>
                    {p.payee_name ?? p.payee_id} · {p.bill_id}
                    {p.reasons.length > 0 && <ul>{mainReasons(p).map((r, i) => <li key={i}>{r.text}</li>)}</ul>}
                    <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <Link className="btn light small" href={`/payments/${p.id}`} onClick={onClose}>See every step</Link>
                      {p.status === "pending_approval" && <Link className="btn dark small" href="/approvals" onClick={onClose}>Review it</Link>}
                    </div>
                  </div>
                );
              })}
              {result.escalations.map((x, i) => (
                <div key={i} className="note wait"><b>Handed to a person</b>{x.summary}</div>
              ))}
              {result.payments.length === 0 && result.escalations.length === 0 && (
                <div className="note"><b>No payment was requested</b>{result.answer}</div>
              )}
              <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
                <button className="btn light full" onClick={() => { setJob(null); setResult(null); setText(""); }}>Ask again</button>
                <button className="btn dark full" onClick={onClose}>Done</button>
              </div>
            </>
          )}
        </>
      )}
    </Sheet>
  );
}
