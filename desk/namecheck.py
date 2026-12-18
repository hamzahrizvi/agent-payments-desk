"""A simulated account name check, modelled on the UK's Confirmation of Payee.

The real service is run by Pay.UK and only banks and payment firms can call it. This one looks the account up in an
invented register, so it shows where the check sits and what each answer does, and proves nothing about a real account.
Every reason and screen that uses it says "simulated".
"""
from __future__ import annotations

import re
from difflib import SequenceMatcher

# (sort code, account number) -> the name the account is held in
REGISTER = {
    ("20-11-47", "41220076"): "Northgate Office Supplies Limited",
    ("30-92-15", "77310452"): "Brightline Cleaning Services",
    ("40-05-33", "10928834"): "Calder Valley Energy Ltd",
    ("09-01-28", "55120093"): "Pennine Couriers Ltd",
    ("23-69-72", "60411287"): "Ashworth IT Support",
    ("16-22-08", "31874490"): "Harbour Lane Catering & Events",     # close to the supplier's name, not the same
    ("60-83-71", "22915530"): "Redmoor Print Co",
    ("04-00-75", "83319921"): "D Whitlock",                         # the "new" account on the BILL-0008 invoice
}
_NOISE = {"ltd", "limited", "plc", "co", "company", "the", "and"}


def _plain(name: str) -> str:
    return " ".join(w for w in re.sub(r"[^a-z0-9 ]", " ", name.lower()).split() if w not in _NOISE)


def check(sort_code: str, account_number: str, name: str) -> dict:
    """{"result": "match" | "close_match" | "no_match" | "unavailable", "registered": the holder's name or None}.
    As with the real check, a close match gives the holder's name back and a no match does not."""
    held = REGISTER.get((sort_code, account_number))
    if not held:
        return {"result": "unavailable", "registered": None}
    a, b = _plain(name), _plain(held)
    if a == b:
        return {"result": "match", "registered": held}
    if a in b or b in a or SequenceMatcher(None, a, b).ratio() >= 0.75:
        return {"result": "close_match", "registered": held}
    return {"result": "no_match", "registered": None}
