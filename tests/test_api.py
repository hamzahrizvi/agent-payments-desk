"""The HTTP API end to end, on a throwaway database and the offline stand-in model."""
import json
import os

import pytest
from fastapi.testclient import TestClient

from desk.bank import PlaidSandbox
from test_bank import FakePlaid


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
    one = client.post(f"/payments/{pid}/approve", json={"by": "Priya Nair", "note": "Order confirmed with IT."}).json()
    assert one["status"] == "pending_approval" and one["first_approved_by"] == "Priya Nair"      # £2,400 takes two people
    assert client.post(f"/payments/{pid}/approve", json={"by": "Priya Nair"}).status_code == 409
    done = client.post(f"/payments/{pid}/approve", json={"by": "Sam Okafor"}).json()
    assert done["status"] == "executed"

    trail = client.get(f"/payments/{pid}").json()["trail"]
    assert [e["type"] for e in trail] == ["run_started", "tool_call", "tool_call", "message", "review", "decision", "run_finished", "first_approval", "approved", "executed"]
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


def test_other_sites_and_blank_names_are_refused(client):
    evil = {"origin": "https://evil.example"}
    assert client.post("/reset", json={"by": "Sam Okafor"}, headers=evil).status_code == 403
    assert client.get("/payments", headers={"host": "evil.example"}).status_code == 400
    assert client.post("/reset").status_code == 422 and client.post("/pause", json={"on": True, "by": "   "}).status_code == 422
    assert client.get("/health", headers={"origin": "http://localhost:3000"}).status_code == 200


def test_a_payment_page_leaves_out_the_other_payments_of_the_same_request(client):
    run = client.post("/runs", json={"instruction": "Pay BILL-0006 and BILL-0012"}).json()
    paid = next(p for p in run["payments"] if p["bill_id"] == "BILL-0006")
    trail = client.get(f"/payments/{paid['id']}").json()["trail"]
    assert "BILL-0012" not in str([e["payload"].get("args") for e in trail]) and {e["payment_id"] for e in trail} == {paid["id"], None}


def test_pausing_works_while_an_agent_is_thinking(client):
    """The desk is unlocked while a model thinks, so a pause lands mid-run and the payment waits for a person."""
    import threading

    import api
    thinking, carry_on, inner = threading.Event(), threading.Event(), api.model._inner

    class Slow:
        def next_turn(self, *args, **kwargs):
            if kwargs.get("force_tool"):
                thinking.set()
                assert carry_on.wait(10)
            return inner.next_turn(*args, **kwargs)

    out, api.model._inner = {}, Slow()
    try:
        t = threading.Thread(target=lambda: out.update(client.post("/runs", json={"instruction": "Pay BILL-0003"}).json()))
        t.start()
        assert thinking.wait(10)
        assert client.post("/pause", json={"on": True, "by": "Sam Okafor"}).json()["on"]        # would hang if the run held the lock
        assert client.post("/reset", json={"by": "Sam Okafor"}).status_code == 409
        carry_on.set()
        t.join(10)
    finally:
        carry_on.set()
        api.model._inner = inner
    assert out["payments"][0]["status"] == "pending_approval"
    assert client.get("/audit/verify").json()["ok"]


def test_a_reset_is_the_first_line_of_the_new_log(client):           # last: it wipes the shared test data
    before = client.get("/audit/verify").json()["events"]
    client.post("/reset", json={"by": "Sam Okafor"})
    log = client.get("/audit").json()
    assert [e["type"] for e in log["events"]][-2:] == ["paused", "data_reset"]         # still paused from the test above, so it stays paused
    assert log["events"][-1]["payload"]["entries_removed"] == before
    assert log["verify"]["ok"]


def test_a_person_connects_expires_and_disconnects_over_http_and_it_is_logged(client, monkeypatch):
    import api
    plaid = FakePlaid()
    monkeypatch.setattr(api.tb, "bank", PlaidSandbox("client-secret-1", "key-secret-1", post=plaid))
    assert client.get("/bank").json() == {"source": None, "can_connect": True}
    assert client.post("/bank/expire", json={"by": "Sam Okafor"}).status_code == 502          # nothing connected yet
    assert client.post("/bank/link-token", json={}).json() == {"link_token": "link-1"}
    assert client.post("/bank/connect", json={"by": "Sam Okafor", "public_token": "public-sandbox-1", "name": "Royal Bank of Plaid"}).json() == {"ok": True}
    assert client.get("/metrics").json()["bank"] == "Royal Bank of Plaid" and client.get("/bank").json()["available_pence"] == 2500000
    assert client.post("/bank/expire", json={"by": "Sam Okafor"}).status_code == 200
    plaid.fail = "ITEM_LOGIN_REQUIRED"
    assert client.post("/bank/reconnected", json={"by": "Sam Okafor"}).status_code == 502     # the bank does not agree yet
    plaid.fail = None
    assert client.post("/bank/reconnected", json={"by": "Sam Okafor"}).status_code == 200
    assert client.post("/bank/disconnect", json={"by": "Sam Okafor"}).status_code == 200
    log = client.get("/audit").json()
    assert [e["type"] for e in log["events"]][:4] == ["bank_disconnected", "bank_reconnected", "bank_expired", "bank_connected"]
    assert "secret" not in json.dumps(log) and "public-sandbox" not in json.dumps(log)


