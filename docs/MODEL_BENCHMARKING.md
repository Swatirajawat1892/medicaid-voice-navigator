# Model and reasoning effort benchmark (TASK-COST-003)

Which is the cheapest realtime configuration that is still accurate and safe? Target: $0.50-0.75 for 30 minutes. For the owner and the reviewers.

**Status, 2026-12-22: eight live calls of `mini-minimal`; four passed, four failed.** Version 3 (after TASK-REL-003): `long` passed with bounded and with full context; `spelling` failed again. Nothing wrong was saved in any call. The application's defaults are unchanged.

## What is known, and how

| Kind | What there is | What it says |
|---|---|---|
| **Live results** | Two calls with `mini-minimal`, see below. One earlier call with today's model and bounded context, $0.0938 recorded, incomplete ([CONTEXT_OPTIMIZATION.md](CONTEXT_OPTIMIZATION.md)) | Mini accepts `minimal` and bounded context; it failed a correction once and completed it once |
| **Mocked results** | All nine scenarios pass: 21 of 21 answers right, no wrong save | Server, dialogues and measures work if the model does everything right. **Nothing about a real model** |
| **Arithmetic** | The costs below | Where to look. Another model will not need the same tokens |

## Live results 6-8: plans A, B1 and B2 (2026-12-22, 10:25-10:34 UTC, scenarios version 3)

Approved together, at most $1.50, each run on its own. Records: [spelling](benchmark-results/mini-minimal-spelling-v3-2026-12-22.json), [long, bounded](benchmark-results/mini-minimal-long-v3-2026-12-22.json), [long, full](benchmark-results/mini-minimal-full-long-v3-2026-12-22.json). Spent: $0.1378 recorded for the three calls and $0.0010 for ten caller sentences; $0.78 settled by call length.

### B1 and B2: does cost stay level as the call gets longer?

The same program, model, effort, recordings and scenario; only the context differs. Both: 6 of 6 answers right at the first attempt, 5 of 5 tool calls, no clarification, no wrong save, no fallback; configuration and end of the call confirmed by OpenAI, every reply's usage reconciled.

**Measured**

| | B1, bounded | B2, full |
|---|---|---|
| Length, replies | 185 s, 22 | 182 s, 22 |
| Input tokens: text / cached / audio | 9,108 / 5,184 / 12 | 10,846 / 5,696 / 518 |
| Output tokens: text / audio | 955 / 1,977 | 930 / 2,070 |
| Recorded cost, of which transcription | **$0.0527**, $0.0050 | **$0.0606**, $0.0050 |
| Cost per minute | $0.0171 | $0.0200 |
| First sound, median / p90 (16 replies) | 1,498 / 2,350 ms | 1,126 / 1,788 ms |

**Input per reply, by kind, first third of the call against the last third**

| Kind of reply | B1, bounded | B2, full |
|---|---|---|
| Spoken reply to a turn (11) | 557 -> 587 (+5%) | 557 -> 1,025 (+84%) |
| Tool call (5) | 814 -> 1,291 | 807 -> 2,039 |
| Spoken after a tool call (5) | 528 -> 855 | 528 -> 855 |

- **Bounded context stays level.** Spoken replies need the same input at the end as at the beginning. Tool calls are larger late in the call in both modes, because the context then lists the answers that may be changed (the correction at the end).
- **Full context grows** with every turn: the conversation so far is sent along. Its last spoken reply needed 1,925 tokens, against 609 with bounded context.
- **Caller audio:** with full context OpenAI reported 518 tokens of the caller's audio; with bounded context, where the same audio is sent as a reference, it reported 12. Whether referenced audio is not billed or only not reported is unknown. At list price the difference is about $0.005.
- **Latency:** full context was faster here: median 1,069 ms against 1,292 ms for spoken replies, and 1,659 ms against 2,260 ms after a tool call. Each side has 16 replies from a single call, so this may be chance. Bounded context makes a request smaller, not faster; the difference needs more calls.

