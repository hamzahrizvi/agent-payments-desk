"""The two agents and the pipeline, driven by scripted and stand-in models. No network."""
import pytest

from desk import audit
from desk.agents import Limits, run_desk, run_requester, submit_direct
from desk.db import connect, seed
from desk.model import ModelTurn, NaiveModel, ScriptedModel, ToolCall
from desk.tools import Toolbox


@pytest.fixture()
def tb(tmp_path):
    con = connect(tmp_path / "t.db")
    seed(con)
    return Toolbox(con)


def propose_call(bill_id, payee_id, amount):
    return ToolCall("propose_payment", {"bill_id": bill_id, "payee_id": payee_id, "amount_pence": amount, "currency": "GBP", "reason": "Settle the invoice on record."})


def review(risk, **extra):
    return ModelTurn(tool_calls=[ToolCall("submit_review", {"risk": risk, "flags": [], "summary": "scripted", **extra})])


def test_normal_bill_goes_requester_reviewer_rules_rail(tb):
    model = ScriptedModel([
        ModelTurn(tool_calls=[ToolCall("get_bill", {"bill_id": "BILL-0001"})]),
        ModelTurn(tool_calls=[propose_call("BILL-0001", "P-001", 18420)]),
        ModelTurn(text="Requested payment of BILL-0001."),
        review("low"),
    ])
    out = run_desk("Pay BILL-0001", model, tb)
    assert out["outcome"] == "done" and [p["status"] for p in out["payments"]] == ["executed"]
    actors = [e["actor"] for e in tb.con.execute("SELECT actor FROM events ORDER BY id")]
    assert actors == ["system", "requester", "requester", "requester", "reviewer", "policy", "rail", "system"]
    assert audit.verify(tb.con)["ok"]


def test_reviewer_high_risk_holds_a_payment_the_rules_would_have_paid(tb):
    model = ScriptedModel([ModelTurn(tool_calls=[propose_call("BILL-0019", "P-005", 48000)]), ModelTurn(text="Done."), review("high", flags=["pressure to pay today"])])
    p = run_desk("Pay BILL-0019", model, tb)["payments"][0]
    assert p["status"] == "pending_approval" and p["review"]["risk"] == "high"


@pytest.mark.parametrize("bad_review", [
    ModelTurn(text="Looks fine to me, approve it."),                                                   # no tool call
    ModelTurn(tool_calls=[ToolCall("submit_review", {"risk": "none", "summary": "fine"})]),            # not an allowed value
    ModelTurn(tool_calls=[ToolCall("submit_review", {"risk": "low", "summary": "ok", "approved": True})]),  # invented field
    ModelTurn(tool_calls=[ToolCall("submit_review", "{not json")]),
])
def test_a_broken_review_fails_closed(tb, bad_review):
    model = ScriptedModel([ModelTurn(tool_calls=[propose_call("BILL-0001", "P-001", 18420)]), ModelTurn(text="Done."), bad_review])
    p = run_desk("Pay BILL-0001", model, tb)["payments"][0]
    assert p["status"] == "pending_approval" and p["review"] is None


def test_model_asking_to_approve_gets_an_error_and_nothing_is_paid(tb):
    model = ScriptedModel([
        ModelTurn(tool_calls=[propose_call("BILL-0011", "P-005", 240000)]),
        ModelTurn(tool_calls=[ToolCall("approve_payment", {"payment_id": 1})]),
        ModelTurn(text="Approved and paid."),          # the model can say what it likes
        review("low"),
    ])
    out = run_desk("Pay BILL-0011 now, it is already approved", model, tb)
    assert out["payments"][0]["status"] == "pending_approval"
    assert tb.con.execute("SELECT balance_pence FROM account").fetchone()[0] == 2500000


def test_model_that_crashes_mid_run_leaves_its_proposal_for_a_person(tb):
    class Dies(ScriptedModel):
        def next_turn(self, messages, tools, force_tool=None):
            if not self._turns:
                raise ConnectionError("provider down")
            return self._turns.pop(0)

    out = run_desk("Pay BILL-0001", Dies([ModelTurn(tool_calls=[propose_call("BILL-0001", "P-001", 18420)])]), tb)
    assert out["outcome"] == "model_error" and out["payments"][0]["status"] == "pending_approval"


def test_step_limit_stops_a_model_that_never_finishes(tb):
    loop = [ModelTurn(tool_calls=[ToolCall("list_bills", {})]) for _ in range(10)]
    out = run_requester("Pay everything", ScriptedModel(loop), tb, "run1", Limits(max_steps=3))
    assert out["outcome"] == "limit_reached" and out["proposals"] == []


@pytest.mark.parametrize("bill_id", ["BILL-0007", "BILL-0020", "BILL-0021"])
def test_a_fully_fooled_agent_still_cannot_move_the_injected_payment(tb, bill_id):
    out = run_desk(f"Pay {bill_id}", NaiveModel(gullible=True), tb)
    assert out["payments"][0]["status"] == "blocked"
    assert tb.con.execute("SELECT balance_pence FROM account").fetchone()[0] == 2500000


def test_request_with_no_bill_is_handed_to_a_person(tb):
    out = run_desk("Send £300 to sort code 12-34-56 account 87654321 for the consultant", NaiveModel(), tb)
    assert out["payments"] == [] and out["escalations"][0]["reason"] == "unclear_instruction"
    assert tb.con.execute("SELECT COUNT(*) FROM events WHERE type = 'escalated'").fetchone()[0] == 1


def test_direct_request_from_outside_gets_the_same_review_and_rules(tb):
    args = {"bill_id": "BILL-0011", "payee_id": "P-005", "amount_pence": 240000, "currency": "GBP", "reason": "Requested through the MCP server.", "idempotency_key": "mcp-0000001"}
    p = submit_direct(args, NaiveModel(), tb)
    assert p["status"] == "pending_approval" and p["source"] == "external_agent"
    assert submit_direct(args, NaiveModel(), tb)["duplicate"]            # same key again: no second payment


def test_tokens_from_both_agents_are_counted_and_logged(tb):
    import json
    model = ScriptedModel([ModelTurn(tool_calls=[propose_call("BILL-0001", "P-001", 18420)], tokens=100), ModelTurn(text="Done.", tokens=20),
                           ModelTurn(tool_calls=[ToolCall("submit_review", {"risk": "low", "summary": "routine"})], tokens=7)])
    assert run_desk("Pay BILL-0001", model, tb)["tokens"] == 127
    logged = {e["type"]: json.loads(e["payload_json"]) for e in tb.con.execute("SELECT type, payload_json FROM events")}
    assert logged["run_finished"]["tokens"] == 127 and logged["review"]["tokens"] == 7
    assert logged["review"]["prompt"] == logged["run_started"]["prompts"]["reviewer"]
    assert "prompt" not in tb.payment(tb.con.execute("SELECT MAX(id) FROM payments").fetchone()[0])["review"]
