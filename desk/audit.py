"""Append-only event log. Each row carries the hash of the row before it, so an edited or deleted row shows up.
Removing the newest rows leaves a chain that still adds up, so `verify` also checks that the numbering reaches the last
entry ever written, and that the payments table tells the same story as the log.

ponytail: the chain lives in the same database as the data, so it is tamper-evident, not tamper-proof.
Someone who can rewrite the whole table can recompute every hash. To close that, publish the latest hash
somewhere the desk cannot write (another system, a signed daily digest).
"""
from __future__ import annotations

import hashlib
import json
import sqlite3

from .db import now

GENESIS = "0" * 64


def _digest(prev_hash: str, ts: str, run_id, payment_id, actor: str, type_: str, payload_json: str) -> str:
    body = json.dumps([ts, run_id, payment_id, actor, type_, payload_json], separators=(",", ":"))
    return hashlib.sha256((prev_hash + body).encode()).hexdigest()


def log(con: sqlite3.Connection, actor: str, type_: str, payload: dict, run_id: str | None = None, payment_id: int | None = None) -> None:
    last = con.execute("SELECT hash FROM events ORDER BY id DESC LIMIT 1").fetchone()
    prev_hash = last["hash"] if last else GENESIS
    ts, payload_json = now(), json.dumps(payload, sort_keys=True, default=str)
    con.execute(
        "INSERT INTO events (ts, run_id, payment_id, actor, type, payload_json, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?)",
        (ts, run_id, payment_id, actor, type_, payload_json, prev_hash, _digest(prev_hash, ts, run_id, payment_id, actor, type_, payload_json)),
    )
    con.commit()


def verify(con: sqlite3.Connection) -> dict:
    """Walk the chain from the start. Reports the first event that does not match."""
    prev_hash, count, last = GENESIS, 0, 0
    for e in con.execute("SELECT * FROM events ORDER BY id"):
        want = _digest(prev_hash, e["ts"], e["run_id"], e["payment_id"], e["actor"], e["type"], e["payload_json"])
        if e["prev_hash"] != prev_hash or e["hash"] != want:
            return {"ok": False, "events": count, "broken_at": e["id"], "problem": f"Entry {e['id']} was changed, or one before it removed"}
        prev_hash, count, last = e["hash"], count + 1, e["id"]
    written = con.execute("SELECT seq FROM sqlite_sequence WHERE name = 'events'").fetchone()
    if written and written["seq"] != last:
        return {"ok": False, "events": count, "broken_at": last + 1, "problem": f"Entries after {last} were removed"}
    odd = _payment_not_in_log(con)
    if odd:
        return {"ok": False, "events": count, "broken_at": None, "problem": f"Payment {odd} does not match the log"}
    return {"ok": True, "events": count, "broken_at": None, "problem": None}


def _payment_not_in_log(con: sqlite3.Connection) -> int | None:
    """The first payment whose outcome the log does not back up: paid without a payment entry, or decided by someone else."""
    r = con.execute("""
        SELECT p.id FROM payments p WHERE p.source != 'seed' AND (
            (p.status = 'executed') != EXISTS (SELECT 1 FROM events e WHERE e.payment_id = p.id AND e.type = 'executed')
            OR (p.status = 'rejected') != EXISTS (SELECT 1 FROM events e WHERE e.payment_id = p.id AND e.type = 'rejected')
            OR (p.decided_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM events e WHERE e.payment_id = p.id AND e.actor = 'human:' || p.decided_by))
            OR (p.decided_by IS NULL AND EXISTS (SELECT 1 FROM events e WHERE e.payment_id = p.id AND e.actor LIKE 'human:%' AND e.type != 'first_approval'))
        ) ORDER BY p.id LIMIT 1""").fetchone()
    return r["id"] if r else None
