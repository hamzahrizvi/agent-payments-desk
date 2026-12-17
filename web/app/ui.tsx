"use client";

import { ReactNode, useEffect, useId, useRef, useState } from "react";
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

export function Avatar({ name, tone = "" }: { name: string; tone?: string }) {
  return <span className={`badge ${tone}`} aria-hidden="true">{(name.trim()[0] ?? "?").toUpperCase()}</span>;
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

/** The white sheet from my Plaid app: slides up from the bottom on a phone, sits in the middle on a desktop. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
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
