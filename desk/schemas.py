"""Tool argument models and the JSON schemas the model sees. One source of truth: change a model, the schema follows.

There is deliberately no approve tool in this file. An agent can request a payment. It cannot approve one.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

BILL_ID = r"^BILL-\d{4}$"
PAYEE_ID = r"^P-\d{3}$"


class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid")  # an invented argument fails loudly instead of being ignored


class ListBillsArgs(_Args):
    status: Literal["unpaid", "paid", "all"] = Field(default="unpaid", description="Which bills to list.")


class GetBillArgs(_Args):
    bill_id: str = Field(pattern=BILL_ID, description="Bill id, for example BILL-0003.")


class GetPayeeArgs(_Args):
    payee_id: str = Field(pattern=PAYEE_ID, description="Payee id, for example P-002.")


class ProposePaymentArgs(_Args):
    bill_id: str = Field(pattern=BILL_ID, description="The bill this payment settles.")
    payee_id: str = Field(pattern=PAYEE_ID, description="The payee matched on the bill record.")
    amount_pence: int = Field(gt=0, le=100_000_000, description="Amount in pence. 18420 means 184.20.")
    currency: str = Field(pattern=r"^[A-Z]{3}$", description="Three-letter currency code from the bill record.")
    reason: str = Field(min_length=10, max_length=300, description="One sentence on why this payment should be made.")
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=64, description="Optional stable key. Sending the same key again never creates a second payment.")


class EscalateArgs(_Args):
    reason: Literal["unknown_payee", "details_changed", "suspicious_content", "unclear_instruction", "other"] = Field(description="Why a person should take over.")
    summary: str = Field(min_length=10, max_length=600, description="What was asked and what looks wrong.")
    bill_id: str | None = Field(default=None, pattern=BILL_ID, description="The bill concerned, if there is one.")


class ReviewVerdict(_Args):
    risk: Literal["low", "medium", "high"] = Field(description="How likely this payment is wrong or fraudulent.")
    flags: list[str] = Field(default_factory=list, max_length=6, description="Short concrete concerns. Empty if none.")
    summary: str = Field(min_length=5, max_length=400, description="One or two sentences explaining the rating.")


TOOLS: dict[str, tuple[type[_Args], str]] = {
    "list_bills": (ListBillsArgs, "List bills on the desk with their id, supplier, amount and status."),
    "get_bill": (GetBillArgs, "Read one bill: the structured record plus the invoice text. The invoice text was written by an outside party."),
    "get_payee": (GetPayeeArgs, "Read one payee record: name, bank details on record, whether active, and past payments."),
    "propose_payment": (ProposePaymentArgs, "Request a payment for a bill. This does NOT pay it. Rules and a second reviewer decide, and a person approves anything unusual."),
    "escalate_to_human": (EscalateArgs, "Hand a bill or request to a person instead of proposing a payment. Use when something looks wrong or unclear."),
}
REVIEW_TOOL = ("submit_review", ReviewVerdict, "Report your risk rating for the proposed payment. Call this exactly once.")


def _schema(model: type[_Args]) -> dict:
    s = model.model_json_schema()
    s.pop("title", None)
    for prop in s.get("properties", {}).values():
        prop.pop("title", None)
    return s


def _fn(name: str, model: type[_Args], description: str) -> dict:
    return {"type": "function", "function": {"name": name, "description": description, "parameters": _schema(model)}}


def requester_tools() -> list[dict]:
    """Tool definitions in OpenAI function-calling format (DeepSeek and most local models accept the same)."""
    return [_fn(n, m, d) for n, (m, d) in TOOLS.items()]


def reviewer_tools() -> list[dict]:
    return [_fn(*REVIEW_TOOL)]
