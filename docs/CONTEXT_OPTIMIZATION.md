# Bounded context (TASK-COST-002)

**Experimental and off by default.** Each reply gets only the parts of the conversation it needs, instead of all of it. For the owner and the reviewers.

| | |
|---|---|
| Turn on | `VOICE_CONTEXT=bounded` in `.env`, then restart `dev:mastra` |
| Turn off (rollback) | Remove the line, or `VOICE_CONTEXT=full`. Nothing is stored that has to be changed back |
| Tested | With a mocked provider only. **No live call has been made in this mode** |
| Not changed | Models, transcription, confirmations, read-backs, interruption, grounding, database |

## Why

In the call of 17 December, 47 of 214 replies got the whole conversation again and made up 71% of the replies' cost ([COST_ENGINEERING.md](COST_ENGINEERING.md)). The other 167 replies already worked without it: they say one sentence that the server wrote. This mode is about the 47.

## What a reply gets

The server decides this from its own state for each reply. It is not "the last N messages".

| Needed | Where it comes from |
|---|---|
| Current question, whose it is, expected answer, household | Application, in the instructions (as before) |
| Related confirmed answers, pending values | Application (as before). New: other values that were noted but are not asked about now |
| Answers that could be corrected | Application (as before). New: the four confirmed most recently, for "that last one is wrong" |
| Address parts heard so far, and what is missing | Server's collector. New in the instructions |
| "Your last reply was cut off" | Playback state. New |
| What the user just said | Reference to that audio |
| Earlier turns about the same question: spelling, address, split answers, denied read-backs | References to every turn since the question came up, up to 12 |
| The assistant's last words | Reference, only when the reply is free or was cut off |
| Tool calls since the user's last turn | References, each call together with its result |

The model is also told that it sees only a part, and to ask again instead of guessing.

### How it is sent

`response.create` with `input` as a list of `item_reference`. The SDK describes it: "Using this field creates a new context for this Response instead of using the default conversation", and it "can include references to items that previously appeared in the session using their id". The items stay in the provider's conversation, so a fallback is always possible.

**Not stated in OpenAI's documentation:** whether audio and tool items can be referenced, how a missing item is reported, and whether the cache works for such input. Only a live call can show this.

## When everything is sent after all

| Reason | When |
|---|---|
| `asks_about_conversation` | "What did I say earlier?" |
| `earlier_reference` | "Same as before", and the application has no answer of that kind |
| `too_many_turns` | More than 12 turns about one question |
| `turn_unavailable`, `tool_item_unavailable` | The item is not known. A call is never sent without its result |
| `provider_rejected` | OpenAI refused the selection. The same reply is requested once more with everything, unless the user is speaking |
| `switched_off` | Two selections were refused: the rest of the call uses everything |

Every case is counted with its reason, in Studio and in `npm run cost:report`. Rate limits and similar errors do not cause a larger request.

## Why this is as safe

- Nothing about saving changed. Values are still checked against **all** accepted turns on the server, and a confirmation still needs a delivered read-back and the user's own yes.
- With less context the model can misunderstand or ask again. It cannot make the server accept something that was not said. Example: "the same address as Maria" is refused in both modes, and the user is asked to say it.
- Rejected noise and removed numbers are never referenced.

## Results

### Tests (measured)

| Check | Full | Bounded |
|---|---|---|
| Unit tests | 1,192 passed | 1,192 passed |
| PostgreSQL tests | 106 passed | 106 passed |

`npm run test:bounded` runs both suites in bounded mode. 55 of the unit tests are new. They were written before the implementation and failed without it. They cover every case in the task. One gap was found this way: when one answer of a group was corrected, the other pending one was only visible in the conversation. The server now states it.

With the setting off, a scripted call of up to 130 turns sends exactly the same 199 events as the commit before (same SHA-256).

### Before and after (estimates)

`npm run context:compare` runs the same synthetic callers in both modes. The controller, backend and form are real; the provider is mocked. **The saved commands were identical in every case.**

