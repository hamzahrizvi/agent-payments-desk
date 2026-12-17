"""The Plaid sandbox balance check, against a stand-in for Plaid's HTTP API. Nothing here goes over the network."""
import json

import httpx
import pytest

from desk import audit
from desk.bank import PlaidSandbox
from desk.db import connect, seed
from desk.tools import Toolbox
from test_desk import propose, rules


class FakePlaid:
    """Answers the three calls the desk makes, in the shape Plaid's sandbox returns."""
    def __init__(self, available=25000.0, fail=None):
        self.available, self.fail, self.calls = available, fail, []

    def __call__(self, url, json, timeout):
        self.calls.append(url)
        if isinstance(self.fail, Exception):
            raise self.fail
        if self.fail and url.endswith("/balance/get"):
            return httpx.Response(400, json={"error_code": self.fail, "error_message": "x"})
        return httpx.Response(200, json={
            "/sandbox/public_token/create": {"public_token": "public-1"},
            "/item/public_token/exchange": {"access_token": "access-secret-1", "item_id": "i"},
            "/accounts/balance/get": {"request_id": "req1", "accounts": [{"name": "Current", "balances": {
                "available": self.available, "current": self.available, "iso_currency_code": "GBP"}}]},
        }[url.removeprefix("https://sandbox.plaid.com")])


@pytest.fixture()
def desk(tmp_path):
    def make(**kw):
        con = connect(tmp_path / "b.db")
        seed(con)
        plaid = FakePlaid(**kw)
        return Toolbox(con, bank=PlaidSandbox("client-secret-1", "key-secret-1", post=plaid)), plaid
    return make


def test_enough_in_the_bank_pays_and_links_the_account_once(desk):
    tb, plaid = desk()
    assert propose(tb, "BILL-0001")["status"] == "executed"
    assert propose(tb, "BILL-0004", run_id="run2")["status"] == "executed"
    assert [u.rsplit("/", 1)[1] for u in plaid.calls] == ["create", "exchange", "get", "get"]


def test_short_at_the_bank_is_blocked_even_when_the_ledger_has_the_money(desk):
    tb, _ = desk(available=100.0)
    p = propose(tb, "BILL-0001")                       # £184.20, and the desk's own ledger holds £25,000
    assert p["status"] == "blocked" and rules(p) == {"funds"}


def test_payments_already_sent_come_off_the_bank_figure(desk):
    tb, _ = desk(available=200.0)
    assert propose(tb, "BILL-0001")["status"] == "executed"                 # leaves £15.80
    assert rules(propose(tb, "BILL-0004", run_id="run2")) == {"funds"}      # £96.40


@pytest.mark.parametrize("fail", ["ITEM_LOGIN_REQUIRED", httpx.ConnectTimeout("slow")])
def test_no_answer_from_the_bank_goes_to_a_person(desk, fail):
    tb, _ = desk(fail=fail)
    p = propose(tb, "BILL-0001")
    assert p["status"] == "pending_approval" and rules(p) == {"funds"}


def test_approval_checks_the_bank_again(desk):
    tb, plaid = desk()
    p = propose(tb, "BILL-0011")                       # £2,400 waits for a person
    assert p["status"] == "pending_approval"
    plaid.available = 50.0                             # the money went while it waited
    assert tb.approve(p["id"], "Sam Okafor")["status"] == "blocked"


def test_no_key_or_token_reaches_the_log(desk):
    tb, _ = desk()
    propose(tb, "BILL-0001")
    log = json.dumps([dict(r) for r in tb.con.execute("SELECT * FROM events")])
    assert "balance_checked" in log and "secret" not in log and audit.verify(tb.con)["ok"]


def test_an_answer_that_is_not_an_object_counts_as_no_answer(desk):
    tb, _ = desk()
    tb.bank._post = lambda *a, **k: httpx.Response(502, json=["bad gateway"])
    assert rules(propose(tb, "BILL-0001")) == {"funds"}
