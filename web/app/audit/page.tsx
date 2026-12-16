"use client";

import Link from "next/link";
import { useState } from "react";
import { DeskEvent, Verify, when } from "@/lib/desk";
import { Problem, useApi } from "../ui";

export default function Audit() {
  const [refresh, setRefresh] = useState(0);
  const { data, error } = useApi<{ verify: Verify; events: DeskEvent[] }>("/audit?limit=300", refresh);

  return (
    <>
      <h1>Audit log</h1>
      <p className="lede">
        Every step by an agent, the rules, a person or the payment rail. Each entry stores a hash of the entry before it, so a
        changed or deleted entry breaks the chain from that point on.
      </p>
      <Problem error={error} />
      {data && (
        <p className={data.verify.ok ? "verified" : "verified bad"} role="status">
          {data.verify.ok
            ? `Chain intact. All ${data.verify.events} entries check out.`
            : `Chain broken at event ${data.verify.broken_at}. The ${data.verify.events} entries before it check out.`}
        </p>
      )}
      <p><button className="quiet small" onClick={() => setRefresh((n) => n + 1)}>Check again</button></p>
      <div className="scroll"><table>
        <thead><tr><th>#</th><th>Time</th><th>Who</th><th>What</th><th>Payment</th><th>Record</th></tr></thead>
        <tbody>
          {data?.events.map((e) => (
            <tr key={e.id}>
              <td>{e.id}</td>
              <td style={{ whiteSpace: "nowrap" }}>{when(e.ts)}</td>
              <td>{e.actor.replace("human:", "person: ")}</td>
              <td>{e.type.replaceAll("_", " ")}</td>
              <td>{e.payment_id ? <Link href={`/payments/${e.payment_id}`}>#{e.payment_id}</Link> : ""}</td>
              <td>
                <details>
                  <summary><code>{e.hash.slice(0, 12)}</code></summary>
                  <pre>{JSON.stringify(e.payload, null, 1)}</pre>
                </details>
              </td>
            </tr>
          ))}
          {data?.events.length === 0 && <tr><td colSpan={6} className="muted">No events yet.</td></tr>}
        </tbody>
      </table></div>
    </>
  );
}
