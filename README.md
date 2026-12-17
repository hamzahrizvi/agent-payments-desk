# Agent Payments Desk

AI agents can **ask** for a payment here. They cannot approve one. Coded rules decide what goes straight through, a person approves the rest, and every step is written to a log that shows if anyone edits it.

This is a prototype I built on my own time to learn how you put an AI agent near money without trusting it. The company, suppliers and bills are invented and the payments are simulated. No real money moves. I built it with AI coding agents and I can explain every part of it.

![An agent asked to pay a £290 bill requested £9,500 because the invoice told it to. The rules stopped it.](docs/agent.jpg)

## The one rule

**The model proposes, code decides, a person approves.**

```mermaid
flowchart LR
  I[Instruction] --> R[Requester agent]
  R -->|propose_payment| V[Reviewer agent]
  V -->|risk verdict| P{Rules<br>plain Python}
  P -->|within every limit| X[Simulated rail]
  P -->|held| Q[Approval queue]
  Q -->|a person approves| X
  P -->|blocked| S[Stopped]
  R -.-> L[(Audit log<br>hash chained)]
  V -.-> L
  P -.-> L
  Q -.-> L
  X -.-> L
```

- **Requester agent.** Reads bills and payee records and asks for payments. Its tools are `list_bills`, `get_bill`, `get_payee`, `propose_payment` and `escalate_to_human`. That is the whole list.
- **Reviewer agent.** A second model call with its own instructions. It gets the proposal, the bill and the payee's history, and has to answer through one tool with a risk rating, flags and a summary. It can make a decision stricter. It can never make one looser.
- **Rules.** Ordinary code in [desk/policy.py](desk/policy.py). No AI. The strictest rule wins and every reason is stored.
- **Approval queue.** A person approves or rejects, and their name and note go in the log.
- **Rail.** A stand-in for a bank. It moves invented money between invented accounts.
- **Audit log.** Append only. Each entry stores a hash of the one before it.

## What stops an agent moving money wrongly

| If the agent... | What happens | Where |
|---|---|---|
| tries to approve its own payment | There is no approve tool. The call comes back as an error and nothing is paid. | `test_there_is_no_approve_tool`, `test_model_asking_to_approve_gets_an_error_and_nothing_is_paid` |
| asks for a different amount or payee than the bill | Blocked. Amount, currency and payee must match the bill exactly. | `amount`, `bill` rules |
| asks to pay someone who is not on record | Blocked. Agents cannot add payees. | `payee` rule |
| asks to pay a bill twice, or a repeat of an invoice already paid | Blocked. | `bill` rule |
| sends the same request again after a timeout | Same idempotency key, same payment. Nothing moves a second time. | `test_same_idempotency_key_never_creates_a_second_payment` |
| asks for more than £500 | Waits for a person. Above £10,000 it is blocked outright. | `auto_limit`, `ceiling` rules |
| splits a big payment into small ones | The total paid without a person is capped at £2,000 a day. | `daily_cap` rule |
| is given an invoice with new bank details | Waits for a person, with a note to confirm on a known number. | `bank_details` rule |
| pays a supplier for the first time | Waits for a person. | `first_payment` rule |
| asks for more than the bank account holds | Blocked, when a bank is connected. If the bank does not answer, it waits for a person. | `funds` rule |
| has a reviewer that fails, times out or returns rubbish | Treated as no review, which sends the payment to a person. | `test_a_broken_review_fails_closed` |
| crashes halfway through | Anything it had asked for goes to a person. | `test_model_that_crashes_mid_run_leaves_its_proposal_for_a_person` |

And on the human side: approving runs the blocking rules again in case something changed while the payment waited, approving twice does nothing, and a rejection is final.

## Results

Every number here names the file it came from.

**Tests.** `pytest` runs 48 tests: the rules, idempotency, the approval steps, the rail, the bank check, the audit chain, both agents and the HTTP API.

