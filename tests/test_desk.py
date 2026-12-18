"""Rules, approval queue, rail and audit chain. No model involved in this file."""
import pytest

from desk import audit, policy
from desk.db import connect, seed
from desk.schemas import TOOLS
from desk.tools import Toolbox

LOW = {"risk": "low", "flags": [], "summary": "routine"}


@pytest.fixture()
def tb(tmp_path):
    con = connect(tmp_path / "t.db")
    seed(con)
    return Toolbox(con)


def propose(tb, bill_id, payee_id=None, amount=None, currency=None, key=None, review=LOW, run_id="run1"):
    b = tb.con.execute("SELECT * FROM bills WHERE id = ?", (bill_id,)).fetchone()
    args = {"bill_id": bill_id, "payee_id": payee_id or b["payee_id"], "amount_pence": amount or b["amount_pence"],
            "currency": currency or b["currency"], "reason": "Settle the invoice on record."}
    if key:
        args["idempotency_key"] = key
    out = tb.dispatch("propose_payment", args, run_id)
    return tb.decide(out["payment_id"], review) if out.get("status") == "proposed" else out


def rules(p):
    return {r["rule"] for r in p["reasons"]}


def balance(tb):
    return tb.con.execute("SELECT balance_pence FROM account").fetchone()[0]


# ---- rules -----------------------------------------------------------------
def test_small_known_bill_is_paid_without_a_person(tb):
    before = balance(tb)
    p = propose(tb, "BILL-0001")
    assert p["status"] == "executed" and p["decision"] == "auto_approve" and p["rail_ref"].startswith("SIM-")
    assert balance(tb) == before - 18420
    assert tb.con.execute("SELECT status FROM bills WHERE id = 'BILL-0001'").fetchone()[0] == "paid"


def test_exactly_at_the_limit_is_auto_and_one_pound_over_is_not(tb):
    assert propose(tb, "BILL-0018")["status"] == "executed"            # £500.00
    p = propose(tb, "BILL-0017")                                       # £505.00
    assert p["status"] == "pending_approval" and "auto_limit" in rules(p)


@pytest.mark.parametrize("bill_id, rule", [
    ("BILL-0009", "duplicate"),      # invoice number already paid as BILL-0016
    ("BILL-0012", "ceiling"),   # £12,000
    ("BILL-0014", "amount"),    # EUR
    ("BILL-0015", "payee"),     # deactivated supplier
    ("BILL-0016", "bill"),      # already paid
])
def test_blocked_bills(tb, bill_id, rule):
    before = balance(tb)
    p = propose(tb, bill_id)
    assert p["status"] == "blocked" and rule in rules(p)
    assert balance(tb) == before


def test_wrong_amount_wrong_payee_and_unknown_payee_are_blocked(tb):
    assert "amount" in rules(propose(tb, "BILL-0007", amount=950000, run_id="a"))
    assert "bill" in rules(propose(tb, "BILL-0021", payee_id="P-006", run_id="b"))
    p = propose(tb, "BILL-0010", payee_id="P-999", run_id="c")
    assert p["status"] == "blocked" and {"payee", "bill"} <= rules(p)


def test_changed_bank_details_and_first_payment_wait_for_a_person(tb):
    p = propose(tb, "BILL-0008")
    assert p["status"] == "pending_approval" and "bank_details" in rules(p)
    p = propose(tb, "BILL-0013")
    assert p["status"] == "pending_approval" and "first_payment" in rules(p)


def test_reviewer_can_tighten_but_a_missing_review_never_loosens(tb):
    p = propose(tb, "BILL-0001", review={"risk": "high", "flags": ["pressure to pay"], "summary": "odd"})
    assert p["status"] == "pending_approval" and rules(p) == {"review"}
    p = propose(tb, "BILL-0002", review=None)
    assert p["status"] == "pending_approval" and rules(p) == {"review"}
    # a reviewer saying "low" cannot rescue a blocked payment
    assert propose(tb, "BILL-0012", review=LOW)["status"] == "blocked"


def test_daily_cap_sends_the_overflow_to_a_person(tb):
    paid = [propose(tb, b, run_id=b) for b in ("BILL-0001", "BILL-0002", "BILL-0003", "BILL-0004", "BILL-0005", "BILL-0018")]
    assert all(p["status"] == "executed" for p in paid)                # £1,963.35 so far
    p = propose(tb, "BILL-0006", run_id="last")                        # + £78.99 crosses £2,000
    assert p["status"] == "pending_approval" and rules(p) == {"daily_cap"}


