"use client";

import { ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { actorName, api, day, describeEvent, DeskEvent, exact, mainReasons, money, offlineReview, Payment, STATUS } from "@/lib/desk";
import { Icon } from "./icons";

/** Fetch a desk API path. It loads again whenever `tick` changes. Pass null to skip. */
export function useApi<T>(path: string | null, tick = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<T>(path)
      .then((d) => { if (live) { setData(d); setError(null); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [path, tick]);
  return { data, error };
}

export function Pill({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, tone: "plain" };
  return <span className={`pill ${s.tone}`}>{s.label}</span>;
}

/** A state as a small icon in a row. The words are on hover, and read out. */
export function State({ icon, tone, says }: { icon: string; tone: string; says: string }) {
  return <span className={`state tip-l ${tone}`} tabIndex={0} role="img" aria-label={says} data-tip={says}><Icon name={icon} /></span>;
}
export function StatusIcon({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, tone: "plain", icon: "clock" };
  return <State icon={s.icon} tone={s.tone} says={s.label} />;
}

// ponytail: the kind of business is guessed from words in its name. Give the supplier record a `kind` when names stop saying it.
const TRADES: [RegExp, string][] = [
  [/courier|freight|haulage|logistic|deliver/i, "truck"], [/\bIT\b|tech|software|comput/i, "computer"], [/clean/i, "clean"], [/cater|food|kitchen|bakery/i, "food"],
  [/energy|power|electric|\bgas\b/i, "bolt"], [/print/i, "print"], [/consult|legal|account|advis/i, "work"], [/office|suppl|stationer/i, "box"],
];
export function Avatar({ name, tone = "" }: { name: string; tone?: string }) {
  return <span className={`badge ${tone}`} aria-hidden="true"><Icon name={TRADES.find(([words]) => words.test(name))?.[1] ?? "store"} /></span>;
}

export function Fail({ error }: { error: string | null }) {
  return error ? <p className="err" role="alert">{error}</p> : null;
}

/** A money readout that counts to its value, and counts again when the value changes. */
export function Count({ pence, currency = "GBP" }: { pence: number; currency?: string }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const start = from.current, t0 = performance.now();
    const ms = matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 700;
    let raf = requestAnimationFrame(function step(t) {
      const k = Math.min(1, (t - t0) / ms);
      const now = Math.round(start + (pence - start) * (1 - Math.pow(1 - k, 3)));
      from.current = now;
      setShown(now);
      if (k < 1) raf = requestAnimationFrame(step);
    });
    // A tab in the background gets no animation frames. Money must never sit on a half-counted figure, so land it by timer too.
    const land = setTimeout(() => { from.current = pence; setShown(pence); }, ms + 150);
    return () => { cancelAnimationFrame(raf); clearTimeout(land); };
  }, [pence]);
  return <>{money(shown, currency)}</>;
}

// Where the last click or key press landed, so a sheet can grow out of the thing that opened it.
const tap = { x: 0, y: 0 };

/** One page-wide listener that remembers the last click, so a popup can grow from it. */
export function useMotion() {
  useEffect(() => {
    const click = (e: MouseEvent) => {
      const r = e.detail === 0 && e.target instanceof Element ? e.target.getBoundingClientRect() : null;      // a key press has no position of its own
      tap.x = r ? r.left + r.width / 2 : e.clientX;
      tap.y = r ? r.top + r.height / 2 : e.clientY;
    };
    document.addEventListener("click", click, true);
    return () => document.removeEventListener("click", click, true);
  }, []);
}

/** Point a dialog's opening animation at the last click. */
export function growFromTap(d: HTMLElement) {
  d.style.transformOrigin = `${tap.x - d.offsetLeft}px ${tap.y - d.offsetTop}px`;
}

/** The white sheet from my Plaid app: slides up from the bottom on a phone, grows out of the button that opened it on a desktop. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) { d.showModal(); growFromTap(d); }
  }, []);
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={id} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div className="sheet-head">
        <span />
        <b id={id}>{title}</b>
        <button onClick={() => ref.current?.close()} aria-label="Close"><Icon name="close" /></button>
      </div>
      <div className="sheet-body">{children}</div>
    </dialog>
  );
}

/** A button that only acts once it has been held down. Let go early and the fill drains back. Space or Enter held works too. */
export function Hold({ className = "", disabled, onDone, children }: { className?: string; disabled?: boolean; onDone: () => void; children: ReactNode }) {
  const [held, setDown] = useState(false);
  const down = held && !disabled;   // pointer events still reach a greyed-out button, and it must never fire
  return (
    <button className={`btn hold ${className} ${down ? "down" : ""}`} disabled={disabled}
      onPointerDown={() => setDown(true)} onPointerUp={() => setDown(false)} onPointerLeave={() => setDown(false)} onPointerCancel={() => setDown(false)} onBlur={() => setDown(false)}
      onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) setDown(true); }} onKeyUp={() => setDown(false)}
      onContextMenu={(e) => e.preventDefault()}
      onTransitionEnd={(e) => { if (down && e.target instanceof HTMLElement && e.target.tagName === "I") { setDown(false); onDone(); } }}>
      <i aria-hidden="true" /><span>{children}</span>
    </button>
  );
}

