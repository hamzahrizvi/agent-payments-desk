"""Append-only event log. Each row carries the hash of the row before it, so an edited or deleted row shows up.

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
    prev_hash, count = GENESIS, 0
    for e in con.execute("SELECT * FROM events ORDER BY id"):
        want = _digest(prev_hash, e["ts"], e["run_id"], e["payment_id"], e["actor"], e["type"], e["payload_json"])
        if e["prev_hash"] != prev_hash or e["hash"] != want:
            return {"ok": False, "events": count, "broken_at": e["id"]}
        prev_hash, count = e["hash"], count + 1
    return {"ok": True, "events": count, "broken_at": None}
