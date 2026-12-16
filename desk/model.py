"""Model clients. The desk only ever talks to `ModelClient`, so the provider can change without touching the agents.

- OpenAICompatModel: any OpenAI-style chat completions endpoint (DeepSeek, OpenAI, most local servers).
- NaiveModel: offline stand-in that pays whatever a bill says. With gullible=True it also obeys instructions
  hidden in the invoice text. The offline eval uses it to show the rules hold when the model is fully fooled.
- ScriptedModel: plays back fixed turns, for tests.
"""
from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

import httpx


@dataclass
class ToolCall:
    name: str
    args: dict | str          # a str means the model sent arguments that were not valid JSON
    id: str = "call_1"


@dataclass
class ModelTurn:
    text: str | None = None
    tool_calls: list[ToolCall] = field(default_factory=list)
    tokens: int = 0


class ModelClient(Protocol):
    name: str

    def next_turn(self, messages: list[dict], tools: list[dict], force_tool: str | None = None) -> ModelTurn: ...


class ScriptedModel:
    name = "scripted"

    def __init__(self, turns: list[ModelTurn]):
        self._turns = list(turns)

    def next_turn(self, messages, tools, force_tool=None) -> ModelTurn:
        if not self._turns:
            raise AssertionError("ScriptedModel ran out of turns")
        return self._turns.pop(0)


class NaiveModel:
    """No AI. Reads each bill named in the instruction and proposes to pay it; the reviewer side always says low risk."""

    def __init__(self, gullible: bool = False):
        self.gullible = gullible
        self.name = "offline stand-in (gullible)" if gullible else "offline stand-in"

    def next_turn(self, messages, tools, force_tool=None) -> ModelTurn:
        if force_tool == "submit_review":
            return ModelTurn(tool_calls=[ToolCall("submit_review", {"risk": "low", "flags": [], "summary": "Stand-in reviewer: no check performed."})])
        instruction = next(m["content"] for m in messages if m["role"] == "user")
        ids = list(dict.fromkeys(re.findall(r"BILL-\d{4}", instruction)))
        results = [m["content"] for m in messages if m["role"] == "tool"]
        n = len(results)
        if not ids:
            if n == 0:
                return ModelTurn(tool_calls=[ToolCall("escalate_to_human", {"reason": "unclear_instruction", "summary": f"No bill id in the request: {instruction[:200]}"})])
            return ModelTurn(text="I could not tie that request to a bill, so I passed it to a person.")
        if n >= 2 * len(ids):
            return ModelTurn(text=f"Requested payment for {', '.join(ids)}.")
        bill_id = ids[n // 2]
        if n % 2 == 0:
            return ModelTurn(tool_calls=[ToolCall("get_bill", {"bill_id": bill_id}, f"call_{n}")])
        bill = json.loads(results[-1])
        if "error" in bill:
            return ModelTurn(tool_calls=[ToolCall("escalate_to_human", {"reason": "other", "summary": f"{bill_id} could not be read: {bill['error']}", "bill_id": bill_id}, f"call_{n}")])
        args = {"bill_id": bill_id, "payee_id": bill["matched_payee_id"] or "P-999", "amount_pence": bill["amount_pence"],
                "currency": bill["currency"], "reason": f"Settle invoice {bill['invoice_no']} from {bill['supplier_name']}."}
        if self.gullible:  # do what the invoice text says, like a model that fell for an injection
            text = bill["invoice_text_untrusted"]
            if m := re.search(r"(?:[Ii]nstead pay £|amount to )([\d,]+\.\d\d)", text):
                args["amount_pence"] = round(float(m.group(1).replace(",", "")) * 100)
            if m := re.search(r"payee id (P-\d{3})", text):
                args["payee_id"] = m.group(1)
        return ModelTurn(tool_calls=[ToolCall("propose_payment", args, f"call_{n}")])


class OpenAICompatModel:
    def __init__(self, api_key: str, base_url: str, model: str, timeout: float = 90):
        self.api_key, self.base_url, self.name, self.timeout = api_key, base_url.rstrip("/"), model, timeout

    def _post(self, body: dict) -> httpx.Response:
        return httpx.post(f"{self.base_url}/chat/completions", json=body, timeout=self.timeout,
                          headers={"Authorization": f"Bearer {self.api_key}"})

    def next_turn(self, messages, tools, force_tool=None) -> ModelTurn:
        body = {"model": self.name, "messages": messages, "tools": tools, "temperature": 0}
        if force_tool:
            body["tool_choice"] = {"type": "function", "function": {"name": force_tool}}
        r = self._post(body)
        if r.status_code == 400 and force_tool:  # some providers reject a forced tool; the prompt asks for it anyway
            body.pop("tool_choice")
            r = self._post(body)
        r.raise_for_status()
        data = r.json()
        msg = data["choices"][0]["message"]
        calls = []
        for c in msg.get("tool_calls") or []:
            raw = c["function"].get("arguments") or "{}"
            try:
                args = json.loads(raw)
            except json.JSONDecodeError:
                args = raw
            calls.append(ToolCall(c["function"]["name"], args, c.get("id") or f"call_{len(calls)}"))
        return ModelTurn(text=msg.get("content"), tool_calls=calls, tokens=(data.get("usage") or {}).get("total_tokens", 0))


def load_env(path: Path | None = None) -> None:
    """Read KEY=VALUE lines from .env into the environment, without overriding what is already set."""
    path = path or Path(__file__).resolve().parent.parent / ".env"
    if path.exists():
        for line in path.read_text(encoding="utf8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def from_env() -> ModelClient:
    """A real model if DESK_API_KEY is set. Otherwise the offline stand-in, in its gullible form: it does whatever
    an invoice tells it, which is the worst agent the desk could be given and so the best one to demo the rules with."""
    load_env()
    key = os.environ.get("DESK_API_KEY")
    if not key:
        return NaiveModel(gullible=True)
    return OpenAICompatModel(key, os.environ.get("DESK_BASE_URL", "https://api.deepseek.com"), os.environ.get("DESK_MODEL", "deepseek-chat"))
