# Bounded context (TASK-COST-002)

**Experimental and off by default.** Each reply gets only the parts of the conversation it needs, instead of all of it. For the owner and the reviewers.

| | |
|---|---|
| Turn on | `VOICE_CONTEXT=bounded` in `.env`, then restart `dev:mastra` |
| Turn off (rollback) | Remove the line, or `VOICE_CONTEXT=full`. Nothing is stored that has to be changed back |
| Tested | With a mocked provider, and in **one live call of 81 seconds** (below). Savings in a long real call are not proven |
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

OpenAI's documentation does not say whether audio and tool items can be referenced. **The live call shows that they can.** Still unknown: how a missing item is reported, and whether the cache works for such input.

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

## Live check, step 1 (2026-12-17)

One call with real OpenAI Realtime and transcription, synthetic speech and a synthetic application. Approved for this run only.

| | |
|---|---|
| Length, retries | 81 s, none |
| Replies | 9, all completed. 4 with selected items, 5 with one given sentence |
| **Selections accepted** | **4 of 4** |
| Fallbacks, provider errors | 0, 0 |
| Saved answers | 7 of 7 checks: two people added and kept apart; "Wait a moment" confirmed nothing; "Yes" confirmed exactly the two names read back |
| Recorded cost | $0.0938: replies $0.0917, transcription $0.0020. **Incomplete:** the input of 2 replies is unknown |

| Reply | Items referenced | Input reported by OpenAI |
|---|---|---|
| Add the first person | User audio | **0: unknown** |
| Add the second person | User audio, tool call, tool result | 965 text, 51 audio |
| Record the last name | User audio | **0: unknown** |
| Answer "I have a question" | Assistant's words, user audio | 918 text, 46 audio |

Where input was reported, the audio matches the one sentence just spoken (about 10 tokens a second). Older audio was not sent again.

**What this does not show**
- **Savings.** The call is too short, and the input of two of the four bounded replies is unknown.
- **The cache.** OpenAI reported no cached tokens in any reply. Calculations with cached tokens were not checked live, and savings may be smaller than the number of tokens suggests.
- **Speed.** First audible answer: median 1.6 s in 5 turns. Too few to compare.
- **The fallback.** It was not needed.
- Corrections, addresses, spelling and references between people.

## Repeating it

The dialogues are in `scripts/testing/live-scenarios.mjs`. The free tests run exactly these dialogues in both modes with a mocked provider and the same checks. All pass.

```bash
npm run test:paid:plan -- bounded-context               # costs; starts nothing
npm run test:paid:plan -- bounded-context --rehearse    # free: servers, application and browser, everything but the call
npm run test:paid -- bounded-context --only=references --paid --max-usd=N   # after approval of exactly this run
```

| Scenario | Checks | Minutes | Maximum |
|---|---|---|---|
| `references` | Audio, tool call with result and assistant's words are accepted | 1.9 | $0.57 |
| `correction` | An old answer is corrected after another job was added | 2.4 | $0.72 |
| `address` | Missing digit in the ZIP code, then a corrected one | 2.0 | $0.60 |
| `spelling` | Denied name, then spelled in two turns | 2.0 | $0.60 |
| `people` | "Change Lucia's birthday", "the same as Daniel's" | 2.2 | $0.66 |

Maximum amounts use the assumed $0.30 a minute and are not a billing limit. Step 1 was recorded at about $0.07 a minute, without the unknown part. **Only `references` has been run live**, with an earlier version of this script. The other four would be at most about $2.58 and need approval.

What counts as a wrong save:
- Answers are compared by **record ID**. Names only say which record is meant when the call starts or a person is added. A second job at the same employer, or somebody of the same name, is another record.
- **Every revision** since the start is checked in the application's history (`application_events`), not only the last state. An answer that was confirmed wrongly and put right again is found. The history has fields and records but no values, so a wrong value that was only *pending* for a moment is not found.

A run ends at once after a provider error, a failed reply, a fallback, a wrong save or the time limit, and repeats nothing. A fallback that works is reported as a failure. After a call it compares OpenAI's own usage numbers, as the browser received them, with the recorded ones: input, output, total, text, audio and cached, reply by reply, and replies that only one side knows.

## Next to another checkout

Web 3003 (`npm run context:dev:web`), Mastra 4114, PostgreSQL 5439 and 5440 (`npm run context:db:up`). In `.env`: `COMPOSE_FILE=compose.context.yaml`, `MASTRA_BASE_URL=http://localhost:4114`, `APP_ORIGINS=http://localhost:3003` and its own database URLs, as described in OBSERVABILITY.md.

## In the code

| File | What |
|---|---|
| `src/core/voice/selection.ts` | Modes, reasons, limit, words that point back |
| `src/core/voice/conversation.ts` | Decides what a reply needs (`select`, `stateFor`) |
| `src/integrations/realtime/voice-session-controller.ts` | Turns it into items, fallback (`resolve`, `sendWhole`) |
| `tests/context/` | Simulated provider, tests, comparison |
| `scripts/testing/live-scenarios.mjs` | Dialogues and checks, shared by free tests and live check |