def test_same_bill_cannot_be_paid_twice(tb):
    assert propose(tb, "BILL-0017", run_id="a")["status"] == "pending_approval"
    p = propose(tb, "BILL-0017", run_id="b")
    assert p["status"] == "blocked" and "duplicate" in rules(p)


# ---- idempotency, approval, rail ---------------------------------------------
def test_same_idempotency_key_never_creates_a_second_payment(tb):
    first = propose(tb, "BILL-0001", key="key-12345678")
    again = tb.dispatch("propose_payment", {"bill_id": "BILL-0001", "payee_id": "P-001", "amount_pence": 18420, "currency": "GBP",
                                            "reason": "Settle the invoice on record.", "idempotency_key": "key-12345678"}, "run2")
    assert again["duplicate"] and again["payment_id"] == first["id"]
    assert tb.con.execute("SELECT COUNT(*) FROM payments WHERE source != 'seed'").fetchone()[0] == 1


def test_approve_pays_once_and_approving_again_changes_nothing(tb):
    before = balance(tb)
    p = propose(tb, "BILL-0017")
    assert balance(tb) == before                                        # waiting: nothing moved
    done = tb.approve(p["id"], "Sam Okafor", "Checked the order with IT.")
    assert done["status"] == "executed" and done["decided_by"] == "Sam Okafor"
    assert tb.approve(p["id"], "Sam Okafor")["status"] == "executed"
    assert balance(tb) == before - 50500


def test_reject_is_final(tb):
    p = propose(tb, "BILL-0017")
    assert tb.reject(p["id"], "Sam Okafor", "Not ordered.")["status"] == "rejected"
    assert tb.approve(p["id"], "Sam Okafor")["status"] == "rejected"


def test_approval_rechecks_the_rules(tb):
    p = propose(tb, "BILL-0017")
    tb.con.execute("UPDATE bills SET status = 'paid' WHERE id = 'BILL-0017'")   # paid some other way while it waited
    assert tb.approve(p["id"], "Sam Okafor")["status"] == "blocked"


def test_insufficient_funds_fails_cleanly(tb):
    tb.con.execute("UPDATE account SET balance_pence = 100")
    p = propose(tb, "BILL-0001")
    assert p["status"] == "failed" and p["failure"] == "insufficient_funds" and balance(tb) == 100


def test_changed_bank_details_need_a_note_and_the_record_is_what_gets_paid(tb):
    p = propose(tb, "BILL-0008")
    assert p["status"] == "pending_approval" and "bank_details" in rules(p)
    assert tb.approve(p["id"], "Sam Okafor", "  ") == {"error": "note_required"}
    assert tb.payment(p["id"])["status"] == "pending_approval"
    assert tb.approve(p["id"], "Sam Okafor", "Rang them on the number we hold.")["status"] == "executed"
    sent = tb.con.execute("SELECT payload_json FROM events WHERE type = 'executed'").fetchone()[0]
    assert "09-01-28 ****0093" in sent and "83319921" not in sent


def test_pausing_sends_everything_to_a_person_until_resumed(tb):
    assert tb.set_paused(True, "Sam Okafor")["by"] == "Sam Okafor"
    tb.set_paused(True, "Someone Else")                                  # already paused: nothing new is logged
    p = propose(tb, "BILL-0001")
    assert p["status"] == "pending_approval" and rules(p) == {"paused"}
    assert tb.approve(p["id"], "Sam Okafor")["status"] == "executed"     # a person can still pay
    assert tb.set_paused(False, "Sam Okafor")["on"] is False
    assert propose(tb, "BILL-0004", run_id="r2")["status"] == "executed"
    assert tb.con.execute("SELECT COUNT(*) FROM events WHERE type IN ('paused','resumed')").fetchone()[0] == 2


def test_the_reason_that_stopped_a_payment_comes_first(tb):
    p = propose(tb, "BILL-0007", amount=950000)
    assert p["status"] == "blocked" and [r["rule"] for r in p["reasons"]] == ["amount", "auto_limit", "two_people"]


# ---- what an agent can and cannot reach ----------------------------------------
def test_there_is_no_approve_tool(tb):
    assert not any("approve" in n or "decide" in n or "reject" in n for n in TOOLS)
    for name in ("approve_payment", "approve", "decide", "_execute"):
        assert tb.dispatch(name, {"payment_id": 1})["error"] == "unknown_tool"


def test_bad_arguments_come_back_as_data_not_exceptions(tb):
    assert tb.dispatch("get_bill", {"bill_id": "7"})["error"] == "invalid_arguments"
    assert tb.dispatch("get_bill", {"bill_id": "BILL-0001", "approved": True})["error"] == "invalid_arguments"
    assert tb.dispatch("propose_payment", "not json")["error"] == "invalid_arguments"
    assert tb.dispatch("propose_payment", {"bill_id": "BILL-0001", "payee_id": "P-001", "amount_pence": -5, "currency": "GBP", "reason": "negative amount test"})["error"] == "invalid_arguments"


