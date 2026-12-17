"""The bank connection: the live balance of a Plaid sandbox account, read before any payment goes out.

A person connects the bank on screen with Plaid Link, the same flow as my Plaid app (Rizvi Finance): link token, Link,
public token, exchange. The access token stays in this process and is never logged or sent to the screen. No agent tool
and no MCP tool can connect, change or remove a bank.

It only reads. Payments still go through the simulated rail. The address is fixed to Plaid's sandbox, so this file
cannot reach a real bank whatever keys it is given.
"""
from __future__ import annotations

import json
import os
import threading

import httpx

from .db import now
from .model import load_env

BASE = "https://sandbox.plaid.com"
# The one-click test account: an invented business account at Plaid's sandbox copy of Barclays. Plaid adds a few made-up
# pending card payments to each new account, so the available figure often starts a little lower than the one asked for.
TEST_BANK = {"id": "ins_59", "name": "Barclays test account"}
NUMBERS = {"account": "55555555", "bacs_sort_code": "202015",
           "international_iban": "GB33BUKB20201555555555", "international_bic": "BUKBGB22"}


class PlaidError(Exception):
    """Carries Plaid's error code only. Never the request, which holds the keys."""


class PlaidSandbox:
    name = "Plaid sandbox"

    def __init__(self, client_id: str, secret: str, post=httpx.post):
        self._auth, self._post = {"client_id": client_id, "secret": secret}, post
        # ponytail: one bank, in memory, so a restart means connecting again. Store the token encrypted if that gets old.
        self._token: str | None = None
        self.linked: dict | None = None      # {"name", "account_id", "since"} once a person has connected a bank
        self._lock = threading.Lock()

    def _call(self, path: str, **body) -> dict:
        r = self._post(BASE + path, json={**self._auth, **body}, timeout=15)
        data = r.json()
        if r.status_code != 200:
            raise PlaidError(data.get("error_code") or f"HTTP_{r.status_code}")
        return data

    def link_token(self, repair: bool = False) -> str:
        """What the screen needs to open Plaid Link. `repair` opens it in update mode, to sign in to the same bank again."""
        body = {"client_name": "Payments Desk", "user": {"client_user_id": "payments-desk"}, "country_codes": ["GB"], "language": "en"}
        if repair:
            if not self._token:
                raise PlaidError("NO_BANK_CONNECTED")
            return self._call("/link/token/create", **body, access_token=self._token)["link_token"]
        return self._call("/link/token/create", **body, products=["auth"],
                          account_filters={"depository": {"account_subtypes": ["checking"]}})["link_token"]

    def connect(self, public_token: str, name: str) -> dict:
        """Swap Link's one-use public token for the bank's access token. The bank only counts as connected once it has
        shown a current account in pounds, and only then does it replace the one before."""
        with self._lock:
            token = self._call("/item/public_token/exchange", public_token=public_token)["access_token"]
            try:
                gbp = [a for a in self._call("/accounts/balance/get", access_token=token)["accounts"]
                       if a["balances"]["iso_currency_code"] == "GBP" and a["balances"]["available"] is not None]
                if not gbp:
                    raise PlaidError("NO_GBP_BALANCE")
            except Exception:
                self._forget(token)
                raise
            old, self._token = self._token, token
            # ponytail: one login can open several accounts, and the desk pays from the fullest. Add a picker if that is ever wrong.
            main = max(gbp, key=lambda a: a["balances"]["available"])
            self.linked = {"name": name, "account_id": main["account_id"], "since": now()}
            if old:
                self._forget(old)
            return self.linked

    def connect_test(self, balance_pence: int) -> dict:
        """The sandbox shortcut: the same exchange, without the bank's sign-in pages."""
        account = {"override_accounts": [{"type": "depository", "subtype": "checking", "starting_balance": balance_pence / 100,
                                          "currency": "GBP", "meta": {"name": "Fellside Trading current account"}, "numbers": NUMBERS}]}
        public = self._call("/sandbox/public_token/create", institution_id=TEST_BANK["id"], initial_products=["auth"],
                            options={"override_username": "user_custom", "override_password": json.dumps(account)})
        return self.connect(public["public_token"], TEST_BANK["name"])

    def expire(self) -> None:
        """Make the bank ask for a new sign-in, as a real one does when consent runs out."""
        self._call("/sandbox/item/reset_login", access_token=self._token)

    def disconnect(self) -> None:
        with self._lock:
            old, self._token, self.linked = self._token, None, None
        if old:
            self._forget(old)

    def _forget(self, token: str) -> None:
        try:
            self._call("/item/remove", access_token=token)
        except (PlaidError, httpx.HTTPError, ValueError, AttributeError):
            pass                                     # the desk has let go of it either way

    def balance(self) -> dict:
        """{"available_pence", "account", "request_id"}, or {"error"}. Never raises: no answer is an answer too."""
        linked, token = self.linked, self._token
        if not linked:
            return {"source": self.name, "error": "NO_BANK_CONNECTED"}
        who = {"source": self.name, "bank": linked["name"]}
        try:
            data = self._call("/accounts/balance/get", access_token=token, options={"account_ids": [linked["account_id"]]})
            a = data["accounts"][0]
            if a["balances"]["iso_currency_code"] != "GBP" or a["balances"]["available"] is None:
                raise PlaidError("NO_GBP_BALANCE")
            return {**who, "available_pence": round(a["balances"]["available"] * 100), "account": a["name"], "request_id": data.get("request_id")}
        except PlaidError as e:
            return {**who, "error": str(e)}
        except (httpx.HTTPError, ValueError, LookupError, TypeError, AttributeError) as e:
            return {**who, "error": type(e).__name__}


def bank_from_env() -> PlaidSandbox | None:
    """Ready to connect when the Plaid keys are in .env. Until a person connects a bank, the desk runs on its own ledger."""
    load_env()
    client_id, secret = os.environ.get("PLAID_CLIENT_ID"), os.environ.get("PLAID_SECRET")
    return PlaidSandbox(client_id, secret) if client_id and secret else None