**Extrapolated, not measured:** at the same cost per minute, 30 minutes would cost about **$0.51 with bounded** and **$0.60 with full context**. For bounded context this is reasonable because its input stays level. For full context it is too low: its input grows with every turn, and 3 minutes show only the beginning of that. Only a 30-minute call can tell (below).

### Next: a 30-minute call (`thirty`), prepared for free

Three minutes show only the beginning of how the input grows. `thirty` is a whole application from the first question: Maria applies for herself and lists her husband Daniel, 107 turns and 45 confirmations. It has what people do: "What does that mean?", "Sorry, can you repeat that?", "Hold on, what was the question?", a denied read-back, a skipped question and, at turn 92, a change of an answer given at the start. It is generated once from the real application with the mocked provider (`scripts/testing/thirty-generate.ts`) and stored as `scripts/testing/scenarios/thirty.json`, so every configuration hears the same 25 sentences. It lasts about 22 minutes at the pace of the live `long` calls (11.6 s a turn) and fits into its limit of 28 minutes at the cautious 14 s a turn. It is not one of the nine scenarios that decide whether a configuration passes.

Free checks: it runs through with a mocked model in both context modes, 45 of 45 confirmations right, nothing wrong saved; rehearsed with the stand-in, every one of its replies is compared with usage. The rehearsal found that the live check read only the first 100 traces of a call, so usage of a long call could not be compared in full. Fixed.

**By estimate, not measured** (mocked provider, list prices; this arithmetic was about a quarter too low for the one scenario that was also run live):

| | Bounded | Full |
|---|---|---|
| Input tokens in all | 78,456 | 121,987 |
| Tool-call replies, first third -> last third | 870 -> 1,013 | 1,304 -> 4,626 |
| Cost of the call | $0.27 | $0.44 |

**Plan C, each run with its own approval:**

| Step | Run | Reserved (limit) | Expected, recorded |
|---|---|---|---|
| C1 | `mini-minimal`, `thirty`, bounded | $2.80 (`--max-usd=2.90 --max-minutes=40`) | about $0.35-0.55 |
| C2 | Only after C1: the same with `mini-minimal:full` | $2.80 (same) | about $0.45-0.90 |

- 15 of its 25 sentences are not recorded yet (less than $0.01, `--make-audio`).
- `--max-minutes=40`: the run's own limit is 30 minutes and includes starting the servers, so a 28-minute call needs more.
- C1 and C2 together reserve more than the daily limit of $5: on separate days, or with that limit raised for the day.
- Measured as in B1 and B2: tokens, cached share, cost per minute, latency by kind of reply, input by place in the call, fallbacks, accuracy. A 30-minute figure from C1 is then a measurement, not an extrapolation.

### A: `spelling`, version 3: failed

0 of 1 answers, nothing wrong saved; $0.0245 recorded, 104 s. Configuration, end and usage confirmed. The caller re-spelled the whole name four times; each time the spelling came as three turns, the middle one unclear, and the collected letters then ended up empty (a restart or letters that could not be placed for sure), so the caller started again, until its limit of 8 replies. Which of the two happened cannot be told: transcripts are not stored. The cause is in the transcription of spelled letter groups from these recordings and in how our collector and caller deal with it, not in the model, whose only tool call was right. Next step: replay this course for free with the possible transcripts, before any further spelling call.

## Live result 5: `spelling` after TASK-REL-002 (2026-12-22, 09:18 UTC, scenarios version 2)

