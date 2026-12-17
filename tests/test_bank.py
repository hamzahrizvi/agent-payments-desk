"""The Plaid sandbox balance check, against a stand-in for Plaid's HTTP API. Nothing here goes over the network."""
import json

import httpx
import pytest

from desk import audit
from desk.bank import PlaidError, PlaidSandbox
from desk.db import connect, seed
from desk.tools import Toolbox
from test_desk import propose, rules


class FakePlaid:
    """Answers the calls the desk makes, in the shape Plaid's sandbox returns."""
    def __init__(self, available=25000.0, fail=None):
        self.available, self.fail, self.calls, self.sent, self.currency = available, fail, [], [], "GBP"

    def __call__(self, url, json, timeout):
        self.calls.append(url)
        self.sent.append(json)
        if isinstance(self.fail, Exception):
            raise self.fail
        if self.fail and url.endswith("/balance/get"):
            return httpx.Response(400, json={"error_code": self.fail, "error_message": "x"})
        return httpx.Response(200, json={
            "/sandbox/public_token/create": {"public_token": "public-1"},
            "/item/public_token/exchange": {"access_token": "access-secret-1", "item_id": "i"},
            "/accounts/balance/get": {"request_id": "req1", "accounts": [{"account_id": "a1", "name": "Current", "balances": {
                "available": self.available, "current": self.available, "iso_currency_code": self.currency}}]},
            "/link/token/create": {"link_token": "link-1"}, "/item/remove": {}, "/sandbox/item/reset_login": {},
        }[url.removeprefix("https://sandbox.plaid.com")])


@pytest.fixture()
def desk(tmp_path):
    def make(**kw):
        con = connect(tmp_path / "b.db")
        seed(con)
        plaid = FakePlaid(**kw)
        bank = PlaidSandbox("client-secret-1", "key-secret-1", post=plaid)
        plaid.fail = None                      # the bank is fine on the day it is connected
        bank.connect_test(2500000)
        plaid.fail = kw.get("fail")
        return Toolbox(con, bank=bank), plaid
    return make


def test_enough_in_the_bank_pays_and_links_the_account_once(desk):
    tb, plaid = desk()
    assert propose(tb, "BILL-0001")["status"] == "executed"
    assert propose(tb, "BILL-0004", run_id="run2")["status"] == "executed"
    assert [u.rsplit("/", 1)[1] for u in plaid.calls] == ["create", "exchange", "get", "get", "get"]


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


def test_connecting_another_bank_lets_go_of_the_first_and_starts_the_count_again(desk):
    tb, plaid = desk(available=200.0)
    assert propose(tb, "BILL-0001")["status"] == "executed"                 # £184.20
    tb.con.execute("UPDATE payments SET executed_at = '2000-01-01T00:00:00' WHERE source != 'seed'")   # paid before the new bank
    tb.bank.connect("public-2", "Royal Bank of Plaid")
    assert plaid.calls[-1].endswith("/item/remove") and tb.bank.linked["name"] == "Royal Bank of Plaid"
    assert tb.after_sent(tb.bank.balance())["available_pence"] == 20000


def test_a_bank_without_pounds_is_refused_and_the_old_one_kept(desk):
    tb, plaid = desk()
    plaid.currency = "USD"
    with pytest.raises(PlaidError, match="NO_GBP_BALANCE"):
        tb.bank.connect("public-2", "Dollar Bank")
    assert tb.bank.linked["name"] != "Dollar Bank" and plaid.calls[-1].endswith("/item/remove")


def test_repair_opens_link_for_the_same_bank_and_disconnect_goes_back_to_the_ledger(desk):
    tb, plaid = desk()
    tb.bank.link_token(repair=True)
    assert plaid.sent[-1]["access_token"] == "access-secret-1" and "products" not in plaid.sent[-1]
    tb.bank.disconnect()
    assert propose(tb, "BILL-0001")["status"] == "executed"
    assert tb.con.execute("SELECT COUNT(*) FROM events WHERE actor = 'bank'").fetchone()[0] == 0
    with pytest.raises(PlaidError):
        tb.bank.link_token(repair=True)
