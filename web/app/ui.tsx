"use client";

import { useEffect, useState } from "react";
import { api, Payment, STATUS } from "@/lib/desk";

/** Fetch a desk API path. Bump `refresh` to load it again. */
export function useApi<T>(path: string, refresh = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<T>(path)
      .then((d) => { if (live) { setData(d); setError(null); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [path, refresh]);
  return { data, error };
}

export function Chip({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, tone: "plain" };
  return <span className={`chip ${s.tone}`}>{s.label}</span>;
}

export function Problem({ error }: { error: string | null }) {
  return error ? <p className="problem" role="alert">{error}</p> : null;
}

/** Why the desk did what it did with one payment: the rules that fired and what the second reviewer said. */
export function Why({ p }: { p: Payment }) {
  return (
    <div className="why">
      {p.reasons.length > 0 && (
        <ul>
          {p.reasons.map((r, i) => (
            <li key={i}><span className={`dot ${r.outcome === "blocked" ? "stop" : "wait"}`} />{r.text}</li>
          ))}
        </ul>
      )}
      {p.reasons.length === 0 && p.decision === "auto_approve" && <p className="muted">Within every limit, so no person was needed.</p>}
      {p.review && (
        <p className="muted">
          Second reviewer: <b>{p.review.risk} risk</b>. {p.review.summary}
        </p>
      )}
      {p.decided_by && <p className="muted">Decided by {p.decided_by}{p.decision_note ? `: “${p.decision_note}”` : ""}</p>}
    </div>
  );
}
