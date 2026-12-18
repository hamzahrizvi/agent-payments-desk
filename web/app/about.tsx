"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, Payment } from "@/lib/desk";
import { Icon } from "./icons";
import { Sheet } from "./ui";

// Each stop names a page and the part of it to light up (a data-tour attribute). LATEST stands for the newest payment.
const LATEST = "latest";
type Stop = { href: string; at: string; title: string; text: string };
type Tour = { name: string; icon: string; about: string; stops: Stop[] };

const TOURS: Tour[] = [
  { name: "Around the desk", icon: "home", about: "What each screen is for", stops: [
    { href: "/", at: "balance", title: "Your money", text: "What is in the account, the bank it comes from, and the bills nobody has asked to pay yet." },
    { href: "/", at: "needs", title: "Needs approval", text: "Payments the rules would not let through on their own. They wait here for you." },
    { href: "/bills", at: "list", title: "Bills", text: "Every invoice that came in. Click one to compare its bank details with the ones on record." },
    { href: "/payments", at: "list", title: "Payments", text: "Everything that was asked for and how it ended: paid, waiting or stopped." },
    { href: "/approvals", at: "approval", title: "Approvals", text: "The one place a payment gets approved, and only a person can do it." },
    { href: "/suppliers", at: "list", title: "Suppliers", text: "Who can be paid, and whose name each account is held in. The name check is simulated. The agent can read this list but not change it." },
    { href: "/advanced", at: "rules", title: "Rules", text: "The checks every payment goes through. Hover or tap one for the detail." },
    { href: "/advanced", at: "connections", title: "Connections", text: "The AI model and the bank. Connect a bank and its live balance is read before each payment. Only a person can do that." },
  ] },
  { name: "Paying a bill", icon: "bill", about: "From invoice to paid", stops: [
    { href: "/bills", at: "row", title: "Pick a bill", text: "Open it or press Pay, and the agent starts on it." },
    { href: "/bills", at: "ask", title: "Or just ask", text: "Type it instead, such as “Pay BILL-0003”. The agent can ask for a payment. It has no way to approve one." },
    { href: LATEST, at: "steps", title: "Every check, in order", text: "The agent reads the bill and asks. A second agent reviews it. Then the rules decide." },
    { href: LATEST, at: "summary", title: "How it ended", text: "Paid, waiting for a person, or stopped. If a rule stepped in, the reason is here." },
    { href: "/advanced", at: "rules", title: "What decides", text: "Plain code, not AI. Red stops a payment and amber sends it to a person." },
  ] },
  { name: "Approving a payment", icon: "check", about: "When a person steps in", stops: [
    { href: "/", at: "nav-approvals", title: "Something needs you", text: "The number is how many things are waiting for a person." },
    { href: "/approvals", at: "approval", title: "Read the reasons", text: "Each line is a rule that wants a person to look. Below it: the usual amount, the account that will be paid and whose name it is in." },
    { href: "/approvals", at: "decide", title: "Decide", text: "Add a note, then reject, or hold the pay button down. New bank details always need a note. The stop rules run again before anything is paid." },
    { href: "/approvals", at: "me", title: "Your name goes on it", text: "Every decision is recorded with who made it. Above £2,000 a second, different person has to approve too. Click to change the name." },
    { href: "/advanced", at: "try", title: "Try a limit first", text: "Click the limit to see what a different one would have done to the requests already made. Nothing changes." },
    { href: "/advanced", at: "pause", title: "Stop everything", text: "Switch automatic payments off and every request waits for a person, however small." },
  ] },
  { name: "The paper trail", icon: "shield", about: "Proof of what happened", stops: [
    { href: LATEST, at: "steps", title: "Every step is kept", text: "Who did what, and when. Press a # number to see the raw record." },
    { href: "/audit", at: "list", title: "One log for everything", text: "Agents, rules, people and the bank all write to the same log." },
    { href: "/audit", at: "chain", title: "Tamper check", text: "Each entry is locked to the one before it, so changing an old one shows up here." },
    { href: "/evals", at: "runs", title: "Tested, misses included", text: "A real AI model, then an agent that obeys any invoice, with the rules on and off." },
    { href: "/monitor", at: "agents", title: "One switch per agent", text: "Switch one agent off and everything it asks for is stopped and logged. The other carries on." },
    { href: "/monitor", at: "people", title: "Is the approval real", text: "How often people overrule the reviewer, and how long they take. If everything gets approved, the step is a rubber stamp." },
    { href: "/advanced", at: "export", title: "Take it with you", text: "Export logs downloads the whole record as a zip." },
  ] },
];

/** The About sheet, then whichever walkthrough was picked. It only explains: nothing in here asks for a payment. */
export function About({ onClose }: { onClose: () => void }) {
  const [tour, setTour] = useState<Tour | null>(null);
  const router = useRouter();

  async function begin(t: Tour) {
    const newest = t.stops.some((s) => s.href === LATEST) ? (await api<Payment[]>("/payments").catch(() => []))[0] : undefined;
    const stops = t.stops.filter((s) => s.href !== LATEST || newest).map((s) => (s.href === LATEST ? { ...s, href: `/payments/${newest!.id}` } : s));
    router.push(stops[0].href);
    setTour({ ...t, stops });
  }

  if (tour) return <Walk tour={tour} onClose={onClose} />;
  return (
    <Sheet title="About" onClose={onClose}>
      <p className="dim" style={{ margin: "0 0 10px" }}>AI agents ask for payments here. Rules check each one, a person decides the rest, and every step is logged.</p>
      {TOURS.map((t, i) => (
        <button key={t.name} className="tr tour-pick" style={{ "--i": i } as React.CSSProperties} onClick={() => begin(t)}>
          <span className="badge"><Icon name={t.icon} /></span>
          <span className="mid"><b>{t.name}</b><small>{t.about}</small></span>
          <span className="dim" style={{ fontSize: 13 }}>{t.stops.length} stops</span>
          <Icon name="chevron" className="chev" />
        </button>
      ))}
    </Sheet>
  );
}

