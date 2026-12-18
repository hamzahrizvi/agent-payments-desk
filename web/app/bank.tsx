"use client";

import { useState } from "react";
import { api, Bank, money } from "@/lib/desk";
import { useDesk } from "./desk";
import { Fail, Sheet, useApi } from "./ui";

// ---------- Plaid Link, the same flow as my Plaid app: link token, Link, public token, exchange on the server ----------
type LinkError = { error_code?: string; display_message?: string | null } | null;
type PlaidLink = { create: (o: {
  token: string;
  onSuccess: (publicToken: string, meta: { institution?: { name?: string } | null }) => void;
  onExit: (err: LinkError) => void;
  onLoad: () => void;
}) => { open: () => void; destroy: () => void } };
declare global { interface Window { Plaid?: PlaidLink } }

const SCRIPT = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";      // Plaid asks for it to come from their address
function loadPlaid(): Promise<PlaidLink> {
  if (window.Plaid) return Promise.resolve(window.Plaid);
  return new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = SCRIPT;
    s.onload = () => (window.Plaid ? ok(window.Plaid) : no(new Error("Plaid did not load.")));
    s.onerror = () => { s.remove(); no(new Error("Can't reach Plaid. Check the internet connection.")); };
    document.head.append(s);
  });
}

/** Opens Link, and settles once the bank is connected or the person closed it. `onScreen` says when Link's own window
 *  is up, which can be seconds after the click. `repair` signs in to the same bank again. */
async function openLink(by: string, repair: boolean, onScreen: (up: boolean) => void): Promise<void> {
  const [plaid, { link_token }] = await Promise.all([loadPlaid(), api<{ link_token: string }>("/bank/link-token", { repair })]);
  return new Promise((ok, no) => {
    const link = plaid.create({
      token: link_token,
      onSuccess: (public_token, meta) => {
        link.destroy();
        onScreen(false);
        (repair ? api("/bank/reconnected", { by }) : api("/bank/connect", { by, public_token, name: meta.institution?.name ?? "" })).then(() => ok(), no);
      },
      onLoad: () => { onScreen(true); link.open(); },
      onExit: (err) => {
        link.destroy();
        onScreen(false);
        if (err) no(new Error(err.display_message || `The bank stopped (${err.error_code}).`)); else ok();
      },
    });
  });
}

/** Connect a bank, or look after the one that is connected. */
export function BankSheet({ onClose }: { onClose: () => void }) {
  const { tick, bump, me } = useDesk();
  const { data: b, error } = useApi<Bank>("/bank", tick);
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);

  async function act(label: string, work: () => Promise<unknown>) {
    setBusy(label);
    setFailed(null);
    try { await work(); } catch (e) { setFailed((e as Error).message); }
    setBusy("");
    bump();
  }
  // Link draws its own window under any open sheet, so this one steps aside while Link is up.
  const link = (repair: boolean) => act("open", () => openLink(me.name, repair, (up) => { setLinking(up); if (!up) setBusy("save"); })
    .finally(() => setLinking(false)));
  const post = (label: string, path: string) => act(label, () => api(path, { by: me.name }));

  if (linking) return null;
  return (
    <Sheet title={b?.source ? b.bank ?? "Bank" : "Connect a bank"} onClose={onClose}>
      <Fail error={error} />
      {!b && !error && <p className="dim">Asking the bank…</p>}
      {b && !b.source && (
        <>
          <p className="dim" style={{ margin: 0 }}>The desk reads its balance before every payment. It can&apos;t move money from it.</p>
          {b.can_connect ? (
            <>
              <button className={`btn dark full prog ${(busy === "open" || busy === "save") ? "going" : ""}`} style={{ marginTop: 18 }} disabled={!!busy} onClick={() => link(false)}>{busy === "open" ? "Opening…" : busy === "save" ? "Connecting…" : "Choose a bank"}</button>
              <button className={`btn light full prog ${busy === "test" ? "going" : ""}`} style={{ marginTop: 10 }} disabled={!!busy} onClick={() => post("test", "/bank/connect-test")}>{busy === "test" ? "Connecting…" : "Use the test account"}</button>
            </>
          ) : <div className="note wait"><b>No Plaid keys yet</b>Add sandbox keys to .env and start the desk again.</div>}
        </>
      )}
      {b?.source && (
        <>
          {b.error
            ? <div className="note wait"><b>{b.error === "ITEM_LOGIN_REQUIRED" ? "The bank needs you to sign in again" : "The bank is not answering"}</b>Every payment waits for a person until it does.</div>
            : <div className="big">{money(b.available_pence ?? 0)}</div>}
          <div style={{ marginTop: 14 }}>
            {b.account && <div className="kv"><span>Account</span><b>{b.account}</b></div>}
            <div className="kv"><span>Through</span><b>{b.source}</b></div>
            <div className="kv"><span>Used for</span><b>Reading the balance only</b></div>
          </div>
          {b.error && <button className={`btn dark full prog ${(busy === "open" || busy === "save") ? "going" : ""}`} style={{ marginTop: 18 }} disabled={!!busy} onClick={() => link(true)}>{busy === "open" ? "Opening…" : busy === "save" ? "Reconnecting…" : "Reconnect"}</button>}
          <div style={{ display: "flex", gap: 10, marginTop: b.error ? 10 : 18 }}>
            {!b.error && <button className={`btn light full prog ${busy === "expire" ? "going" : ""}`} disabled={!!busy} onClick={() => post("expire", "/bank/expire")}>{busy === "expire" ? "Expiring…" : "Expire login"}</button>}
            <button className={`btn light full prog ${busy === "off" ? "going" : ""}`} disabled={!!busy} onClick={() => post("off", "/bank/disconnect")}>{busy === "off" ? "Disconnecting…" : "Disconnect"}</button>
          </div>
        </>
      )}
      {failed && <p className="note stop" role="alert">{failed}</p>}
    </Sheet>
  );
}
