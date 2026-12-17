"""The HTTP API end to end, on a throwaway database and the offline stand-in model."""
import os

import pytest
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    os.environ["DESK_DB"] = str(tmp_path_factory.mktemp("api") / "api.db")
    os.environ["DESK_API_KEY"] = ""          # never call a real model from tests
    os.environ["PLAID_CLIENT_ID"] = ""       # nor Plaid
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


def test_bill_detail_suppliers_and_log_export(client):
    import io
    import zipfile

    b = client.get("/bills/BILL-0008").json()
    assert (b["sort_code"], b["account_number"]) != (b["payee_sort_code"], b["payee_account_number"])   # the changed-bank invoice
    assert client.get("/bills/NOPE").status_code == 404
    suppliers = {s["id"]: s for s in client.get("/payees").json()}
    assert suppliers["P-006"]["paid_count"] == 0 and suppliers["P-007"]["active"] == 0
    z = zipfile.ZipFile(io.BytesIO(client.get("/export").content))
    assert sorted(z.namelist()) == ["audit_check.json", "audit_log.jsonl", "payments.json", "rules.json"]
    assert len(z.read("audit_log.jsonl").splitlines()) == client.get("/audit/verify").json()["events"]
    run = client.post("/runs", json={"instruction": "Pay BILL-0004"}).json()
    assert [e["type"] for e in run["trail"]][0] == "run_started" and run["trail"][-1]["type"] == "run_finished"


def test_parallel_reads_never_see_half_a_row(client):
    """Screens load several endpoints at once. One shared SQLite connection must not hand back empty rows."""
    from concurrent.futures import ThreadPoolExecutor
    client.post("/runs", json={"instruction": "Pay BILL-0002"})
    paths = ["/payments", "/metrics", "/bills", "/payees", "/escalations"]

    def hit(i):
        r = client.get(paths[i % len(paths)])
        return r.status_code, r.json()

    with ThreadPoolExecutor(16) as ex:
        out = list(ex.map(hit, range(300)))
    assert all(code == 200 for code, _ in out)
    assert not any(isinstance(body, list) and None in body for _, body in out)


def test_handed_over_items_can_be_closed_once(client):
    client.post("/runs", json={"instruction": "Pay the supplier we spoke about"})
    e = client.get("/escalations").json()[0]
    n = client.get("/metrics").json()["escalations"]
    assert client.post(f"/escalations/{e['id']}/close", json={"by": "Sam Okafor", "note": "Asked who they meant."}).json() == {"ok": True}
    assert client.get("/metrics").json()["escalations"] == n - 1
    assert client.post(f"/escalations/{e['id']}/close", json={"by": "Sam Okafor"}).status_code == 404


def test_changed_bank_details_without_a_note_is_refused_and_shows_the_evidence(client):
    pid = client.post("/runs", json={"instruction": "Pay BILL-0008"}).json()["payments"][0]["id"]
    ev = next(p for p in client.get("/payments?status=pending_approval").json() if p["id"] == pid)["evidence"]
    assert ev["account_number"] == "55120093" and ev["invoice_account_number"] == "83319921" and ev["n"] >= 2
    r = client.post(f"/payments/{pid}/approve", json={"by": "Sam Okafor"})
    assert r.status_code == 422 and "bank details" in r.json()["detail"]


def test_saved_eval_runs_are_served_as_written(client):
    runs = client.get("/evals").json()
    assert {(r["offline"], r["rules"]) for r in runs} >= {(True, True), (True, False), (False, True)}
    for r in runs:
        assert r["totals"]["cases"] == len(r["cases"]) and all(c["instruction"] for c in r["cases"])


def test_a_reset_is_the_first_line_of_the_new_log(client):           # last: it wipes the shared test data
    before = client.get("/audit/verify").json()["events"]
    client.post("/reset", json={"by": "Sam Okafor"})
    log = client.get("/audit").json()
    assert [e["type"] for e in log["events"]] == ["data_reset"] and log["events"][0]["payload"]["entries_removed"] == before
    assert log["verify"]["ok"]
