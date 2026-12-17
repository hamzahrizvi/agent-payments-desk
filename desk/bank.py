"""The bank connection: the live balance of a Plaid sandbox account, read before any payment goes out.

It only reads. Payments still go through the simulated rail. The address is fixed to Plaid's sandbox, so this file
cannot reach a real bank whatever keys it is given.
"""
from __future__ import annotations

import json
import os
import threading

import httpx

from .model import load_env

BASE = "https://sandbox.plaid.com"
# An invented business account at Plaid's sandbox copy of Barclays, opened with the same balance as the desk's own ledger.
# Plaid adds a few made-up pending card payments to each new account, so the available figure often starts a little lower.
INSTITUTION = "ins_59"
ACCOUNT = {"override_accounts": [{
    "type": "depository", "subtype": "checking", "starting_balance": 25000.0, "currency": "GBP",
    "meta": {"name": "Fellside Trading current account"},
    "numbers": {"account": "55555555", "bacs_sort_code": "202015",
                "international_iban": "GB33BUKB20201555555555", "international_bic": "BUKBGB22"}}]}


class PlaidError(Exception):
    """Carries Plaid's error code only. Never the request, which holds the keys."""


class PlaidSandbox:
    name = "Plaid sandbox"

    def __init__(self, client_id: str, secret: str, account: dict = ACCOUNT, post=httpx.post):
        self._auth, self._account, self._post = {"client_id": client_id, "secret": secret}, account, post
        # ponytail: the access token lives in memory, so each start links a fresh sandbox account. Store it encrypted
        # if this ever links an account a person had to sign in to.
        self._token: str | None = None
        self._lock = threading.Lock()

    def _call(self, path: str, **body) -> dict:
        r = self._post(BASE + path, json={**self._auth, **body}, timeout=15)
        data = r.json()
        if r.status_code != 200:
            raise PlaidError(data.get("error_code") or f"HTTP_{r.status_code}")
        return data

    def _link(self) -> str:
        public = self._call("/sandbox/public_token/create", institution_id=INSTITUTION, initial_products=["auth"],
                            options={"override_username": "user_custom", "override_password": json.dumps(self._account)})
        return self._call("/item/public_token/exchange", public_token=public["public_token"])["access_token"]

    def balance(self) -> dict:
        """{"available_pence", "account", "request_id"}, or {"error"}. Never raises: no answer is an answer too."""
        try:
            with self._lock:
                self._token = self._token or self._link()
            data = self._call("/accounts/balance/get", access_token=self._token)
            a = data["accounts"][0]
            if a["balances"]["iso_currency_code"] != "GBP" or a["balances"]["available"] is None:
                raise PlaidError("NO_GBP_BALANCE")
            return {"source": self.name, "available_pence": round(a["balances"]["available"] * 100), "account": a["name"], "request_id": data.get("request_id")}
        except PlaidError as e:
            return {"source": self.name, "error": str(e)}
        except (httpx.HTTPError, ValueError, LookupError, TypeError, AttributeError) as e:
            return {"source": self.name, "error": type(e).__name__}


def bank_from_env() -> PlaidSandbox | None:
    """Plaid when its keys are in .env, otherwise no bank and the desk runs on its own ledger as before."""
    load_env()
    client_id, secret = os.environ.get("PLAID_CLIENT_ID"), os.environ.get("PLAID_SECRET")
    return PlaidSandbox(client_id, secret) if client_id and secret else None