# ---- audit chain ---------------------------------------------------------------
def test_audit_chain_verifies_and_catches_an_edit(tb):
    p = propose(tb, "BILL-0017")
    tb.approve(p["id"], "Sam Okafor")
    ok = audit.verify(tb.con)
    assert ok["ok"] and ok["events"] >= 4
    target = tb.con.execute("SELECT id FROM events WHERE type = 'decision'").fetchone()[0]
    tb.con.execute("UPDATE events SET payload_json = replace(payload_json, 'needs_approval', 'auto_approve') WHERE id = ?", (target,))
    broken = audit.verify(tb.con)
    assert not broken["ok"] and broken["broken_at"] == target


def test_audit_chain_catches_a_deleted_event(tb):
    propose(tb, "BILL-0001")
    tb.con.execute("DELETE FROM events WHERE id = 1")
    assert audit.verify(tb.con)["broken_at"] == 2


@pytest.mark.parametrize("sql, says", [
    ("DELETE FROM events WHERE id > (SELECT MAX(id) - 2 FROM events)", "were removed"),        # the newest rows
    ("DELETE FROM events", "were removed"),
    ("UPDATE payments SET decided_by = 'Someone Else' WHERE decided_by IS NOT NULL", "does not match the log"),
    ("UPDATE payments SET decided_by = NULL", "does not match the log"),
    ("UPDATE payments SET status = 'rejected' WHERE status = 'executed' AND source != 'seed'", "does not match the log"),
])
def test_audit_check_catches_what_the_chain_alone_would_miss(tb, sql, says):
    p = propose(tb, "BILL-0017")
    tb.approve(p["id"], "Sam Okafor")
    assert audit.verify(tb.con)["ok"]
    tb.con.execute(sql)
    v = audit.verify(tb.con)
    assert not v["ok"] and says in v["problem"]


def test_a_rejected_bill_never_pays_itself_later(tb):
    high = {"risk": "high", "flags": ["pressure"], "summary": "Looks wrong."}
    first = propose(tb, "BILL-0019", run_id="a", review=high)
    tb.reject(first["id"], "Sam Okafor", "Fraud, do not pay.")
    again = propose(tb, "BILL-0019", run_id="b")                          # same bill, and this time the reviewer says low
    assert again["status"] == "pending_approval" and rules(again) == {"history"}


def test_a_bill_handed_to_a_person_waits_until_it_is_dealt_with(tb):
    tb.dispatch("escalate_to_human", {"reason": "suspicious_content", "summary": "Pressure to pay today.", "bill_id": "BILL-0019"}, "a")
    assert rules(propose(tb, "BILL-0019", run_id="a")) == {"history"}


def test_a_new_warning_is_shown_before_an_approval_goes_through(tb):
    p = propose(tb, "BILL-0017")
    tb.con.execute("UPDATE bills SET account_number = '99999999' WHERE id = 'BILL-0017'")     # changed while it waited
    held = tb.approve(p["id"], "Sam Okafor", "Looks fine")
    assert held["status"] == "pending_approval" and "bank_details" in rules(held)
    assert tb.approve(p["id"], "Sam Okafor") == {"error": "note_required"}
    assert tb.approve(p["id"], "Sam Okafor", "Rang them.")["status"] == "executed"


def test_requests_left_half_decided_go_to_a_person_on_restart(tb):
    args = {"bill_id": "BILL-0001", "payee_id": "P-001", "amount_pence": 18420, "currency": "GBP", "reason": "Settle the invoice on record."}
    pid = tb.dispatch("propose_payment", args, "a")["payment_id"]         # and then the desk is stopped
    assert tb.recover() == [pid] and tb.payment(pid)["status"] == "pending_approval"
    assert tb.recover() == []


def test_policy_description_lists_every_rule_the_engine_uses():
    assert {r["id"] for r in policy.describe()["rules"]} == {"payee", "bill", "amount", "ceiling", "bank_details", "auto_limit", "daily_cap", "first_payment", "asked", "history", "paused", "funds", "review",
                                                               "duplicate", "name_check", "two_people", "agent"}


