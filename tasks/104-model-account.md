# 104: The model account refuses: hold, say it once, go on when it works

## Why

If the model account runs out of credit in the night (or its key stops working, or the provider is
overloaded for an hour), every Tirion run ends in seconds with exit 1. `classify` in
`packages/tools/src/tirion/worker.ts` calls that `failed`, so each module burns its attempts at once
and is parked: the night is lost for a cause that is not the repositories'. The run also reports no
cost, so the whole reservation is booked as spent, and the night ends on a budget it never used.

Nothing in the crew handles this today. The network wait (task 096) is the pattern to follow:
`packages/core/src/network.ts`, `putBackable`, `networkWaits`, `controller.network_put_back` in
`packages/crew/src/night.ts`, `night.network.test.ts`, `networkLine` in `packages/report`.

## What Tirion really prints

Recorded on 22 December 2026 with a made-up key, `--format jsonl`, exit code 1:

```
{"type":"service_recovery","data":{"recovery":{"operation_id":"…","service":"provider","operation":"completion","state":"failed","cause":{"category":"authentication","phase":"response","execution":"rejected_before_execution","committed_output":false,"http_status":401},"last_failure":{"category":"authentication","phase":"response","execution":"rejected_before_execution","committed_output":false,"http_status":401},"last_action":"stop","attempts":0,"delay_ms":0,"next_action":"sign_in"}},"ts_unix_ms":1797951286584}
{"type":"pricing_status","data":{"status":{"provider":"anthropic","providerProfile":"anthropic","model":"claude-haiku-5-5","pricing":{"origin":"models_dev_reference","estimateOnly":false,"accountingUnavailable":false},"referenceInputUsdMicrosPerMtok":100000,"referenceOutputUsdMicrosPerMtok":500000,"unpricedReason":"the provider returned no token counts or charged amount","accountingAvailable":false,"pinRateConfigPath":["base_model_facts","anthropic:claude-haiku-5-5"],"refusedBeforeTokens":true}},"ts_unix_ms":1797951286591}
{"type":"failed","data":{"message":"provider request failed: Anthropic rejected request (authentication_error): invalid x-api-key. The Anthropic API key was rejected. Store a valid key with `tirion auth set anthropic`, or update the credential row in /config. (request_id req_X)","session_cost":{"input_tokens":null,"output_tokens":null,"estimated_usd_micros":null,"pricing_coverage_unknown":true,"provider_request_attempts":1},"outcome":{"status":"failed"}},"ts_unix_ms":1797951286795}
{"type":"session_usage","data":{"cost":{"input_tokens":null,"output_tokens":null,"estimated_usd_micros":null,"pricing_coverage_unknown":true,"provider_request_attempts":1},"cost_scope":"session"},"ts_unix_ms":1797951286896}
{"type":"run_outcome","data":{"outcome":{"status":"failed"}},"ts_unix_ms":1797951286896}
```

stderr:

```
tirion: session sess_X
error: provider request failed: Anthropic rejected request (authentication_error): invalid x-api-key. The Anthropic API key was rejected. …
  next: fix the credential, then retry it in the session with `tirion --resume sess_X`
```

So a session id exists although nothing ran. We have no recording of an empty account. What is known
for it: the API documents `billing_error` with HTTP 402; Tirion's own help lists `billing_error`,
`insufficient_quota`, `enforced_spend_limit_reached`, `billing_hard_limit_reached`,
`credit_balance_exhausted`, `quota_exceeded` and codes ending in `spend_limit_exceeded`, and its
program holds the phrases `credit balance is too low` and `The account's billing or credit balance
stopped the request`. Say in a comment which parts were recorded and which come from the documentation.

## What to do

