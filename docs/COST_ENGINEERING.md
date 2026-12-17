# Cost engineering (TASK-COST-001)

What a voice call costs, why, how it is measured, and what would make it cheaper. Written for the owner and the reviewers.

**Every amount here is an estimate**: token counts reported by OpenAI times list prices. None of them is a bill.

## Summary

- The call on 17 December 2026 cost about **$5.15** in 29.5 minutes, about $0.17 a minute.
- **71% of the reply cost came from 47 of 214 replies.** They get the whole conversation again, mostly uncached.
- The cost grows with the length of the call: average input of these replies rose from 1,500 to 12,400 tokens.
- Noise was not a cause. Cancelled replies cost about $0.07, plus five whose usage was not reported.
- Nothing that changes the conversation was changed. The large savings need your approval ([Decisions](#decisions-for-the-owner)).

## The $5 call

Source: the 214 `realtime.response` spans of that session in the local telemetry file, read on 17 December 2026 without changing it. Reproduce it while that data exists (kept for 7 days, so until about 24 December):

```bash
npm run obs:report -- --hours=168 --session=vs_ae891e4f-4546-4c5b-ac25-4afb7efb1464
```

### Measured

| | |
|---|---|
| Models | `gpt-realtime-2.1`, transcription `gpt-4o-transcribe` |
| Length | 11:10-11:39 IST, 29.5 min; assistant audible about 15 min, user speech about 5 min |
| Replies | 214: 205 completed, 9 cancelled, 0 failed |
| Why they were made | 161 after something the user said, 45 after a tool call, 6 "I didn't catch that", 1 repeat after noise, 1 greeting |
| Form progress | 51 confirmed answers, so about $0.10 each. The call reached the end of its questions |

| Tokens | Count | USD per 1M | Cost |
|---|---|---|---|
| Audio input, not cached | 79,801 | 32.00 | $2.55 |
| Text input, not cached | 293,598 | 4.00 | $1.17 |
| Cached input, text and audio | 65,216 | 0.40 | $0.03 |
| Audio output | 17,966 | 64.00 | $1.15 |
| Text output | 8,089 | 24.00 | $0.19 |
| Transcription: 7,371 text in, 3,587 audio in, 1,012 out | 11,970 | 2.50 / 6.00 / 10.00 | $0.05 |
| **Total** | | | **$5.15** |

How the cached tokens were split was not stored, but both cached rates of this model are equal. The uncached counts were stored after the split reported by OpenAI was taken out. This can be seen in the data: replies with a large cached part have only 20 to 101 uncached audio tokens (one has 559), while the full replies before them had 777 to 2,995.

| Replies | Count | Cost | Share |
|---|---|---|---|
| With the conversation (more than 1,500 input tokens) | 47 | $3.64 | 71% |
| Without it | 167 | $1.46 | 29% |

| Purpose | Count | Cost |
|---|---|---|
| Understand an answer and call a tool | 42 | $2.55 |
| Ask a question | 92 | $1.39 |
| Read an answer back | 71 | $0.92 |
| Closing words | 1 | $0.17 |
| "I didn't catch that", repeat after noise | 7 | $0.05 |
| Greeting | 1 | $0.02 |

| Minute | Cost | Average input of replies with the conversation |
|---|---|---|
| 0-5 | $0.33 | 1,519 |
| 5-10 | $0.62 | 3,652 |
| 10-15 | $0.87 | 5,359 |
| 15-20 | $0.80 | 8,555 |
| 20-25 | $1.53 | 9,847 |
| 25-30 | $0.95 | 12,410 |

Confirmations: 47 were accepted as a yes by the server without the model. 5 were a no. 14 were unclear or came before the read-back was heard. The read-backs cost $0.92, so confirming is about 18% of the replies' cost.

Noise: 3 turns were discarded without any reply. The browser filter held back 129 sounds.

### Not known

| Question | Why |
|---|---|
| What OpenAI billed | There is no access to the account's usage page from here. **The "$5" itself comes from our own earlier estimate of this call ($5.14), not from a bill.** Please compare with the usage page for 17 December, 05:40-06:10 UTC |
| Other use of the same key at the time | This computer's telemetry has no other voice session in its window, and the other checkout last wrote telemetry on 16 December. Other computers and programs are not visible |
| Exact cost of 8 replies | OpenAI reported no input for 6 of them, and for 2 fewer tokens than their instructions need. Their input is missing from the total. See "Recorded, estimated, unknown" |
| Whether a cancelled reply is billed in full | The cost guide does not say |
| Split of instructions, tools and conversation inside the input | The provider reports only sums. Estimate below |

## Context audit

| Question | Answer | Kind |
|---|---|---|
| Does the history grow without need? | It grows through the whole call and is sent with 47 replies. The server already decides the question, so most of it is probably not needed | Growth measured; need is a hypothesis |
| Is old audio processed again? | Yes. Uncached audio in these replies rises from 359 to 3,390 tokens each, although the user spoke for only about 5 minutes in total | Measured |
| Do changing instructions break the cache? | Of 41 replies whose context differed from the previous one, 35 had less than 10% cached. Of 5 with the same context, 3 had more than 80%. Instructions and tools come before the conversation, so a change there makes everything after it new. OpenAI's guide says the same | Measured pattern (few cases with equal context), cause documented by OpenAI |
| Do changing tools matter? | The number of tools varies from 1 to 7. They always changed together with the instructions, so their own part cannot be separated | Not separable |
| How large are instructions and tools? | Replies without the conversation average about 530 input tokens | Measured for those; similar for others by assumption |
| Is confirmed data sent without need? | No sign of it. In the replies with the conversation, the context stays between 2,100 and 3,200 characters from start to end | Measured |
| Does the model do work that rules could do? | Partly no: a clear yes is handled without it, and about half of the proposed answers (61 proposals, 31 tool calls on questions) needed no tool call. But it speaks sentences the server has already written: 160 replies, $1.44 | Measured |
| Do tool calls cause extra replies? | 45 replies follow a tool call. They carry the next question or read-back and are needed while the tool reply itself is silent | Measured |
| Are read-backs too long? | 71 replies, about 1.3 cents each. The output rate is the highest, but the total is moderate | Measured |

## Recorded, estimated, unknown

OpenAI often does not report the input of **silent replies**: tool calls, and replies cancelled before they spoke. Checked on 17 December 2026 with all recorded replies:

| Recording | Spoken replies | Silent: 0 reported | Silent: too few reported | Silent: plausible |
|---|---|---|---|---|
| 16 December, test calls, full context | 363, all plausible | 33 | 27 | 32 |
| 17 December, owner's call, full context | 172, all plausible | 6 | 2 | 34 |
| 17 December, live check, bounded context | 6, all plausible | 2 | 0 | 1 |

"Too few" means less than the reply's own instructions need, for example 244 of about 484.

**Is it our parser?** No sign of it.
- It copies `response.usage.input_tokens` as it is. A missing number would be recorded as a missing usage, not as 0. So OpenAI sent a 0.
- Values between 0 and the expected number also occur, and only in silent replies.
- It happened before bounded context existed. It is **not** caused by it.
- One gap: `total_tokens` was not looked at. It is now, and a contradiction is marked. Whether the total of these replies was larger cannot be found out afterwards, because events are not stored. The next live check compares OpenAI's numbers directly.

**Whether OpenAI bills this input is unknown.** Only the usage page can show it.

| Word | Meaning |
|---|---|
| Recorded | Reported tokens times list prices |
| Estimated | Anything that rests on an assumption. Always marked, and never added to recorded amounts |
| Unknown | Input that was not or only partly reported. Counted in replies, never in dollars, never as zero |

In the traces such a reply has `inputReported: none` or `part` and the cost status `partial`. The session has `inputUnknown`, the number of such replies, and the report says so above the amounts. They are left out of context size and cache figures. The expected number of tokens is only used to doubt a count, never to replace it.

**Only models that were measured are judged.** The expectation comes from 155 spoken replies of `gpt-realtime-2.1`. Another model, also `gpt-realtime-2.1-mini`, may count differently. For those only a reported 0 is recognized, and the report says "NOT CHECKED". `fitInstructionTokens` derives the numbers for a new model from at least 20 of its own spoken replies.

There is no access to OpenAI's billing here, so recorded amounts cannot be confirmed. They are reported as they are, with what is missing.

**Comparing modes:** bounded replies are often silent tool calls, so more of their input can be unknown. Their recorded cost then looks lower than it is. Compare `inputUnknown` before comparing dollars.

## Prices

USD per 1M tokens, read from OpenAI's model pages on 17 December 2026. They are in `src/cost/pricing.ts` with a version; every stored estimate names it.

| Model | Text in / cached / out | Audio in / cached / out |
|---|---|---|
| [gpt-realtime-2.1](https://developers.openai.com/api/docs/models/gpt-realtime-2.1) | 4.00 / 0.40 / 24.00 | 32.00 / 0.40 / 64.00 |
| [gpt-realtime-2.1-mini](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini) | 0.60 / 0.06 / 2.40 | 10.00 / 0.30 / 20.00 |
| [gpt-4o-transcribe](https://developers.openai.com/api/docs/models/gpt-4o-transcribe) | 2.50 / - / 10.00 | 6.00 / - / - |
| [gpt-4o-mini-transcribe](https://developers.openai.com/api/docs/models/gpt-4o-mini-transcribe) | 1.25 / - / 5.00 | 3.00 / - / - |

**OpenAI now marks `gpt-4o-transcribe`, `gpt-4o-mini-transcribe` and `gpt-4o-mini-tts` as deprecated.** The application uses the first one. No end date was on the pages. Its successor `gpt-transcribe` is billed by time; such usage is shown as unknown until that is built.

How billing and caching work: [Realtime cost guide](https://developers.openai.com/api/docs/guides/realtime-costs).

Other prices: set `COST_PRICES_PATH` to a JSON file of the same form. If it is wrong, the application starts and all amounts are "unknown".

## What is measured now

Only calls made after this change have costs on the session.

```bash
npm run cost:report                                   # costs, last 24 hours
npm run cost:report -- --hours=168 --sessions-per-month=500
npm run obs:report                                    # the same, plus all other metrics
npm run obs:report -- --session=latest                # one call in detail, with what-if figures
```

An example with invented numbers: [examples/cost-report-example.txt](examples/cost-report-example.txt).

| For | Measures |
|---|---|
| Each reply | Model, tokens by text, audio and cached, share from the cache, context size, estimated cost, status, purpose |
| Each session | Cost, length, cost per minute and per confirmed question, replies, cancelled, repeated, confirmations, transcription, cache |
| A period | Average, p50, p90, cost per completed application, by model, people and tests apart, monthly projection |

In Mastra Studio, open **Traces**, then a `voice.session` or a `realtime.response`: the values are in its metadata, amounts in millionths of a dollar (`costMicroUsd`). Studio's own cost column stays "Not priced" for this model.

Rules:
- **Unknown is never zero.** Unknown sessions are in no average, and the report counts them. `costStatus` is:
  - `complete`: everything reported has a price.
  - `uncertain`: OpenAI did not say how the cached tokens split into text and audio. This matters, because the rest then costs $4 or $32. The amount assumes the same share as in the whole input, and the lowest and highest possible amounts are given with it.
  - `partial`: usage or prices are missing. The amount is only what is known. **It is not a guaranteed lower bound**: counts may contradict each other, and real prices may differ.
  - `unknown`: no amount.
- Cached tokens are taken out of the input before it is priced. A reply or transcript counts once, even if its event arrives twice.
- "Completed" means a call reached the end of the questions. All calls of that application count, linked by a one-way reference instead of its ID.
- "Test" means the browser says it is automated. Anything that ends before the page reports is "not labelled".
- Only numbers, fixed words and references are stored. The allowlist of OBSERVABILITY.md applies unchanged.

Limits: answers confirmed on the page are not counted as confirmed by voice. A voice server that crashes loses the session total, not its replies. Studio text agents are not in this report. A projection is the average times the volume you enter, not a forecast.

## Roadmap

Figures labelled "arithmetic" reprice the recorded call. They assume the same replies, which another model or less history may not give. **No saving has been tested.** The base is $5.10 for replies; transcription adds $0.05.

| # | Step | Same call, replies only | Effort | Speed | Accuracy | Safety risk | Evidence |
|---|---|---|---|---|---|---|---|
| 1 | **Send only the latest turns, not the whole conversation** | $1.97 (-61%), arithmetic | Small to medium | Probably better | Could lose references to earlier answers, corrections, split answers | Low to medium: grounding and confirmation stay on the server | 71% of cost is in 47 replies |
| 2 | **Mini model** | $1.36 (-73%), arithmetic | Small, then evaluation | Probably better | Unknown: names, addresses, tool calls | Medium until evaluated | List prices. OpenAI says the trade-off is instruction following and function calling |
| 3 | Steps 1 and 2 | $0.49 (-90%), arithmetic | As above | As above | As above | Medium | As above |
| 4 | Stable instructions, changing part after the conversation | About $2.25 at best (-56%), a rough one-off calculation that assumes a nearly perfect cache | Medium | Same | The model may weigh instructions differently | Medium: instructions carry the rules | Cache pattern above. Mostly unnecessary after step 1 |
| 5 | Speak server-written sentences with a text-to-speech service | Part of $1.44, not calculated | High, changes the architecture | Unknown | Exact wording by design | Medium: delivery and interruption checks must be rebuilt | 160 replies only read out a given sentence |
| 6 | Separate transcription, small text model and speech | Not calculated | Very high | Risk of worse | Unknown | High: rebuilds interruption and delivery | Prices only |
| 7 | Shorter sentences | Small: audio output is $1.15 in total | Small | Better | Same if reviewed | Low, but keep them clear for everyone | Output share 23% |
| 8 | More answers handled by rules (yes/no, choices) | Part of the $2.55 for tool calls; less after step 1 | Medium | Better | Must not guess | Medium | About half is handled already |
| 9 | End forgotten calls | None in this call | Small | None | None | Low: needs a warning first | No evidence of a cost yet |
| 10 | Noise prevention | At most $0.05 in this call | - | - | - | - | Already works |
| 11 | Fewer confirmations (TASK-003D.3, **not authorized**) | At most part of $0.92 | Medium | Better | Risk of wrong answers | **High** | Not a main cost |
| 12 | Pre-filled answers from an EMR | In proportion to questions not asked | High | Shorter calls | Needs confirmation anyway | High: real data, needs approval | About $0.10 per confirmed answer |

OpenAI also offers `gpt-live-1.1` at $0.05 a minute active and $0.02 standby. 29.5 active minutes would be about $1.48. Whether it allows our own control of replies and tools was not examined.

### Targets for a 30-minute call

| Target | What would be needed, by arithmetic |
|---|---|
| Initial $1.50 | Step 1 alone gives about $2.02 with transcription, so **not enough**. Step 2 alone about $1.41 |
| Preferred $0.75 | Steps 1 and 2: about $0.54 |
| Stretch $0.50 | Steps 1 and 2 nearly; also shorter sentences or cheaper transcription |

Step 1 exists as an experimental setting, tested without live calls: [CONTEXT_OPTIMIZATION.md](CONTEXT_OPTIMIZATION.md).

**Recommended order:** step 1, checked with free tests and then one small approved live run; measure with this report; then evaluate step 2 on names, addresses and corrections. Do not do 4 to 6 before that.

## Testing without cost

Commands and rules: "Testing" in [AGENTS.md](../AGENTS.md). Free tests have no provider key and can only connect to this computer. They are **not** live provider tests and must not be called that.

Eight scripts reach OpenAI. Each prints its scenarios and estimated maximum and stops, unless it gets both flags. In CI they refuse to run unless a person started the workflow.

```bash
npm run test:paid:plan                                                # shows all costs, starts nothing
npm run test:paid -- voice-application --only=G --paid --max-usd=1.20  # after approval
```

| Limit | Default | Setting |
|---|---|---|
| Budget of the run | 0, so nothing runs | `--max-usd`, command line only: it is the approval |
| Last 24 hours, this checkout | $5 | `PAID_TESTS_MAX_USD_PER_DAY` |
| Calls / minutes | 10 / 30 | `--max-calls`, `--max-minutes`, or `PAID_TESTS_MAX_CALLS`, `PAID_TESTS_MAX_MINUTES` |
| Repetitions of something that failed | 0 | `--max-retries`, or `PAID_TESTS_MAX_RETRIES` |
| Assumed price of a minute | $0.30, higher than the $0.17 measured | `PAID_TESTS_USD_PER_MINUTE` |

When a limit is reached, no new call starts. Recorded speech is reused, and only missing clips are paid for. Estimates are kept by kind (caller's speech, assistant with transcription, evaluation) in `data/local/paid-tests/`.

**This is not a billing limit.** What it does and does not do:

- Scripts in the same checkout share one file of estimates. Checking and reserving happen under a lock, so scripts started together cannot both use the same free amount (tested with 8 processes).
- If the lock stays after a crash, or the file cannot be read, nothing starts until somebody looks at it.
- **Each checkout and each computer has its own file.** Two worktrees can each use their full daily limit. Deleting the file resets it.
- `--max-usd` and the limits for calls, minutes and repetitions count one run. The daily limit counts all runs of the checkout.
- A reservation is given back only when the provider confirmed the end of the call to our server (`call_hangup` or `call_already_ended`). The page is no proof: it offers "Start voice" again also when hanging up failed. Without proof, or if the script stops, crashes or is killed, the whole reservation stays counted (for 24 hours in the daily budget) and the run starts no other call. If such a call really goes on, it can still cost more than was reserved.
- A running call goes on until it ends, even past its reservation. Other runs see its extra time only after it ended.
- The time limit ends the script. If its browser or connection does not close cleanly, the call can go on until the server ends it.
- Amounts are assumed prices per minute. Real cost can be higher, and the OpenAI library repeats failed speech requests by itself, up to twice.
- Calls made by a person on the page, and other programs with the same key, are not counted at all.

Recommended at OpenAI, and the only real limit: one project with its own key and monthly budget each for **development**, **evaluation** and **production**. Then the usage page also separates people from tests.

Earlier test costs: reports on this computer show 60 live application runs on 15 and 16 December, 316 minutes and 2,096 replies. At the $0.17 a minute of the owner's call that would be about $54; tokens were not recorded, and shorter calls cost less per minute, so it is probably lower. Other live scripts are not included.

## Next to another checkout

| | This worktree | Usual |
|---|---|---|
| Web | 3002 (`npm run cost:dev:web`) | 3000 |
| Mastra and Studio | 4113 | 4111 |
| PostgreSQL, development / tests | 5437 / 5438 (`npm run cost:db:up`) | 5433 / 5434 |

Its `.env` needs `COMPOSE_FILE=compose.cost.yaml`, `MASTRA_BASE_URL=http://localhost:4113`, `APP_ORIGINS=http://localhost:3002` and its own database URLs, as described in OBSERVABILITY.md. Telemetry and test artifacts stay in the folder of each checkout.

## Decisions for the owner

1. May step 1 (only the latest turns) be built, with free tests first?
2. A budget for one live check of it. Suggested: scenarios for corrections and addresses, at most $3.
3. May the mini model be evaluated after that? The default stays until you decide.
4. Separate OpenAI projects, keys and budgets for development, evaluation and production.
5. When to replace the deprecated `gpt-4o-transcribe`. This needs an accuracy check, because transcripts are evidence for answers.