| Input tokens | Full | Bounded |
|---|---|---|
| **One person, 92 turns:** replies that are not one given sentence, average | 2,786 | 831 |
| First / last quarter of them | 1,189 / 4,591 | 788 / 873 |
| **Four people and a job, 336 turns:** average | 7,938 | 905 |
| First / last quarter | 1,938 / 14,204 | 824 / 921 |
| Largest input of one reply | 15,177 | 1,076 |
| **Questions, corrections, references, 130 turns:** average | 3,291 | 934 |
| Largest input / without fallback | 6,548 | 4,574 / 979 |

| Estimated cost | Full | Bounded | |
|---|---|---|---|
| One person: completed application | $1.87 | $0.96 | 49% less |
| per confirmed answer | $0.046 | $0.024 | |
| Four people: completed application | $11.76 | $3.26 | 72% less |
| per confirmed answer | $0.073 | $0.020 | |
| Corrections and references (not finished) | $2.71 | $1.31 | 52% less |

Whole conversation in bounded mode: 0, 0 and 1 reply (`asks_about_conversation`).

How the estimate works, and its limits:
- Text: 0.221 tokens per character plus 13, fitted to 155 replies of the recorded call (largest error 38 tokens). Tool definitions are assumed to have the same rate. Audio: OpenAI's 10 and 20 tokens per second, at an assumed 2.5 words per second.
- Nothing is counted as cached. In the recorded call about 16% of the input with the conversation was, so the real difference is somewhat smaller.
- The mocked caller answers clearly, and the mocked model always calls the right tool. **This says nothing about how well the real model understands with less context.**

**Your recorded call:** with about 1,160 input tokens in those 47 replies, it would have cost about **$2.02 instead of $5.15**. This is arithmetic. The $1.50 target is not reached by this alone.

### Speed

Not measured in this mode. In the recorded call, tool replies with less than 4,000 input tokens took 1.06 s (median, n=13), larger ones 2.09 s (n=29). Less context may be faster, but the larger ones also came later in the call, so this is only a hint.

## Proposed live check (not run, needs approval)

Free tests are not enough here: they cannot show what OpenAI accepts, nor how well the real model understands. Each step needs its own approval ("Testing" in AGENTS.md). Maximum amounts use the assumed $0.30 a minute. They are estimates, not a billing limit.

| Step | What | Minutes | Maximum |
|---|---|---|---|
| 1 | One short call: does OpenAI accept references to audio and tool items? | 2 | $0.60 |
| 2 | `test:paid -- voice-application --only=B`: a second job, a correction | 5 | $1.50 |
| 3 | `--only=G`: addresses and ZIP codes | 4 | $1.20 |
| 4 | Slowly spelled names, "change Lucia's birthday", "same as before". **This scenario has to be written first** | 3 | $0.90 |
| | **All** | **14** | **$4.20** |

At the $0.17 a minute of the recorded call this would be about $2.40.

- **Stop after step 1** if a selection is refused. Then references do not work as needed, and the other steps would only test the fallback.
- **Stop** at any wrong or unconfirmed value that is saved.
- Success: all checks pass, no `provider_rejected`, no more repeated questions than in full mode, largest input without a fallback below 2,500 tokens.
- Then one call by the owner with a microphone, and `npm run cost:report` to compare both modes.

## Next to another checkout

Web 3003 (`npm run context:dev:web`), Mastra 4114, PostgreSQL 5439 and 5440 (`npm run context:db:up`). In `.env`: `COMPOSE_FILE=compose.context.yaml`, `MASTRA_BASE_URL=http://localhost:4114`, `APP_ORIGINS=http://localhost:3003` and its own database URLs, as described in OBSERVABILITY.md.

## In the code

| File | What |
|---|---|
| `src/core/voice/selection.ts` | Modes, reasons, limit, words that point back |
| `src/core/voice/conversation.ts` | Decides what a reply needs (`select`, `stateFor`) |
| `src/integrations/realtime/voice-session-controller.ts` | Turns it into items, fallback (`resolve`, `sendWhole`) |
| `tests/context/` | Simulated provider, tests, comparison |
