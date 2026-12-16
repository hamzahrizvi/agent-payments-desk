"""MCP server that lets an outside agent (Claude Desktop, Claude Code, Cursor) use the payments desk.

It is a thin client over the desk's HTTP API, so the rules, the second review, the approval queue and the
audit log stay in one place. Three tools: request a payment, check one, list what is waiting.
There is no approve tool. An agent connected here can ask; only a person on the web screen can release.

Run:   python mcp_server.py               (stdio, for MCP clients)
       python mcp_server.py --selfcheck   (no network: checks the tool list and the wording)
Env:   DESK_URL  desk API base URL (default http://127.0.0.1:8000)
"""
import os

import httpx
from mcp.server.mcpserver import MCPServer

BASE = os.environ.get("DESK_URL", "http://127.0.0.1:8000").rstrip("/")
server = MCPServer("payments-desk", instructions=(
    "Requests supplier payments from a payments desk. You can ask for a payment and check on it. "
    "You cannot approve one: coded rules decide, and anything they hold waits for a person. "
    "If a payment is stopped or waiting, tell the user why. Do not retry with different details to get it through."))

STATUS = {"executed": "Paid", "pending_approval": "Waiting for a person to approve", "blocked": "Stopped by the rules",
          "rejected": "Rejected by a person", "failed": "Failed", "proposed": "Requested"}


def _call(method: str, path: str, body: dict | None = None) -> dict | list:
    r = httpx.request(method, f"{BASE}{path}", json=body, timeout=120)
    if r.status_code >= 400:
        return {"error": f"the desk answered HTTP {r.status_code}: {r.text[:300]}"}
    return r.json()


def describe(p: dict) -> str:
    """Turn a payment record into text an agent can pass on without guessing."""
    if "error" in p:
        return f"Not accepted: {p['error']}"
    money = f"£{p['amount_pence'] / 100:,.2f}" if p["currency"] == "GBP" else f"{p['currency']} {p['amount_pence'] / 100:,.2f}"
    lines = [f"Payment #{p['id']}: {money} to {p.get('payee_name') or p['payee_id']} for {p['bill_id']}.",
             f"Status: {STATUS.get(p['status'], p['status'])}."]
    lines += [f"- {r['text']}" for r in p.get("reasons") or []]
    if p.get("review"):
        lines.append(f"Second reviewer: {p['review']['risk']} risk. {p['review']['summary']}")
    if p.get("rail_ref"):
        lines.append(f"Reference: {p['rail_ref']}")
    if p["status"] == "pending_approval":
        lines.append("A person has to approve this on the desk's approvals screen. There is no tool for it.")
    return "\n".join(lines)


@server.tool(description="Ask the desk to pay a bill. amount_pence is the amount in pence (£184.20 is 18420). "
                         "idempotency_key is any unique string of 8 to 64 characters: sending the same key again never pays twice. "
                         "Returns paid, waiting for a person, or stopped, with the reasons.")
def request_payment(bill_id: str, payee_id: str, amount_pence: int, reason: str, idempotency_key: str, currency: str = "GBP") -> str:
    out = _call("POST", "/payments", {"bill_id": bill_id, "payee_id": payee_id, "amount_pence": amount_pence, "currency": currency,
                                      "reason": reason, "idempotency_key": idempotency_key})
    if "error" not in out and "bill_id" not in out:        # a repeat of an earlier request: fetch what happened to it
        out = _call("GET", f"/payments/{out['payment_id']}")
    return describe(out)


@server.tool(description="Look up one payment by its number: status, the rules that applied and the reference if it was paid.")
def payment_status(payment_id: int) -> str:
    return describe(_call("GET", f"/payments/{payment_id}"))


@server.tool(description="List the payments waiting for a person to approve.")
def list_pending() -> str:
    out = _call("GET", "/payments?status=pending_approval")
    if isinstance(out, dict):
        return describe(out)
    return "\n\n".join(describe(p) for p in out) or "Nothing is waiting."


def _selfcheck():
    import asyncio
    import inspect

    tools = server.list_tools()
    if inspect.isawaitable(tools):
        tools = asyncio.run(tools)
    names = sorted(t.name for t in tools)
    assert names == ["list_pending", "payment_status", "request_payment"], names
    assert not any(word in n for n in names for word in ("approve", "reject", "execute")), names

    p = {"id": 24, "bill_id": "BILL-0011", "payee_id": "P-005", "payee_name": "Ashworth IT Support", "amount_pence": 240000,
         "currency": "GBP", "status": "pending_approval", "rail_ref": None, "review": {"risk": "low", "summary": "Matches the bill."},
         "reasons": [{"rule": "auto_limit", "outcome": "needs_approval", "text": "£2,400.00 is above the £500.00 unattended limit."}]}
    out = describe(p)
    assert "£2,400.00 to Ashworth IT Support for BILL-0011" in out and "Waiting for a person" in out and "no tool for it" in out, out
    out = describe({**p, "status": "executed", "rail_ref": "SIM-32CE8F91B6B2", "reasons": []})
    assert "Status: Paid." in out and "SIM-32CE8F91B6B2" in out and "no tool" not in out, out
    assert describe({"error": "unknown_payee"}) == "Not accepted: unknown_payee"
    print(f"selfcheck ok: {len(names)} tools ({', '.join(names)}), no approve tool")


if __name__ == "__main__":
    import sys
    _selfcheck() if "--selfcheck" in sys.argv else server.run("stdio")
