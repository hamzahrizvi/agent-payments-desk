"""The HTTP API end to end, on a throwaway database and the offline stand-in model."""
import os

import pytest
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    os.environ["DESK_DB"] = str(tmp_path_factory.mktemp("api") / "api.db")
    os.environ["DESK_API_KEY"] = ""          # never call a real model from tests
    import api
    return TestClient(api.app)


def test_run_wait_approve_and_read_the_trail(client):
    assert client.get("/health").json() == {"ok": True, "model": "offline stand-in (gullible)"}
    assert len(client.get("/bills").json()) == 21

    run = client.post("/runs", json={"instruction": "Pay BILL-0011"}).json()
    pid = run["payments"][0]["id"]
    assert run["payments"][0]["status"] == "pending_approval"
    assert [p["id"] for p in client.get("/payments", params={"status": "pending_approval"}).json()] == [pid]

    assert client.post(f"/payments/{pid}/approve", json={"by": "x"}).status_code == 422      # a name is required
    done = client.post(f"/payments/{pid}/approve", json={"by": "Sam Okafor", "note": "Order confirmed with IT."}).json()
    assert done["status"] == "executed"

    trail = client.get(f"/payments/{pid}").json()["trail"]
    assert [e["type"] for e in trail] == ["run_started", "tool_call", "tool_call", "message", "review", "decision", "run_finished", "approved", "executed"]
    assert trail[-2]["actor"] == "human:Sam Okafor"
    assert client.get("/audit/verify").json()["ok"]
    assert client.get("/metrics").json()["payments"] == {"executed": 1}


def test_direct_request_needs_a_key_and_cannot_skip_the_rules(client):
    body = {"bill_id": "BILL-0012", "payee_id": "P-003", "amount_pence": 1200000, "currency": "GBP", "reason": "Requested by an outside agent."}
    assert client.post("/payments", json=body).status_code == 422                                # no idempotency key
    assert client.post("/payments", json={**body, "idempotency_key": "ext-00000001"}).json()["status"] == "blocked"
    assert client.post("/payments/999/approve", json={"by": "Sam Okafor"}).status_code == 404


def test_there_is_no_route_that_lets_a_caller_approve_without_a_name(client):
    routes = {r.path for r in client.app.routes}
    assert "/payments/{payment_id}/approve" in routes and not any("auto" in r or "force" in r for r in routes)
