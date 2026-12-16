"""HTTP API for the desk. Run: uvicorn api:app --port 8000

Agents come in through POST /runs (an instruction) or POST /payments (a direct request, used by the MCP server).
Approve and reject exist only here, for a person. No agent tool reaches them.
"""
import json
import os
import threading

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from desk import audit, policy
from desk.agents import run_desk, submit_direct
from desk.db import connect, reset, seed
from desk.model import from_env
from desk.schemas import ProposePaymentArgs
from desk.tools import Toolbox

app = FastAPI(title="Agent Payments Desk")
# The web screen runs on another local port. Only local origins may call the desk.
app.add_middleware(CORSMiddleware, allow_origin_regex=r"http://(localhost|127\.0\.0\.1)(:\d+)?", allow_methods=["GET", "POST"], allow_headers=["content-type"])
con = connect(os.environ.get("DESK_DB"))   # DESK_DB lets tests use a throwaway file
seed(con)
tb = Toolbox(con)
model = from_env()
# ponytail: one global lock around every write, so the audit chain can never fork. A run holds it while the
# model thinks. Move to per-run queueing if more than one person uses the desk at once.
lock = threading.Lock()


class RunIn(BaseModel):
    instruction: str = Field(min_length=3, max_length=1000)


class DecisionIn(BaseModel):
    by: str = Field(min_length=2, max_length=60)
    note: str = Field(default="", max_length=300)


class DirectIn(ProposePaymentArgs):
    idempotency_key: str = Field(min_length=8, max_length=64)   # required for outside callers


def _events(where: str, args: tuple, limit: int = 500) -> list[dict]:
    rows = con.execute(f"SELECT id, ts, run_id, payment_id, actor, type, payload_json, hash FROM events {where} ORDER BY id DESC LIMIT ?", (*args, limit)).fetchall()
    return [{**dict(r), "payload": json.loads(r["payload_json"])} for r in rows]


@app.get("/health")
def health():
    return {"ok": True, "model": model.name}


@app.get("/policy")
def get_policy():
    return {**policy.describe(tb.limits), "model": model.name}


@app.get("/bills")
def bills():
    rows = con.execute(
        "SELECT b.id, b.supplier_name, b.invoice_no, b.amount_pence, b.currency, b.due_date, b.status,"
        " (SELECT p.status FROM payments p WHERE p.bill_id = b.id ORDER BY p.id DESC LIMIT 1) AS last_payment_status"
        " FROM bills b ORDER BY b.id").fetchall()
    return [dict(r) for r in rows]


@app.get("/metrics")
def metrics():
    counts = {r["status"]: r["n"] for r in con.execute("SELECT status, COUNT(*) AS n FROM payments WHERE source != 'seed' GROUP BY status")}
    return {
        "balance_pence": con.execute("SELECT balance_pence FROM account").fetchone()[0],
        "payments": counts,
        "escalations": con.execute("SELECT COUNT(*) FROM events WHERE type = 'escalated'").fetchone()[0],
        "audit": audit.verify(con),
    }


@app.get("/payments")
def payments(status: str | None = None):
    ids = con.execute("SELECT id FROM payments WHERE source != 'seed' AND (? IS NULL OR status = ?) ORDER BY id DESC", (status, status)).fetchall()
    return [tb.payment(r["id"]) for r in ids]


@app.get("/payments/{payment_id}")
def payment(payment_id: int):
    p = tb.payment(payment_id)
    if not p:
        raise HTTPException(404, "payment not found")
    trail = _events("WHERE payment_id = ? OR (run_id IS NOT NULL AND run_id = ?)", (payment_id, p["run_id"]))
    return {**p, "trail": trail[::-1]}


@app.get("/escalations")
def escalations():
    return _events("WHERE type = 'escalated'", ())


@app.get("/audit")
def audit_log(limit: int = 200):
    return {"verify": audit.verify(con), "events": _events("", (), min(limit, 1000))}


@app.get("/audit/verify")
def audit_verify():
    return audit.verify(con)


@app.post("/runs")
def run(body: RunIn):
    with lock:
        return run_desk(body.instruction, model, tb)


@app.post("/payments")
def request_payment(body: DirectIn):
    with lock:
        return submit_direct(body.model_dump(), model, tb)


@app.post("/payments/{payment_id}/approve")
def approve(payment_id: int, body: DecisionIn):
    with lock:
        out = tb.approve(payment_id, body.by, body.note)
    if out.get("error"):
        raise HTTPException(404, out["error"])
    return out


@app.post("/payments/{payment_id}/reject")
def reject(payment_id: int, body: DecisionIn):
    with lock:
        out = tb.reject(payment_id, body.by, body.note)
    if out.get("error"):
        raise HTTPException(404, out["error"])
    return out


@app.post("/reset")
def reset_demo():
    """Wipe and reload the invented data. Demo only."""
    with lock:
        reset(con)
    return {"ok": True}