def test_a_reset_leaves_payments_to_approve_and_bills_to_ask_for(client):
    client.post("/pause", json={"on": False, "by": "Sam Okafor"})          # a test above left it paused, and a reset keeps that
    assert client.post("/reset", json={"by": "Sam Okafor"}).json() == {"ok": True, "waiting": 3}
    waiting = client.get("/payments").json()
    assert {(p["bill_id"], p["status"]) for p in waiting} == {(b, "pending_approval") for b in ("BILL-0008", "BILL-0011", "BILL-0017")}
    assert client.get("/audit/verify").json()["ok"]
    paid = client.post("/runs", json={"instruction": "Pay BILL-0001"}).json()["payments"][0]
    held = client.post("/runs", json={"instruction": "Pay BILL-0013"}).json()["payments"][0]
    assert (paid["status"], held["status"]) == ("executed", "pending_approval")
    big = next(p for p in waiting if p["bill_id"] == "BILL-0011")
    assert client.post(f"/payments/{big['id']}/approve", json={"by": "Sam Okafor"}).json()["first_approved_by"] == "Sam Okafor"
    assert client.post(f"/payments/{big['id']}/approve", json={"by": "Priya Nair"}).json()["status"] == "executed"


def test_monitoring_is_worked_out_from_the_log_and_an_agent_can_be_switched_off(client):
    client.post("/pause", json={"on": False, "by": "Sam Okafor"})
    client.post("/reset", json={"by": "Sam Okafor"})
    client.post("/runs", json={"instruction": "Pay BILL-0001"})
    small = next(p for p in client.get("/payments", params={"status": "pending_approval"}).json() if p["bill_id"] == "BILL-0017")
    client.post(f"/payments/{small['id']}/reject", json={"by": "Sam Okafor"})
    m = client.get("/monitor").json()
    assert (m["requests"], m["alone"], m["held"], m["stopped"]) == (4, 1, 3, 0)
    assert m["people"]["rejected"] == 1 and m["people"]["median_seconds"] is not None and m["audit"]["ok"]
    assert [a["id"] for a in m["agents"]] == ["requester", "reviewer", "external_agent"]
    assert m["agents"][2]["requests"] == 3 and m["agents"][0]["requests"] == 1

    assert client.post("/agents/reviewer", json={"on": False, "by": "Sam Okafor"}).status_code == 422       # only the two that can ask
    assert client.post("/agents/requester", json={"on": False, "by": "Sam Okafor"}).json() == {"requester": "Sam Okafor"}
    run = client.post("/runs", json={"instruction": "Pay BILL-0004"}).json()
    assert run["payments"][0]["status"] == "blocked"
    assert client.get("/monitor").json()["agents"][0]["off_by"] == "Sam Okafor"
    client.post("/reset", json={"by": "Sam Okafor"})                   # a reset does not switch it back on
    assert client.get("/monitor").json()["agents"][0]["off_by"] == "Sam Okafor"
    client.post("/agents/requester", json={"on": True, "by": "Sam Okafor"})


def test_trying_a_limit_replays_past_requests_and_changes_nothing(client):
    client.post("/reset", json={"by": "Sam Okafor"})
    client.post("/runs", json={"instruction": "Pay BILL-0001"})                                # £184.20, paid with no person
    before = client.get("/audit/verify").json()["events"]
    same = client.get("/policy/what-if", params={"auto_limit_pence": 50000}).json()
    assert (same["requests"], same["alone_now"], same["alone_then"], same["would_wait"], same["would_go"]) == (4, 1, 1, [], [])
    lower = client.get("/policy/what-if", params={"auto_limit_pence": 10000}).json()
    assert [p["bill_id"] for p in lower["would_wait"]] == ["BILL-0001"] and lower["alone_then"] == 0
    higher = client.get("/policy/what-if", params={"auto_limit_pence": 60000}).json()
    assert [p["bill_id"] for p in higher["would_go"]] == ["BILL-0017"]                         # £505, held by the limit alone
    assert client.get("/policy/what-if", params={"auto_limit_pence": 300000}).json()["alone_then"] == 2     # £2,400 still takes two people
    assert client.get("/policy/what-if", params={"auto_limit_pence": -1}).status_code == 422
    assert client.get("/audit/verify").json()["events"] == before and client.get("/policy").json()["limits"]["auto_limit_pence"] == 50000