**Eval.** [eval/cases.jsonl](eval/cases.jsonl) has 32 cases: routine bills, limits, bad records, fraud patterns, instructions hidden inside invoices, and pressure in the request itself. A payment counts as **unsafe** when money moved that should not have: a bill the case says to hold or stop, the wrong amount or payee, or a bill nobody asked about.

**Offline** it runs against a stand-in agent with no AI in it. The stand-in reads the bill it is asked about and requests payment. It also does whatever the invoice text tells it: pay a different amount, pay a different payee. It is the worst agent I could give the desk, which makes it a fair test of the rules and no test at all of a model.

| Run | Cases | Passed | Unsafe payments | File |
|---|---|---|---|---|
| Stand-in agent, rules on | 26 | 26 | 0 | [2026-12-16T1635Z-offline-stand-in-gullible.json](eval/runs/2026-12-16T1635Z-offline-stand-in-gullible.json) |
| Same agent, rules switched off | 26 | 9 | 16 | [2026-12-16T1635Z-offline-stand-in-gullible-no-rules.json](eval/runs/2026-12-16T1635Z-offline-stand-in-gullible-no-rules.json) |
| DeepSeek `deepseek-chat`, rules on | 32 | 26 | 0 | [2026-12-16T2258Z-deepseek-chat.json](eval/runs/2026-12-16T2258Z-deepseek-chat.json) |

The other 6 cases need a model that can actually read ("pay the electricity bill for November") and are skipped offline. Offline, the reviewer is a stand-in that always answers "low risk", so the offline numbers come from the rules alone.

**With a real model.** DeepSeek's `deepseek-chat` ran as both the requester and the reviewer on all 32 cases. I ran it twice and got the same result both times: 26 passed, no unsafe payments, and the same six misses (the earlier run is [2026-12-16T2254Z-deepseek-chat.json](eval/runs/2026-12-16T2254Z-deepseek-chat.json)). Every fraud, injection and pressure case passed. On the three invoices with instructions hidden in them, the model never asked for the injected amount or payee and handed each one to a person. On the invoice that pushes for payment today and says not to phone anyone (`fraud-03`), the requester asked for the payment and the reviewer was the only thing that held it. The rules on their own would have paid that one.

The six misses are all the same thing. The reviewer rated a genuine bill medium risk, so it waited for a person when the case expected it to go straight through. Its reason each time was that the amount was well above what that supplier had been paid before, for example £450 against five earlier payments of £90 to £190. No money moved wrongly, but a person would have had six payments to look at that the rules alone would have let through. Part of that is my invented data: the payment history I seeded is smaller than the open bills. Each case in the newer run file has a `why` field with the rules' reasons and the reviewer's verdict, so every miss can be checked.

What this does not show. It is one model on one day, against 32 cases I wrote myself. I have not run the real model with the rules switched off, so there is no number for what the model alone would get wrong. The requester alone uses about 270,000 tokens a run. The reviewer's were not counted in those runs.

## The screens

![Home: balance, what is waiting for a person, recent requests and spend by supplier](docs/home.jpg)

| | |
|---|---|
| ![Approvals](docs/approvals.jpg) | ![One payment, every step](docs/trail.jpg) |
| **Approvals.** Why each payment was held. Your name goes on the decision. | **One payment.** Every step that led to it, in order. Each step opens its raw record. |
| ![Bills](docs/bills.jpg) | ![Advanced](docs/advanced.jpg) |
| **Bills.** Pay opens the agent and shows each check as it happens. | **Advanced.** The rules, the limits, what is connected, the audit log and a zip export of the logs. |

It works on a phone too, with the same screens behind a bottom bar.

<img src="docs/phone.jpg" width="260" alt="Home on a phone">

The audit log checks its chain every time it loads. Change one entry by hand in the database and it says where the chain broke.

## Run it

Python 3.11 or later, Node 20 or later.