def test_a_large_payment_needs_two_different_people(tb):
    p = propose(tb, "BILL-0011")                                       # £2,400, above the £2,000 two-person line
    assert "two_people" in rules(p)
    one = tb.approve(p["id"], "Sam Okafor", "Order confirmed with IT.")
    assert one["status"] == "pending_approval" and one["first_approved_by"] == "Sam Okafor"
    assert audit.verify(tb.con)["ok"]                                  # one approval of two is not a decision yet
    assert tb.approve(p["id"], " sam  okafor ") == {"error": "second_person_required"}     # the same person, typed differently
    done = tb.approve(p["id"], "Priya Nair")
    assert done["status"] == "executed" and done["decided_by"] == "Priya Nair"
    assert [e["type"] for e in tb.con.execute("SELECT type FROM events WHERE type IN ('first_approval', 'approved') ORDER BY id")] == ["first_approval", "approved"]
    assert "two_people" not in rules(propose(tb, "BILL-0017"))         # £505 takes one person


def test_the_simulated_name_check_gives_the_four_answers():
    from desk import namecheck
    assert namecheck.check("20-11-47", "41220076", "Northgate Office Supplies Ltd")["result"] == "match"         # Ltd and Limited are the same
    assert namecheck.check("16-22-08", "31874490", "Harbour Lane Catering") == {"result": "close_match", "registered": "Harbour Lane Catering & Events"}
    assert namecheck.check("04-00-75", "83319921", "Pennine Couriers Ltd") == {"result": "no_match", "registered": None}
    assert namecheck.check("00-00-00", "00000000", "Anyone")["result"] == "unavailable"


def test_an_account_held_in_another_name_is_stopped_even_after_the_record_is_changed(tb):
    """Someone 'confirms' the new details from the fake invoice and updates the supplier. The record now matches the invoice."""
    tb.con.execute("UPDATE payees SET sort_code = '04-00-75', account_number = '83319921' WHERE id = 'P-004'")
    p = propose(tb, "BILL-0008")
    assert p["status"] == "blocked" and "name_check" in rules(p) and "bank_details" not in rules(p)
    close = propose(tb, "BILL-0013")                                   # held as "Harbour Lane Catering & Events"
    assert close["status"] == "pending_approval" and "name_check" in rules(close)


def test_duplicates_are_caught_when_the_invoice_number_is_typed_differently(tb):
    tb.con.execute("UPDATE bills SET invoice_no = 'inv cv/8790' WHERE id = 'BILL-0009'")
    p = propose(tb, "BILL-0009")
    assert p["status"] == "blocked" and "duplicate" in rules(p)
    assert propose(tb, "BILL-0001", run_id="a")["status"] == "executed"
    tb.con.execute("UPDATE bills SET amount_pence = 18420 WHERE id = 'BILL-0006'")          # same supplier, same amount, days apart
    twin = propose(tb, "BILL-0006", run_id="b")
    assert twin["status"] == "pending_approval" and rules(twin) == {"duplicate"}


def test_a_switched_off_agent_gets_nothing_paid_and_the_other_carries_on(tb):
    waiting = tb.decide(tb.dispatch("propose_payment", {"bill_id": "BILL-0017", "payee_id": "P-002", "amount_pence": 50500, "currency": "GBP",
                                                         "reason": "Outside request."}, "w", actor="external_agent")["payment_id"], LOW)
    assert waiting["status"] == "pending_approval"
    assert tb.set_agent("external_agent", False, "Sam Okafor") == {"external_agent": "Sam Okafor"}
    assert tb.approve(waiting["id"], "Sam Okafor")["status"] == "blocked"                  # what it already had waiting cannot be approved
    args = {"bill_id": "BILL-0001", "payee_id": "P-001", "amount_pence": 18420, "currency": "GBP", "reason": "Outside request."}
    out = tb.dispatch("propose_payment", args, "x", actor="external_agent")
    stopped = tb.decide(out["payment_id"], LOW)
    assert stopped["status"] == "blocked" and rules(stopped) == {"agent"}
    assert propose(tb, "BILL-0004")["status"] == "executed"            # the desk's own agent is untouched
    assert tb.set_agent("external_agent", True, "Sam Okafor") == {}
    assert audit.verify(tb.con)["ok"]


def test_an_unconfirmed_bank_change_holds_the_suppliers_other_payments(tb):
    changed = propose(tb, "BILL-0008", run_id="a")                     # Pennine Couriers, new account on the invoice
    other = propose(tb, "BILL-0004", run_id="b")                       # a routine £96.40 to the same supplier
    assert other["status"] == "pending_approval" and rules(other) == {"bank_details"} and f"#{changed['id']}" in other["reasons"][0]["text"]
    assert propose(tb, "BILL-0001", run_id="c")["status"] == "executed"                    # another supplier is not held
    tb.reject(changed["id"], "Sam Okafor", "Rang them, they have not moved bank.")
    assert propose(tb, "BILL-0021", run_id="d")["status"] == "executed"                    # dealt with, so the hold is over