1. Recognise it in the worker. A run that did not exit 0 and whose provider refused the account gives
   the outcome kind `retry` with a new optional field `accountRefused: { cause, detail }`, `cause` one
   of `credit`, `credentials`, `unavailable`.
   - Read the structured `service_recovery` event first (`service: "provider"`, `state: "failed"`):
     HTTP 401 or category `authentication` is `credentials`; HTTP 402 is `credit`. Then the error codes
     and phrases above, looked for only in Tirion's own `failed` message and its `error:` line of
     stderr, never in what the model or a command wrote.
   - `unavailable`: exit 75 that is still there after the worker's own `MAX_RETRIES`, and HTTP 429,
     500, 503 or 529 in the last failed `service_recovery`.
   - `credit` and `credentials` are not retried by the worker: another try in 30 seconds is refused too.
   - A run that made changes or reported a cost above zero before the refusal keeps the session id, so
     the same session can be resumed as the retry path does today.
   - Everything unknown stays `failed` as today. A permission refusal, a cost cap and a wrong model name
     are not account refusals.
2. Money. When the provider refused before any token (`refusedBeforeTokens: true`, no token counts, no
   cost), settle what earlier runs reported (0 when none did), not estimated. Never the reservation.
3. No attempt and no environment retry is counted: in the Migrator and in the test-keeper the refusal
   goes up to the controller as an outcome of its own (`accountRefused` on `ModuleOutcome`), and the
   module keeps its checkpoint, its patch and its place.
4. The controller holds. On the first refusal: `controller.account_refused` once (`cause`, `detail`, no
   secret), the module is put back unended (`controller.account_put_back`), modules in work go on with
   the steps they can do, nothing new starts. Every `accountLookMs` (default 10 minutes) one waiting
   module is let through as the test: when its Tirion run is accepted, `controller.account_back` with
   the time it was held, and the free places fill again; when it is refused, it is put back and the
   hold goes on. No other request is made to the provider. "Accepted" is the first Tirion run of that
   module that ends without `accountRefused`, or its session's first reported tokens, whichever the
   code can know first. A module that ends without needing Tirion decides nothing: the next one is let
   through at once.
   - The window's end, the budget and a stop act at once during the hold.
   - Put-backs for the account have no limit per module, because only one module is tried per look.
     Take the waiting modules in turn, so one bad module cannot be the test for ever.
   - A process started again reads an open hold from the night's events and goes on with it, without a
     second `account_refused` event or message. A put-back keeps the crash retries as the network's does.
   - The heartbeat says `waitingFor: "model account"` and since when.
   - Network and account can be gone at once: the network wait comes first.
5. Tell the person once per hold, in the chat, through `effect()` as the approval message is sent, with
   a key of its own for that hold: what stopped, since when, what to do (`credit`: add credit;
   `credentials`: store a working key; `unavailable`: nothing, the crew waits), and that the crew goes
   on by itself. A failed message is an event, never a stop. No key, no request id.
6. Say it in the night's plain log (a line for each new kind), in the Morning Report next to the
   network's line (how often, how long, cause), and leave both out when it did not happen.
7. The dashboard shows the hold where it shows the crew's state, if it already reads the heartbeat;
   otherwise leave the dashboard alone.

## Tests

With fakes, no network, no keys, clock injected:

- the recorded output above gives `retry`, `accountRefused.cause` `credentials`, cost 0, not estimated,
  one Tirion run (no worker retry);
- HTTP 402, `billing_error`, `credit balance is too low` give `credit`; the same phrase inside the
  model's text or a tool's output does not;
- exit 75 four times gives `unavailable`;
- a night of three modules on an account that refuses twice and then works: three modules end as they
  would have, no attempt counted, one `account_refused`, one `account_back`, one chat message, spent 0
  for the refusals;
- the process killed during the hold and started again: still one event and one message, and the night
  goes on;
- the window ends during the hold: the night ends `window_end`, the modules carried over, not parked;
- a refusal in the test-keeper is held in the same way;
- the Morning Report and the plain log with and without a hold.

## Rules

- No command substitution in commands. Do not commit. Do not edit `docs/` or `.env.example`.
- Strict types, no `any`, no second copy of the network code where it can be shared.
- Run only the test files you touch, then `pnpm typecheck` and `pnpm lint`.