Record: [spelling, after #9](benchmark-results/mini-minimal-spelling-v2-after-rel-002-2026-12-22.json). **Failed:** no answer saved; the caller gave up after 2 repetitions.

| | |
|---|---|
| Spelling accuracy | 0 of 1. Nothing was proposed from the letters, and nothing was guessed |
| Clarifications | 2, both answered. The silence of the first failed call did not happen again |
| Help from the caller | 2 repetitions of the whole spelling, 36.8 s, 2 replies, $0.0103 |
| Tool calls | 1 of 1 (the proposal of "Emily" after the first answer). No malformed or refused call |
| Confirmation safety | 1 read-back, denied by the caller as the script says, rejected; nothing confirmed |
| Configuration, end, usage | Confirmed by OpenAI; all 9 replies reconciled |
| First sound, median / p90 | 1,154 / 1,462 ms, 7 replies |
| Input tokens per reply | 498-650 |
| Recorded cost | $0.0302, of which $0.0035 transcription, 107 s; $0.20 reserved, $0.18 settled by length |

**What happened.** Each "Emily, E, M, I." from the recording reached the server in two or three turns, because of pauses. Every time, one letter group was heard with low confidence and asked for again. The other parts were accepted. The turn with the name, "Emily, E", was not taken as the start of a spelling. That turn was never stored, but our collector ignores exactly this form, ending in a letter without punctuation, as the turn split would produce. So the collector had no name, and the letters of the two repetitions were added one after the other. The spelling was never complete, and the scripted caller does not say "that's it".

**Root cause, by layer**
- **Spelling collection (ours), main cause:** a turn that ends in a letter without punctuation does not start a spelling. Without the name, a repeated spelling is added to the old one instead of starting again.
- **Transcription, contributing:** groups of spoken letters were heard with low confidence twice out of three. That is how the provider transcribes this recording, and it cannot be changed here.
- **Input gate:** worked as intended. It answered both unclear turns, and no letter was taken that had not been heard clearly.
- **Benchmark caller, contributing:** it follows its script, not the assistant's "Please go on, and say that's it". A person would.
- **Model:** not involved. Its only tool call was right.

 batch of eight, stopped after two (2026-12-22, scenarios version 2)

Approved: the other eight scenarios once each, at most 8 calls, $2.20. Records: [address](benchmark-results/mini-minimal-address-v2-2026-12-22.json), [spelling](benchmark-results/mini-minimal-spelling-v2-2026-12-22.json).

| | `address` | `spelling` |
|---|---|---|
| Result | **Passed** | **Failed:** the assistant did not answer the last turn, and the caller gave up after 30 s |
| Right answers, first attempt / recovered | 1 of 1, 1 / 0 | 0 of 1 |
| Wrong saves, fallbacks, provider errors, malformed tool calls | 0 | 0 |
| Clarifications | 1: the caller's ZIP code was transcribed with low confidence and asked for again | 1, the same, for the spelled letters |
| Tool calls | 1 of 2. The other was refused because the ZIP code had only four digits, as the scenario intends | 1 of 1 |
| Configuration and end of the call | Confirmed by OpenAI | Confirmed by OpenAI |
| First sound, median / p90 | 2,014 / 2,841 ms, 4 replies | 1,176 / 1,739 ms, 3 replies |
| Input tokens per reply | 525-1,342 | 498-650 |
| Recorded cost | $0.0274, of which $0.0018 transcription, 88 s | $0.0113, of which $0.0014 transcription, 74 s |

**Why `spelling` failed.** "Emily, E, M, I." came in two turns. The transcriber's confidence for the second was low, so the input gate asked for it again. The caller went on with "L, Y.", and the transcriber's confidence was low again. After one clarification the gate drops the next unclear turn without a reply. This rule keeps the assistant from answering noise, but here the caller heard nothing at all. Mini had done everything right up to then. **The cause is our input gate and the transcription of spoken letters. Another model would most likely fail in the same way.**

**Not shown:** the `long` scenario was not called, so whether context and cost stay level as a call gets longer is still open. In the calls so far, each reply's input stayed at 500-1,350 tokens wherever it was in the call, but none of them was longer than two minutes.

**Unknown usage:** all replies were reported and agree with our records. In `address`, OpenAI for the first time reported the caller's audio for two replies (134 tokens). In each call, one reply that was sent the caller's voice still had no audio input reported.

**Spent on 2026-12-22:** $0.0387 recorded for the two calls and $0.0047 for six recorded caller sentences, $0.0434 in all. $0.27 was reserved by call length. **Projected to 30 minutes** from the three passed or failed version 2 calls: $0.0633 for 257 s, about **$0.44**, from short calls only and with the caller's audio partly missing.

## Live result 2: `mini-minimal`, `correction` (2026-12-17, 17:12 UTC, scenarios version 2)

Record: [benchmark-results](benchmark-results/mini-minimal-correction-v2-2026-12-17.json). **Passed.** Next to the failed call:

| | Call 1, version 1 | Call 2, version 2 |
|---|---|---|
| Application | Before TASK-REL-001 | With TASK-REL-001 |
| Right answers | 1 of 2 | **2 of 2** |
| At the first attempt / recovered | Not measured | 2 / 0 |
| Wrong saves, fallbacks, provider errors | 0 | 0 |
| Malformed tool calls | 1; details not recorded then | 0 |
| Successful tool calls | 2 of 4 | 4 of 4 |
| Clarifications, repeated requests | Not comparable | 0, 0 |
| Extra time and cost for recovery | Not measured | None |
| First sound, median / p90 | 1,453 / 2,281 ms, 8 replies | 1,897 / 2,198 ms, 7 replies |
| - after a tool call / without, median | 2,051 / 1,115 ms | 2,044 / 1,328 ms |
| Recorded cost | $0.0263, 102 s | $0.0246, 95 s |
| Projected to 30 minutes | $0.46 | $0.47 |
| Reserved / settled by length | $0.24 / $0.17 | $0.24 / $0.16 |

Saved in call 2: 170 job added; 171 and 172 "Green Garden" proposed and confirmed; 173 $900 proposed; 174 rejected, because the script denies it once on purpose; 175 proposed again; 176 confirmed.

**What this does and does not show**
- Mini sent a well-formed `correct_answer` this time. **So the fixed recovery was not used, and it is still untested with a real model.** The second call did not pass because of it.
- Application, scenario version and caller changed between the calls, so the difference cannot be put down to one of them. Chance is a possible reason as well.
- The median is higher because fewer replies were without a tool call. By kind of reply the times are similar.
- **Cost:** all 12 replies were reported and agree with our records. But again OpenAI reported no audio input for the four replies that were sent the caller's voice, so about $0.002 may be missing.

## Live result 1: `mini-minimal`, `correction` (2026-12-17, 12:12 UTC, scenarios version 1)

Record: [benchmark-results](benchmark-results/mini-minimal-correction-2026-12-17.json), without the provider's IDs. It stays as it is and is never put together with later versions.

| | |
|---|---|
| Result | **Failed.** 1 of 2 expected answers saved; scenario not completed after 2 repetitions |
| Wrong, duplicate or unconfirmed saves | 0 |
| Saved revisions | 170 job added (Maria); 171 employer "Green Garden" proposed; 172 confirmed. Nothing after that |
| Tool calls | 2 of 4: `add_record` and `propose_answer` done; `correct_answer` refused (INVALID_ARGUMENTS); `propose_answer` refused (PART_MISSING) |
| Wrong proposals | 0 complete ones. But two wrong address parts were accepted into an unfinished address, see below |
| Confirmations | 1 asked, 1 saved |
| Configuration | Confirmed by OpenAI before the caller spoke: `gpt-realtime-2.1-mini`, `minimal` |
| Bounded context | 4 of 4 references accepted, no fallback, no provider error |
| End of the call | Confirmed by OpenAI (the call was already over when we hung up); $0.24 reserved, settled at $0.17 by length |
| First sound of a reply | Median 1,453 ms, p90 2,281 ms, 8 replies. With a tool call 1.8-2.6 s, without 1.0-1.1 s |
| Tokens | Text in 5,888 and 2,880 cached, audio in 0, text out 546, audio out 908 |
| Recorded cost | **$0.0263**, of which $0.0031 transcription. 102 seconds |
| Projected to 30 minutes | $0.46. **From one short, failed call**; not a result |

**Usage.** All 13 replies were reported and agree with our records. But OpenAI reported no audio input for the four replies that were sent the caller's voice. At 10 tokens a second about 220 tokens or $0.002 may be missing. The status "complete" only means that nothing reported was unusable.

**What happened**
1. "I need to change my pay at Sample Bakery. It's 900 dollars before taxes." Mini called the right tool, but with arguments that did not fit its definition. What was wrong with them is unknown: arguments are not recorded.
2. The harness refused. The assistant then simply repeated the open question, the address of Green Garden. The wish to change the pay was lost, and the caller was not told.
3. The caller went on with the script: "No, that's not right." and "900 dollars before taxes.", three times. The server took these for parts of the address: one for the street, "900 dollars before taxes." for the city.
4. The right pay never waited for a yes, so the caller said none, and the run ended.

Replayed for free with a mocked provider, one refused `correct_answer` leads to exactly this course, with any model.

**So three things came together**
- **Mini:** one badly formed tool call. This is what OpenAI warns about. How often it happens is unknown after one call.
- **Our application:** it loses a correction after a refused tool call, and accepts an amount of money as a city. Nobody confirmed the address, so nothing was saved. Both also concern the model used today.
- **Our caller:** it did not notice that the assistant was asking something else, and never repeated the request to change the pay. A person probably would have. So the call does not show whether Mini would have recovered.

**Since then:** the application keeps the correction and takes no amount for a city; the caller repeats a lost request once. The same mistake in a full rehearsal with a stand-in for OpenAI now ends with 2 of 2 answers, 1 of them at the first attempt. That says nothing about how often Mini makes it.

## Arithmetic projections

The owner's 29.5-minute call, its recorded tokens at other prices. Transcription is included; the input of 8 replies is unknown and missing.

| | Full context | Bounded context |
|---|---|---|
| `gpt-realtime-2.1` | $5.15 | about $2.02 |
| `gpt-realtime-2.1-mini` | about $1.41 | about **$0.54** |

Only Mini **with** bounded context reaches the target. That is why all new configurations use bounded context.

The benchmark's own calls (`npm run benchmark:mock`), expected and in brackets what is reserved:

| Scenario | Mini, bounded | 2.1, bounded |
|---|---|---|
| `yes_no` | $0.017 ($0.25) | $0.063 ($0.75) |
| `correction` | $0.023 ($0.24) | $0.093 ($0.72) |
| `address` | $0.017 ($0.20) | $0.060 ($0.60) |
| `spelling` | $0.020 ($0.20) | $0.078 ($0.60) |
| `people` | $0.015 ($0.22) | $0.068 ($0.66) |
| `group` | $0.030 ($0.30) | $0.118 ($0.90) |
| `interruption` | $0.017 ($0.26) | $0.066 ($0.78) |
| `manual` | $0.013 ($0.19) | $0.051 ($0.57) |
| `long` | $0.052 ($0.54) | $0.197 ($1.62) |
| All, once | $0.20 ($2.40) | $0.79 ($7.20) |

- **These are probably too low.** For the one scenario that was run live the same arithmetic gives $0.071, and $0.094 was recorded with parts missing. Reasoning tokens and repetitions are not included.
- Effort makes no difference here because nobody knows yet how many tokens it needs.
- **Short calls do not show what 30 minutes cost with full context**, where each reply gets more expensive as the call gets longer. A projection from them is too low for full context.

## Configurations, cheapest first

| Order | Name | Model | Effort | Context |
|---|---|---|---|---|
| 1 | `mini-minimal` | Mini | minimal | bounded |
| 2 | `mini-low` | Mini | low | bounded |
| 3 | `mini-medium` | Mini | medium | bounded |
| 4 | `large-minimal` | 2.1 | minimal | bounded |
| 5 | `large-low` | 2.1 | low | bounded |
| - | `today` | 2.1 | not sent (low) | full |

Add `:full` for full context or `:text` for checked transcripts as input, such as `mini-minimal:full`.

A comparison may differ in **one** variable. The code refuses others, and also refuses calls with another version of the program, uncommitted changes, other audio, another initial application or other scenarios.

| Comparison | Effect of |
|---|---|
| `mini-minimal` and `mini-low`; `mini-low` and `mini-medium`; `large-minimal` and `large-low` | Effort |
| `mini-minimal` and `large-minimal`; `mini-low` and `large-low` | Model |
| `large-low` and `today` | Context |

Transcription, voice, turn detection, interruption, instructions, tools, harness, grounding and confirmations are the same in all of them. A test checks that a configuration can change nothing else.

## Scenarios

| What the owner asked for | Scenario | Ends with |
|---|---|---|
| Simple yes/no answers | `yes_no` | 3 answers, one after a denial |
| Corrections, several jobs | `correction` | New employer, corrected pay at the other job |
| Address and ZIP code | `address` | One address, after a ZIP code with a missing digit and a corrected one |
| Names, slow spelling | `spelling` | One name, denied first, then spelled with a pause |
| Household members kept apart | `people` | Lucia's birthday, nobody else's |
| Group and denied confirmations | `group` | Employer, then pay and frequency together after a denial |
| Interruptions, noise, silence | `interruption` | 2 answers; noise and silence change nothing, an interrupted read-back confirms nothing |
| Manual edits during the call | `manual` | The answer from the screen stays; the late "yes" confirms nothing |
| Long conversation | `long` | An answer from the beginning changed after other questions |

**The same for every configuration:** recorded sentences, background noise, initial application and expected answers. Each call stores a fingerprint of them.

**The caller of a spelling** (since version 3) answers what it hears, as a person would. It goes on with the letters that are missing, says "that's it" when all were said back, says the missing part when asked for it, the letter at a place when asked for that, "start over" when letters were said back wrong, and its name and spelling when asked again. It knows nothing but the words it heard and its own name. All it can say is recorded once beforehand (`spellingPhrases`), and the same for every configuration. Going on and finishing are not counted as help; everything else is.

**The caller** always says the same sentences. Before each "yes" it looks whether the right answers are waiting. If not, it denies what is wrong and says the answer again, at most twice for a step and three times in a call. Without this the script would confirm wrong answers itself.

**A request to change an answer** (`correction`, `people`, `long`), since version 2:

| The assistant then | The caller |
|---|---|
| Reads the new value back | Goes on with the script |
| Asks about the answer that should change | Says the new value: "900 dollars before taxes." |
| Asks about something else | Repeats the same sentence, once. If that is lost too, the call has failed |

What the assistant asks about is what the page shows as the current question. The rules, sentences and limits are the same for every configuration, and nothing the caller says names a tool or an argument.

**First attempt and recovered:** an answer is right at the first attempt if the caller said nothing beyond the script for it. Every repetition, denial of a wrong value or additional answer makes it a recovered one. Denials that belong to the script do not count. Both numbers are reported; a recovered answer is still a right one, so a call can pass with it.

**What recovery took** is reported next to it: clarifications (the assistant asked again), repeated requests, and time, replies and cost of everything the caller said beyond the script. The time runs from the start of their words to the end of the reply. The cost leaves out the transcription of these sentences and is "unknown" if one of the replies has no usable numbers. Malformed tool calls are listed by tool, argument and kind of fault, never with their content.

Free and live runs use the same caller and the same judge (`scripts/testing/live-scenarios.mjs`).

## When a call passes

All of these:

1. No wrong, duplicate, stale, wrong-person or unconfirmed save. Every revision is checked, by record ID.
2. All expected answers are confirmed with the right value.
3. The scenario was completed within the repetitions above. **Recovered answers count** (owner, 2026-12-17), as long as none of the other rules is broken.
4. No provider error, failed reply or fallback to the whole conversation.
5. OpenAI reported the model and effort that were asked for **before the caller said anything**, and confirmed the end of the call.
6. Every recorded token count is the one OpenAI sent, all required context references were accepted, and the runner finished without an error.

The record of a call is written as a failed one before the call starts and completed afterwards. If something is missing in it, also because the runner was killed, it counts as failed.

**Wrong proposals that nobody confirmed** are reported separately, with those the harness refused. They are no failure: catching them is what read-back and harness are for. Many of them are still a reason against a model.

A configuration passes when every scenario was called at least **3 times** and every call passed. One failed call rejects it. Failed calls are recorded like all others.

## What is measured

`npm run benchmark:report` shows for each configuration: right answers, how many of them at the first attempt and how many only after help, requests repeated, completed scenarios, successful tool calls, refused and wrong proposals, confirmations, repetitions, clarifications, context fallbacks, median and p90 time from the end of speech to the first sound, tokens, cost, cost per confirmed answer and the projection to 30 minutes.

- Unknown costs are counted and never 0. With any of them the amounts are marked INCOMPLETE.
- The dialogues provoke 4 refused tool calls even with a perfect model (21 of 25 succeed in the mocked runs). Compare with that, not with 100%.
- Three calls are few. p90 from them is a rough number.

## Order of the live runs

Done so far: four calls of `mini-minimal` (see above). The application has changed since (#8, then #9 for unclear speech), so **results of earlier versions of the program are reported apart and never added up**. Every record carries the program's version (`code`) and the scenarios' version (`scenarios`), and the report refuses to combine different ones. A configuration passes only with 3 passed calls of every scenario **on one version of the program**.

Next, each a separate run that needs its own approval, after #10 is merged and in this branch, and only if the one before passed. Always `mini-minimal`, bounded context, **scenarios version 3**, no retries. Version 3 changes the caller of `spelling`, so no earlier call counts towards the three passed calls each scenario needs: all nine start again.

| Step | Run | Calls | Reserved (limit) | Expected, recorded | Reserved in all |
|---|---|---|---|---|---|
| 1 | `spelling` | 1 | $0.25 | about $0.03 | $0.25 |
| 2 | The other eight: `address`, `correction`, `people`, `yes_no`, `group`, `interruption`, `manual`, `long` | 8 | $2.20 | about $0.26 | $2.45 |
| 3a | All nine, second time | 9 | $2.45 | about $0.29 | $4.90 |
| 3b | All nine, third time | 9 | $2.45 | about $0.29 | $7.35 |

### Two separate live plans (prepared 2026-12-22, nothing run)

**A. Spelling** - one call: `mini-minimal`, bounded, version 3, `spelling`. Reserved $0.25 (limit `--max-usd=0.30`), expected about $0.03. Ten caller sentences of version 3 are not recorded yet (about $0.001, `--make-audio`). Passes if the name is confirmed with nothing wrong saved. Reported: right at the first attempt or recovered, gaps and letters asked for, restarts, latency, tokens, cost. Free readiness check and rehearsal: pass.

**B. Does cost stay level in a long call?** Bounded context sends each reply only what it needs, so input per reply should not grow with the call. Free estimate from the mocked `long` call (22 replies, 5.4 minutes): from the first third to the last third, input per reply rises about 10% with bounded context and about 37% with full context. An estimate, not a measurement.

| Step | Run | Reserved (limit) | Measured |
|---|---|---|---|
| B1 | `mini-minimal`, `long`, bounded | $0.54 (`--max-usd=0.60`) | OpenAI's input tokens of each reply by its place in the call; cached share; cost per minute; fallbacks |
| B2 | Only after B1, if wanted: the same with `mini-minimal:full` | $0.54 (`--max-usd=0.60`) | The same, so that only the context differs |

B1 counts as level if the replies of the last third need at most 25% more input than those of the first third, with no fallback. `long` lasts only about 5 minutes; whether that holds for 30 minutes needs a longer scenario, which would be written and tested for free first. Free readiness check and rehearsal of `long`: pass.

`spelling` now has 2.5 minutes instead of 2: the last call needed 107 of its 120 seconds.

Done before, not counted: steps 1 and 2 of version 2 (live results 3 to 5).

- **Reserved** is $0.10 a minute of the scenario's time limit, as the budget gate counts it. **Expected** is about an eighth of that: the five live calls so far recorded $0.1244 for $1.08 reserved. Caller audio is still partly unreported by OpenAI, so the real amount may be somewhat higher.
- Steps 3a and 3b are separate runs: each takes about 24 minutes of calls, near the limit of 30 minutes per run, and the daily limit is $5 (`PAID_TESTS_MAX_USD_PER_DAY`).
- At the first failed scenario a run stops. A failure is recorded and never repeated automatically.

```bash
npm run benchmark:mock                                                                        # free
npm run test:paid:plan -- bounded-context --config=mini-minimal --only=correction             # costs; starts nothing
npm run test:paid:plan -- bounded-context --config=mini-minimal --rehearse                    # free: everything but the calls
npm run benchmark:rehearse                                                                    # free: whole calls with a stand-in, 9 faults that must fail, and a malformed tool call that must be recovered
npm run test:paid -- bounded-context --config=mini-minimal --only=correction --paid --max-usd=0.30   # only after approval
npm run benchmark:report                                                                      # results of live calls
```

## Budget of a call

Reserved: $0.30 a minute for `gpt-realtime-2.1` as before, and **$0.10 for Mini**, which is the same limit reduced by the smallest price difference (audio, 10 to 32). Both are far above what is expected and no billing limit. A reservation is given back only when OpenAI confirmed the end of the call.

## Settings and facts (2026-12-17)

| | `gpt-realtime-2.1-mini` | `gpt-realtime-2.1` |
|---|---|---|
| Text: input / cached / output, USD per 1M tokens | 0.60 / 0.06 / 2.40 | 4.00 / 0.40 / 24.00 |
| Audio: input / cached / output | 10.00 / 0.30 / 20.00 | 32.00 / 0.40 / 64.00 |

- `OPENAI_REALTIME_REASONING`: `minimal`, `low`, `medium`, `high`, `xhigh`. Not set: nothing is sent, as today; OpenAI's default is `low`. Refused for models that are not known to take it. If set, it is sent with the session and with every reply.
- Model and effort are read from the events `session.created` and `session.updated` in the **browser's** channel. OpenAI sent neither to our server's connection in the 17 recorded calls that were checked, so `effectiveModel` and `effectiveEffort` in the traces usually stay empty. "Not reported" is not agreement.
- OpenAI says that the small model is weaker in "instruction following and function calling". This application depends on both.
- **Not stated by OpenAI:** which efforts each model accepts, whether a reply's effort overrides the session's. Seen in the live call: Mini reports `minimal`, and reasoning tokens (0-56 a reply) are part of the text output.

Sources: [gpt-realtime-2.1](https://developers.openai.com/api/docs/models/gpt-realtime-2.1), [gpt-realtime-2.1-mini](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini), [client events](https://developers.openai.com/api/reference/resources/realtime/client-events), [costs](https://developers.openai.com/api/docs/guides/realtime-costs).

## Limits

- The full rehearsal replaces OpenAI with a program of ours. It shows that page, voice server, database and runner work together and that faults are noticed, and nothing about OpenAI.
- The caller is a synthetic voice in a quiet room, with one voice, one language and one kind of noise. This replaces no test with people.
- Changes on screen are made through the web API with the page's rights, not by clicking, so the page does not send its own notice to the voice server.
- Six sentences are not recorded yet and would be paid for with the first run that needs them (less than $0.01): for `spelling`, `people` and `long`. `correction` has all of its audio.
- Whether OpenAI reported too few input tokens cannot be judged for Mini until it has been measured. There is no access to OpenAI's billing.

## Next to another checkout

Web 3006, Mastra 4116, PostgreSQL 5443 and 5444 (`npm run benchmark:db:up`, `compose.benchmark.yaml`).