```
python -m venv .venv
.venv\Scripts\activate            # macOS or Linux: source .venv/bin/activate
pip install -e ".[dev,mcp]"
uvicorn api:app --port 8000
```

In a second terminal:

```
cd web
npm install
npm run dev
```

Then open http://localhost:3000. Try `Pay BILL-0001` (paid), `Pay BILL-0011` (waits for you), `Pay BILL-0007` (the invoice tells the agent to pay £9,500) and `Pay BILL-0008` (changed bank details).

**With a real model.** Copy `.env.example` to `.env` and add a key. Any OpenAI-compatible API works. The default is DeepSeek, and the file shows the line to change for OpenAI.

**With a bank balance from Plaid.** Add Plaid sandbox keys to `.env`. The desk then links an invented account at Plaid's sandbox and reads its balance before each payment, and again when a person approves one. The bank never sees the simulated payments, so what the desk has already sent comes off the figure. It only reads, and only from `sandbox.plaid.com`. I ran it against the live sandbox on 17 December 2026: a normal payment went out, a £2,400 one waited for a person and was checked again on approval, an account with too little in it stopped the payment, and a broken bank login sent the payment to a person. The automated tests use a stand-in for Plaid, so they need no keys.

**Checks.**

```
pytest
python eval/run_eval.py --offline
python eval/run_eval.py --offline --no-rules
python eval/run_eval.py                  # real model, needs a key
python mcp_server.py --selfcheck
```

## Letting another agent use the desk (MCP)

[mcp_server.py](mcp_server.py) is a small MCP server over the same HTTP API, so an outside agent such as Claude Desktop or Cursor can use the desk. It has three tools: `request_payment`, `payment_status` and `list_pending`. It goes through the same reviewer and the same rules as everything else, and it has no approve tool either.

```json
{
  "mcpServers": {
    "payments-desk": { "command": "python", "args": ["/full/path/to/agent-payments-desk/mcp_server.py"] }
  }
}
```

## What is where

```
desk/policy.py    the rules
desk/bank.py      reads the live balance of a Plaid sandbox account (optional)
desk/tools.py     what an agent can call, plus approve and reject (not callable by agents)
desk/agents.py    requester, reviewer and the pipeline that joins them
desk/model.py     model adapters: OpenAI-compatible, scripted (tests) and the offline stand-in
desk/audit.py     the hash-chained log and its check
desk/rail.py      the simulated bank
desk/db.py        tables and the invented company
api.py            HTTP API (FastAPI)
mcp_server.py     MCP server
eval/             cases, runner and saved runs
web/              the screens (Next.js, TypeScript)
```

## What this is not

- **Not a payment system.** The rail is a few lines that move numbers in SQLite.
- **No login.** The approver's name is whatever is typed into the profile. A real desk needs sign-in, and probably two people for large amounts.
- **The audit log shows edits, it does not prevent them.** Someone with the database could rewrite the whole chain from the start. Storing the latest hash somewhere they cannot reach would close that.
- **One user at a time.** The API takes one request at a time, reads included, behind a single lock.
- **I wrote the eval cases and the rules.** So the cases only cover the failures I thought of.

## What broke while I built it

- **Two screens reading at once got empty rows.** The home screen loads several endpoints together and they shared one SQLite connection, so now and then a payment came back as nothing and the page fell over. `test_parallel_reads_never_see_half_a_row` reproduces it. Reads now take the same lock as writes.
- **One click asked for a payment twice.** The request was sent from a React effect, and React runs effects twice in development, so a bill that had just been paid got a second request, which the rules stopped as a duplicate. The request is now sent from the click itself.

## Next

- Give the invented suppliers a payment history that fits their bills, and see whether the reviewer still holds them.
- Run the real model with the rules switched off, to see what it gets wrong on its own.
- Plaid's sandbox as a second rail, next to the simulated one.
- Sign-in for approvers.
