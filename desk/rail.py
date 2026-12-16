"""The payment rail. Simulated: it moves numbers in the desk's own SQLite ledger and nothing else.

A real rail (for example open banking payment initiation) would replace `send` and keep the same contract:
the same idempotency key must never move money twice.
"""
from __future__ import annotations

import hashlib
import sqlite3


class SimulatedRail:
    def send(self, con: sqlite3.Connection, p: sqlite3.Row) -> dict:
        """Returns {"ok": True, "ref"} or {"ok": False, "error"}. Does not commit; the caller owns the transaction."""
        ref = "SIM-" + hashlib.sha256(p["idempotency_key"].encode()).hexdigest()[:12].upper()
        if con.execute("SELECT 1 FROM payments WHERE rail_ref = ?", (ref,)).fetchone():
            return {"ok": True, "ref": ref, "replayed": True}   # same key seen before: report it, move nothing
        balance = con.execute("SELECT balance_pence FROM account WHERE id = 1").fetchone()[0]
        if balance < p["amount_pence"]:
            return {"ok": False, "error": "insufficient_funds"}
        con.execute("UPDATE account SET balance_pence = balance_pence - ? WHERE id = 1", (p["amount_pence"],))
        return {"ok": True, "ref": ref}