type Box = { left: number; top: number; width: number; height: number };
const GAP = 14, PAD = 6;

/** Where the card goes: beside the lit part if it fits, else below, else above. A part too tall for any of those is scrolled to its top, so the card takes the bottom. */
function place(b: Box, w: number, h: number, vw: number, vh: number) {
  const x = Math.max(GAP, Math.min(b.left, vw - w - GAP)), y = Math.max(GAP, Math.min(b.top, vh - h - GAP));
  const options = [[b.left + b.width + GAP, y], [b.left - GAP - w, y], [x, b.top + b.height + GAP], [x, b.top - GAP - h]];
  const fits = options.find(([l, t]) => l >= GAP && t >= GAP && l + w <= vw - GAP && t + h <= vh - GAP);
  const [left, top] = fits ?? [vw - w - GAP, vh - h - GAP];
  return { left, top };
}

function Walk({ tour, onClose }: { tour: Tour; onClose: () => void }) {
  const router = useRouter();
  const [n, setN] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [spot, setSpot] = useState({ left: GAP, top: GAP });
  const dialog = useRef<HTMLDialogElement>(null), card = useRef<HTMLDivElement>(null), next = useRef<HTMLButtonElement>(null);
  const stop = tour.stops[n], last = n === tour.stops.length - 1;

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();          // a modal dialog keeps the page behind it from being clicked mid-tour
  }, []);

  useEffect(() => {
    next.current?.focus();
    const since = Date.now();
    let found: Element | null = null, tall = 0, page = 0;
    // ponytail: looks again every 100 ms. The page may still be loading, and its rows move as data arrives.
    const t = setInterval(() => {
      if (location.pathname !== stop.href || !card.current) return;
      const seen = [...document.querySelectorAll(`[data-tour~="${stop.at}"]`)].find((e) => e.getClientRects().length);
      // Nothing to point at, for example no payment is waiting: light the page title and let the words do the work.
      const el = seen ?? (Date.now() - since > 1500 ? document.querySelector(".head") : null);
      if (!el) return;
      const height = el.getBoundingClientRect().height, whole = document.documentElement.scrollHeight;
      if (el !== found || Math.abs(height - tall) > 40 || whole !== page) {     // again when data arrives and it, or the page above it, has grown
        found = el;
        tall = height;
        page = whole;
        el.scrollIntoView({ block: height > innerHeight / 2 ? "start" : "center", inline: "nearest" });
      }
      const r = el.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = innerHeight;
      const left = Math.max(4, r.left - PAD), top = Math.max(4, r.top - PAD);
      const b = { left, top, width: Math.min(vw - 4, r.right + PAD) - left, height: Math.min(vh - 4, r.bottom + PAD) - top };
      const s = place(b, card.current.offsetWidth, card.current.offsetHeight, vw, vh);
      setBox((o) => (o && o.left === b.left && o.top === b.top && o.width === b.width && o.height === b.height ? o : b));
      setSpot((o) => (o.left === s.left && o.top === s.top ? o : s));
    }, 100);
    return () => clearInterval(t);
  }, [stop]);

  function go(to: number) {
    if (to < 0) return;
    if (to >= tour.stops.length) return dialog.current?.close();
    if (tour.stops[to].href !== stop.href) router.push(tour.stops[to].href);
    setN(to);
  }

  return (
    <dialog ref={dialog} className="tour" onClose={onClose} aria-labelledby="tour-title" aria-describedby="tour-text"
      onKeyDown={(e) => { if (e.key === "ArrowRight") go(Math.min(n + 1, tour.stops.length - 1)); if (e.key === "ArrowLeft") go(n - 1); }}>
      {box && <div className="spot" style={box} />}
      <div ref={card} className="tour-card" style={{ ...spot, visibility: box ? "visible" : "hidden" }}>
        <div className="tour-top"><span>{tour.name}</span><button onClick={() => dialog.current?.close()} aria-label="Close the tour"><Icon name="close" /></button></div>
        <div aria-live="polite"><b id="tour-title">{stop.title}</b><p id="tour-text">{stop.text}</p></div>
        <div className="tour-foot">
          <span className="dots" role="img" aria-label={`Stop ${n + 1} of ${tour.stops.length}`}>{tour.stops.map((s, i) => <i key={i} className={i === n ? "on" : undefined} />)}</span>
          {n > 0 && <button className="btn light small" onClick={() => go(n - 1)}>Back</button>}
          <button ref={next} className="btn dark small" onClick={() => go(n + 1)}>{last ? "Done" : "Next"}</button>
        </div>
      </div>
    </dialog>
  );
}
