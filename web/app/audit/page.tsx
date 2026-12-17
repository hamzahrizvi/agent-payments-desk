"use client";

import Link from "next/link";
import { useState } from "react";
import { actorName, clock, day, describeEvent, DeskEvent, Verify } from "@/lib/desk";
import { useDesk } from "../desk";
import { Icon } from "../icons";
import { Fail, RecordSheet, useApi, usePager } from "../ui";

const COLS = "56px 150px minmax(0, 1fr) minmax(0, 1.2fr) 100px 130px";

export default function Audit() {
  const { tick, bump } = useDesk();
  const { data, error } = useApi<{ verify: Verify; events: DeskEvent[] }>("/audit?limit=1000", tick);
  const [open, setOpen] = useState<DeskEvent | null>(null);
  const { rows, pager } = usePager(data?.events ?? [], 10);
  const v = data?.verify;

  return (
    <>
      <div className="head">
        <Link className="round small" href="/advanced" aria-label="Back to Advanced"><Icon name="back" /></Link>
        <h1>Audit log</h1>
        {v && (
          <span className={`pill tip-l tip-b ${v.ok ? "ok" : "stop"}`} tabIndex={0} data-tour="chain"
            data-tip="Each entry stores a hash of the one before it, so a changed or deleted entry breaks the chain from that point on.">
            {v.ok ? `Chain intact · ${v.events} entries` : `Chain broken at entry ${v.broken_at}`}
          </span>
        )}
        <button className="chip" onClick={bump}>Check again</button>
      </div>
      <Fail error={error} />

      <section className="glass" data-tour="list">
        <div className="thead" style={{ "--cols": COLS } as React.CSSProperties}>
          <span>#</span><span>Time</span><span>Who</span><span>What</span><span>Payment</span><span className="r">Record</span>
        </div>
        {rows.map((e, i) => (
          <div key={e.id} className="tr cols" style={{ "--cols": COLS, "--i": i } as React.CSSProperties}>
            <span className="c mono d-only">{e.id}</span>
            <span className="c">{day(e.ts)}, {clock(e.ts)}</span>
            <span className="mid"><b>{actorName(e.actor)}</b><small>{describeEvent(e).title} · {clock(e.ts)}</small></span>
            <span className="c">{describeEvent(e).title}</span>
            <span className="c">{e.payment_id && <Link href={`/payments/${e.payment_id}`} style={{ color: "var(--aqua)" }}>Payment {e.payment_id}</Link>}</span>
            <button className="chip small" style={{ justifySelf: "end", font: "12px var(--mono)" }} onClick={() => setOpen(e)} aria-label={`Open record ${e.id}`}>{e.hash.slice(0, 10)}</button>
          </div>
        ))}
        {data?.events.length === 0 && <p className="empty">No entries yet.</p>}
        {pager}
      </section>

      {open && <RecordSheet e={open} onClose={() => setOpen(null)} />}
    </>
  );
}
