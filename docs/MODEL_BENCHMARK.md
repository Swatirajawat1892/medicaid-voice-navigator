# Model and reasoning effort benchmark (TASK-COST-003)

Which is the cheapest realtime configuration that is still reliable? Target: $0.50-0.75 for 30 minutes. For the owner and the reviewers.

**Status: prepared. No live call has been made, so there are no results.** The application's defaults are unchanged.

## Checked against OpenAI's documentation and the SDK (2026-12-17)

| | `gpt-realtime-2.1-mini` | `gpt-realtime-2.1` |
|---|---|---|
| Text: input / cached / output, USD per 1M tokens | 0.60 / 0.06 / 2.40 | 4.00 / 0.40 / 24.00 |
| Audio: input / cached / output | 10.00 / 0.30 / 20.00 | 32.00 / 0.40 / 64.00 |
| Reasoning effort | "configurable" | "configurable" |
| Tools, caching | Yes | Yes |

- Efforts in openai@7.74.0: `minimal`, `low`, `medium`, `high`, `xhigh`. Default: `low`. So `gpt-realtime-2.1` with `low` should behave like the application today.
- OpenAI about the small model: the trade-off "tends to be intelligence related to instruction following and function calling". That is what this application depends on most.
- Higher effort "can increase latency and output token usage".

**Not stated:** which efforts each single model accepts, whether a reply's effort overrides the session's, and how reasoning tokens appear in the usage. The first two are checked in every call.

Sources: [gpt-realtime-2.1](https://developers.openai.com/api/docs/models/gpt-realtime-2.1), [gpt-realtime-2.1-mini](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini), [client events](https://developers.openai.com/api/reference/resources/realtime/client-events), [costs](https://developers.openai.com/api/docs/guides/realtime-costs).

## Settings

| Setting | Values | Default |
|---|---|---|
| `OPENAI_REALTIME_MODEL` | as before | `gpt-realtime-2.1` |
| `OPENAI_REALTIME_REASONING` | `minimal`, `low`, `medium`, `high`, `xhigh` | Not set: nothing is sent |

The server does not start with an effort for a model that is not known to take one. If an effort is set, it is sent with the session and with every reply.

**Requested is not effective.** The provider reports its session configuration at the start. Model and effort are read from it and compared: `effectiveModel`, `effectiveEffort` and `configAgreement` in the trace of the session. "Not reported" is not agreement. The live check ends at once if something else is used, and a result whose configuration was not reported does not count.

## Configurations, cheapest first

| Order | Name | Model | Effort |
|---|---|---|---|
| 1 | `mini-minimal` | Mini | minimal |
| 2 | `mini-low` | Mini | low |
| 3 | `mini-medium` | Mini | medium |
| 4 | `large-minimal` | 2.1 | minimal |
| 5 | `large-low` | 2.1 | low |
| - | `today` | 2.1 | not sent (low) |

Not all of them are run. Each needs a reason from the one before and its own approval. Full context, audio input and everything else stay as they are.

A comparison may differ in **one** variable; the code refuses others.

| Comparison | Shows the effect of |
|---|---|
| `mini-minimal` and `mini-low`; `mini-low` and `mini-medium`; `large-minimal` and `large-low` | Effort |
| `mini-minimal` and `large-minimal`; `mini-low` and `large-low` | Model |
| The chosen one with full and with bounded context | Context |
| The chosen one with audio and with checked transcripts (`VOICE_INPUT_MODE=text`, exists already) | Input |

## What arithmetic says, before any call

The owner's 29.5-minute call, with the same recorded tokens and other prices. Transcription ($0.05) is included. The input of 8 replies is unknown and missing in every figure.

| | Full context | Bounded context |
|---|---|---|
| `gpt-realtime-2.1` | $5.15 | about $2.02 |
| `gpt-realtime-2.1-mini` | about $1.41 | about $0.54 |

By arithmetic only Mini **with** bounded context reaches the target. Mini alone does not, and neither does bounded context alone. Another model or effort will not produce the same tokens, so this only shows where to look.

## Running it

```bash
npm run test:paid:plan -- bounded-context --config=mini-minimal --only=correction             # costs; starts nothing
npm run test:paid:plan -- bounded-context --config=mini-minimal --only=correction --rehearse  # free: everything but the call
npm run test:paid -- bounded-context --config=mini-minimal --only=correction --paid --max-usd=N   # after approval of exactly this
```

The dialogues and checks are those of [CONTEXT_OPTIMIZATION.md](CONTEXT_OPTIMIZATION.md). Expected costs use the assumed $0.30 a minute for every model, so they are too high for Mini.

**Limits**
- One call per scenario says little. How often something has to be repeated before it counts is not decided.
- Whether OpenAI reported too few input tokens cannot be judged for Mini until it has been measured (COST_ENGINEERING.md).
- There is no access to OpenAI's billing. Amounts are estimates from reported tokens.

## Not decided yet

The owner's task description ended in the middle of section 4. Open: measures and pass limits, number of repetitions, scenarios and budget of the live runs, what decides about the next configuration, and what is to be delivered.

## Next to another checkout

Web 3006, Mastra 4116, PostgreSQL 5443 and 5444 (`npm run benchmark:db:up`, `compose.benchmark.yaml`).
