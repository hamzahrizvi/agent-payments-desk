"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { ACTOR_ICON, actorName, ASKER, clock, day, describeEvent, DeskEvent, exact, money, Payment, STATUS } from "@/lib/desk";
import { useDesk } from "../../desk";
import { Icon } from "../../icons";
import { Fail, RecordSheet, useApi, Why } from "../../ui";

export default function Trail() {
  const { id } = useParams<{ id: string }>();
  const { tick } = useDesk();
  const { data: p, error } = useApi<Payment & { trail: DeskEvent[] }>(`/payments/${id}`, tick);
  const [open, setOpen] = useState<DeskEvent | null>(null);

  return (
    <>
      <div className="head">
        <Link className="round small" href="/payments" aria-label="Back to payments"><Icon name="back" /></Link>
        <div className="title">
          <h1>Payment {id}</h1>
          {p && <p className="sub">{STATUS[p.status]?.label ?? p.status} · {p.bill_id}</p>}
        </div>
      </div>
      <Fail error={error} />
      {p && (
        <div className="grid2 lean stack fit">
          <section className="glass" data-tour="summary">
            <div className="balance" style={{ fontSize: 40 }}>{money(p.amount_pence, p.currency)}</div>
            <p className="dim" style={{ margin: "0 0 12px" }}>{p.payee_name ?? p.payee_id}</p>
            <div className="kv"><span>Bill</span><b>{p.bill_id}</b></div>
            <div className="kv"><span>Asked by</span><b>{ASKER[p.source] ?? p.source}</b></div>
            <div className="kv"><span>Requested</span><b>{day(p.created_at)}, {clock(p.created_at)}</b></div>
            {p.decided_by && <div className="kv"><span>Decided by</span><b>{p.decided_by}</b></div>}
            {p.decision_note && <div className="kv"><span>Note</span><b>{p.decision_note}</b></div>}
            {p.rail_ref && <div className="kv"><span>Reference</span><b><code>{p.rail_ref}</code></b></div>}
            <Why p={p} />
            {p.status === "pending_approval" && <Link className="btn white full" style={{ marginTop: 16 }} href="/approvals">Review it</Link>}
          </section>

          <section className="glass" data-tour="steps">
            <h2>Every step</h2>
            <ol className="line">
              {p.trail.map((e, i) => {
                const s = describeEvent(e);
                return (
                  <li key={e.id} style={{ "--i": i } as React.CSSProperties}>
                    <span className={`badge ${s.tone === "ok" ? "" : s.tone}`} data-tip={actorName(e.actor)}><Icon name={ACTOR_ICON[e.actor.split(":")[0]] ?? "clock"} /></span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <b>{s.title}</b>
                      <small>{[s.detail, actorName(e.actor), exact(e.ts)].filter(Boolean).join(" · ")}</small>
                    </div>
                    <button className="chip small" style={{ alignSelf: "center", font: "12px var(--mono)" }} onClick={() => setOpen(e)} aria-label={`Open record ${e.id}`}>#{e.id}</button>
                  </li>
                );
              })}
            </ol>
          </section>
          {open && <RecordSheet e={open} onClose={() => setOpen(null)} />}
        </div>
      )}
    </>
  );
}