/** An on/off switch. The knob stretches as it slides and lands round. */
/** Flips the moment it is clicked; goes back if the server answers otherwise. */
export function Switch({ on, label, tip, disabled, onChange, tour }: { on: boolean; label: string; tip?: string; disabled?: boolean; onChange: (on: boolean) => void; tour?: string }) {
  const [want, setWant] = useState<boolean | null>(null), [seen, setSeen] = useState(on);
  if (seen !== on) { setSeen(on); setWant(null); }
  const shown = want ?? on;
  return (
    <button role="switch" aria-checked={shown} aria-label={label} data-tip={tip} data-tour={tour} disabled={disabled} className="switch tip-l"
      onClick={() => { setWant(!shown); onChange(!shown); }}><i /></button>
  );
}

/** The highlight behind the chosen tab slides to it: the front edge goes first and the back catches up.
 *  Put the returned ref on the row, give the row an `<i className="glide" />`, and mark the chosen child `.on`. */
export function useGlide<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const place = useCallback(() => {
    const box = ref.current, on = box?.querySelector<HTMLElement>(":scope > .on");
    if (!box) return;
    box.classList.toggle("gliding", !!on);
    if (!on) return;
    const at = on.offsetTop * 10000 + on.offsetLeft;
    if (Number(box.dataset.at) !== at) box.dataset.dir = at < Number(box.dataset.at ?? 0) ? "back" : "fwd";
    box.dataset.at = String(at);
    for (const [k, v] of [["t", on.offsetTop], ["l", on.offsetLeft], ["r", box.clientWidth - on.offsetLeft - on.offsetWidth], ["b", box.clientHeight - on.offsetTop - on.offsetHeight]] as const)
      box.style.setProperty(`--g${k}`, `${v}px`);
  }, []);
  useEffect(place);                                   // after every render: the chosen tab, or its width, may have changed
  useEffect(() => {
    const ro = new ResizeObserver(place);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, [place]);
  return ref;
}

/** Why the desk did what it did with one payment: the rules that fired and the second review. */
export function Why({ p }: { p: Payment }) {
  return (
    <>
      {p.reasons.length > 0 && (
        <ul className="why">{mainReasons(p).map((r, i) => <li key={i} className={r.outcome}>{r.text}</li>)}</ul>
      )}
      {p.review && !mainReasons(p).some((r) => r.rule === "review") && (
        <p className="dim" style={{ margin: "8px 0 0", fontSize: 14 }}>
          Second review:{" "}
          {offlineReview(p.review)
            ? <span data-tip="No AI model is connected, so the rules decided on their own." tabIndex={0} style={{ textDecoration: "underline dotted" }}>offline</span>
            : <><b style={{ color: "inherit" }}>{p.review.risk} risk</b>. {p.review.summary}</>}
        </p>
      )}
    </>
  );
}

/** Show a list a screenful at a time, so no page needs a long scroll. */
export function usePager<T>(items: T[], size = 8) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(items.length / size));
  const p = Math.min(page, pages - 1);
  const pager = items.length > size ? (
    <div className="pager">
      {p * size + 1} to {Math.min(items.length, (p + 1) * size)} of {items.length}
      <button className="round small" onClick={() => setPage(p - 1)} disabled={p === 0} aria-label="Previous page"><Icon name="back" /></button>
      <button className="round small" onClick={() => setPage(p + 1)} disabled={p >= pages - 1} aria-label="Next page"><Icon name="chevron" /></button>
    </div>
  ) : null;
  return { rows: items.slice(p * size, (p + 1) * size), pager, first: () => setPage(0) };
}

/** One audit entry in full: who, what, when, its hash and the raw record. Opens only when asked for. */
export function RecordSheet({ e, onClose }: { e: DeskEvent; onClose: () => void }) {
  return (
    <Sheet title={`Record ${e.id}`} onClose={onClose}>
      <div className="kv"><span>Who</span><b>{actorName(e.actor)}</b></div>
      <div className="kv"><span>What</span><b>{describeEvent(e).title}</b></div>
      <div className="kv"><span>When</span><b>{day(e.ts)}, {exact(e.ts)}</b></div>
      {e.payload.ms !== undefined && <div className="kv"><span>Took</span><b>{(Number(e.payload.ms) / 1000).toFixed(1)} s · {Number(e.payload.tokens).toLocaleString("en-GB")} tokens</b></div>}
      {typeof e.payload.prompt === "string" && <div className="kv"><span>Model and prompt</span><b>{String(e.payload.model)} · <code>{e.payload.prompt}</code></b></div>}
      <div className="kv"><span>Hash</span><b><code>{e.hash}</code></b></div>
      <pre>{JSON.stringify(e.payload, null, 1)}</pre>
    </Sheet>
  );
}
