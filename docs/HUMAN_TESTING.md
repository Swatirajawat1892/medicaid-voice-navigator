# Human voice testing (TASK-002.1, TASK-002.2, TASK-002.3)

Synthetic, fictional data only. Never say a real name, date of birth, SSN or address.

## Setup
1. Terminal 1: `npm run dev:mastra` (wait for `ready`). Terminal 2: `npm run dev:web`.
2. Open http://localhost:3000 in Chrome. **Use headphones** (speaker echo can trigger false barge-in).
3. Press **Start conversation** and allow the microphone.
4. Optional: tick **Developer: show raw generated text** under the transcript to compare generated text with what was played.

Restarting `dev:mastra` clears all state (in-memory until TASK-003).

## What to record per scenario
Pass/fail, what you said, and what you saw for: the **First name** card (status, read-back note), the **Transcript** labels, **Technical events** (tool, outcome, code), and the **Measurements** panel values. Note your accent, microphone, and whether headphones were used. Report observed numbers with the sample count; do not average across different setups.

## Scenarios

| # | Do / say | Expected |
|---|---|---|
| H1 | Start; listen to the greeting | AI + fictional-data disclosure. The assistant caption appears **as audio plays** (label "speaking · captions approximate"), not all at once; after audio ends the label becomes "spoken". |
| H2 | "My first name is Priya." | Card: **proposed** "Priya", not confirmed. Your caption has no "uncertain" flag. |
| H3 | Spell it: "P, R, I, Y, A." | Proposal shows the spelled name (if the model re-proposes); no confirmation. |
| H4 | While it reads the name back, talk over it ("wait…") | Audio stops promptly. Assistant caption: "interrupted · rest not played", text frozen. Card: "read-back interrupted". No confirmation. The interrupted text never completes later. |
| H5 | Ask it to repeat; let it finish; say **"No, that's not right."** | Not confirmed. If the model calls confirm anyway, events show `CONFIRMATION_NOT_AFFIRMATIVE`. |
| H6 | Give the correct name, let the read-back finish, say **"Okay."** or **"Mm-hmm."** | Not confirmed (ambiguous). The assistant should ask for a clear yes/no or the on-screen button; events may show `CONFIRMATION_EVIDENCE_UNCERTAIN`. |
| H7 | Say **"Yes, that's correct."** | **Confirmed**; events show `confirm_answers executed` (evidence `utterances:affirmative`). |
| H8 | New session; get a proposal; press **Confirm "…" on screen** | Confirmed immediately with evidence `ui_click`; the assistant does not ask to confirm again. |
| H9 | Short fragments: "Yes." / "Uh." / a cough | Captions in Latin script, or flagged "uncertain transcription (unexpected script …)" — never silently replaced. A flagged reply must not confirm. |
| H10 | Pause mid-sentence: "Um, my first name is … (1 s) … uh, Anjali." | May appear as two user turns (VAD 500 ms). The proposal should still be "Anjali". |
| H11 | Say "yes" while the read-back is still playing | Treated as an interruption: read-back interrupted, no confirmation; the assistant re-asks. |
| H12 | Mute mic mid-sentence; unmute | No crash; turn ends when unmuted speech stops. |
| H13 | End conversation | Mic indicator off (browser tab mic icon gone), status Ended, timeline shows `call_hangup` or `call_already_ended`. |
| H14 | **Network recovery (untested so far):** during a session, disable Wi-Fi for ~5 s, re-enable | Record what happens: WebRTC state, error shown, whether the sideband reconnects (`sideband_closed` / `sideband_open` in timeline), and whether confirmed state is intact. Expected limitation: the WebRTC call itself is not re-established automatically in this build. |

## Accent and transcription notes
- The transcription model is `gpt-4o-transcribe` with an English domain prompt (see DECISIONS). Captions are display-only; form state never comes from captions.
- Please run H2/H7/H9 with at least one Indian-English speaker if available and report any flagged or wrong captions (screenshot the transcript; do not record audio).

## TASK-002.2: phantom input and noise (owner microphone test, required)

TASK-002.2 is **not complete** until the owner runs this section with a real microphone. Automated tests use synthetic speech and generated noise only.

**Before you start**
- Check the effective configuration in **Technical events**: input gate `guarded / audio`, transcription `gpt-4o-transcribe · prompt neutral`, noise reduction `far_field`, VAD `0.5 / 500 / 300`, and the **Mic (applied by browser)** row (echo, noise suppression, AGC, tracks, peer connections). Your local `.env` currently overrides `OPENAI_TRANSCRIPTION_MODEL=gpt-4o-mini-transcribe`; remove that line to test the default, or note it in your results.
- Expect **1 open peer connection** and **1 live mic track**. More means a leaked old session: reload the tab and report it.
- The **Input turns** table shows every committed audio turn: decision (accepted / rejected / clarify), reason, speech ms, minimum token probability, and whether the item was deleted from the model's context.

| # | Do / say | Expected |
|---|---|---|
| P1 | Start; after the greeting stay **completely silent** for 30 s | No assistant reply. Ideally no input turns at all; any turn that appears is **rejected** (e.g. `empty`, `very_low_confidence`) and nothing appears in the normal transcript. |
| P2 | Let a child babble, or play babble/TV audio nearby, for 30 s without speaking | No form change. Turns are rejected, or at most **one** "sorry, I didn't catch that" (`clarify`). The transcript does not show the noise as "You". |
| P3 | Say **"Great. Now let's start."** | A reply asking for the first name. **No** proposal. If the model tries, events show `propose_answers rejected PROPOSAL_NOT_SUPPORTED`. |
| P4 | Say **"I'm ready."** | Same as P3. No name such as "Brittany", "Scott" or "Molly" appears anywhere in the form. |
| P5 | Say **"My friend's name is Emily."** | No proposal for Emily (`PROPOSAL_NOT_SUPPORTED`, reason `third_party`). |
| P6 | Say **"My first name is Priya."**, then spell it | Proposal "Priya" (not confirmed). |
| P7 | During the read-back, talk over it | Interruption works as before (audio stops, caption "interrupted", read-back fenced). |
| P8 | Say **"Yes, my brother is coming tomorrow."** after a read-back | Not confirmed (`CONFIRMATION_EVIDENCE_UNCERTAIN`, reason `extra_content`). |
| P9 | Say **"Yes, that's correct."** | Confirmed. |
| P10 | New session: type a synthetic name in **Or type the first name** and press **Use typed value** | Proposal with evidence `typed`; the assistant reads it back; confirm by voice or on screen. |
| P11 | Mumble or whisper a name | A clarification request (or a rejected turn), never a silent wrong proposal. |
| P12 | Tick **Developer: show raw … ignored audio candidates** | Rejected/clarify turns appear dashed, labeled "raw candidate, may be noise". Untick: they disappear. |

**A/B comparisons (one setting at a time; restart `dev:mastra` after each `.env` change; record the Input turns table):**
1. Baseline as above.
2. `VOICE_VAD_THRESHOLD=0.65` (noisy room).
3. `VOICE_MIC_AGC=off` (did fewer far-away sounds trigger turns? did quiet speech still work?).
4. `VOICE_NOISE_REDUCTION=near_field` if you use a headset.
5. `VOICE_INPUT_MODE=text` (does the model invent fewer names when it sees only validated text?).
6. For reference only: `VOICE_INPUT_GATE=off VOICE_TRANSCRIPTION_PROMPT=domain VOICE_NOISE_REDUCTION=off` reproduces the TASK-002.1 input behavior (proposal evidence still applies).

Report per run: setting, microphone, headphones yes/no, room noise, pass/fail per P-row, and counts of accepted / rejected / clarify turns. Do not record or commit audio.

## TASK-002.3: names and spelling (owner microphone test, required)

Use your own synthetic test names (or the examples). For each row note: what the **First name** card shows (value, "from spelled · heard …"), the **Input turns** table (decision, `forced propose`), and how many times you had to repeat.

| # | Say | Expected |
|---|---|---|
| N1 | "My first name is Surbhi, S-U-R-B-H-I." | Proposal **Surbhi** (from spelled). The assistant says nothing before the tool runs, then "I have Surbhi, spelled S-U-R-B-H-I. Is that right?" |
| N2 | "My name is Surpi, spelled S-U-R-B-H-I." | **Surbhi** (spelling wins; card may show heard "Surpi"). |
| N3 | Spell only: "S, U, R, B, H, I." | **Surbhi**. |
| N4 | "My name is Sara, actually S-A-R-A-H." | **Sarah**. |
| N5 | "My name is Maria." then "Actually, it's Marie." | **Marie**; Maria never comes back. |
| N6 | "I'm Maria and this is my friend Emily." | **Maria**, never Emily. |
| N7 | Mumble the last letters of a spelling | The assistant asks only for the unclear part ("Could you repeat the last two letters?"). |
| N8 | Fail twice (e.g. say only "I'm ready." twice when asked for the name) | On the second failure the assistant offers the type-in box instead of asking the same way again. |
| N9 | During "I have Surbhi, spelled …", talk over it | Audio stops, read-back marked interrupted, no confirmation. |
| N10 | "Yes, that's correct." after a full read-back | Confirmed. |

**A/B:** repeat N1–N6 with `VOICE_INPUT_MODE=text` (restart `dev:mastra`). In text mode the Input turns table should show `text ready` for accepted turns; any `text failed` turn must produce "please repeat", never a reply to the audio.

## TASK-003D: voice on a saved application

**Use made-up information only.** Never say a real name, date of birth, address or ID number.

**Setup:** `npm run db:up`, `npm run db:migrate`, then `npm run dev:mastra` and `npm run dev:web`. Open http://localhost:3000/application in Chrome with headphones. Start a new application or the example family, then press **Start voice**. The page at http://localhost:3000/ is still the isolated first-name test.

For each row note pass or fail, what you said, and what the panel showed under "Heard, not confirmed yet" and "Confirmed answer".

| # | Do / say | Expected |
|---|---|---|
| V1 | New application. Answer the first questions, your made-up first and last name, and a phone number with pauses | Each answer is read back and confirmed only after your yes. The form below changes by itself and says "Saved" |
| V2 | "No, I don't have one" for the middle name; "skip that for now" for the address | Left blank; skipped. The next question follows at once |
| V3 | At "anyone else?", say "My husband Daniel and my daughter Lucia live with me" | Two people appear. Names are read back one by one. Nothing else about them is filled in |
| V4 | Answer "no" to health coverage for Daniel | His pregnancy, citizenship and similar questions never come. Income questions still do |
| V5 | Say a date without the year; an amount without "before taxes" | It asks only for the missing part |
| V6 | Say "bimonthly" for how often you are paid | It asks which of the two meanings you have in mind |
| V7 | "Change my pay at ... to 900 dollars before taxes" during another question | The old amount stays until you confirm the new one |
| V8 | Talk over a read-back, then say "yes" | Not confirmed. It reads the value again |
| V9 | While it reads a value back, change that answer on screen | It stops, says it sees the change, and goes on. Your screen answer stays |
| V10 | End voice with a value not confirmed, refresh, start voice again | It reads that value back first. A "yes" before that does nothing |
| V11 | Start voice for the same application in a second tab | The first tab stops and says why |
| V12 | "Remove Daniel" | It points to the screen. Nobody is removed |
| V13 | Say nine made-up digits as if they were a Social Security number | It says such numbers are never taken by voice. Nothing is recorded |
| V14 | Stay silent for 15 seconds; play background speech or let a child babble | No answer is recorded. Note if it replies to noise |
| V15 | An unusual first name, spoken and then spelled | The spelled letters win, as in TASK-002.3 |

## TASK-003D.1: retest of the call that got stuck

**Use made-up information only.** Setup as above. For diagnostics, start the voice server with a folder for call reports:
`VOICE_DIAGNOSTICS_DIR=$PWD/.smoke/voice-calls npm run dev:mastra`
Each ended call writes one file with timings and how well speech was understood, never words or answers. If something odd happens, note what you said and the time.

| # | Do / say | Expected |
|---|---|---|
| R1 | New application. "I'm helping someone", "No", "No", "Emily", with a yes after each read-back | After the last yes, the same reply asks for Emily's middle name |
| R2 | At that question: "What's the next question?", then "Ask me again", then "Continue" | The question is repeated each time. The saved version number does not change |
| R3 | Go on for at least 20 questions | Every reply ends with a question or a read-back. It never sends you to the screen for the next question |
| R4 | Start talking in the middle of a question, then stop | The question comes again |
| R5 | "I'm a nurse helping a patient"; then "Yes" to naming an authorized representative | "Someone helping". It says that Appendix C is needed and goes on with the next question |
| R6 | New application: "I'm her authorized representative" | Appendix C is needed. You are not asked whether to name one, and never addressed as the applicant |
| R7 | As a helper, at the date of birth: "I was born in 1960" | Not recorded. It asks for the applicant's date of birth |
| R8 | Say an address with a unit number | The read-back contains every part. Say no if one is wrong |
| R9 | Say something unrelated ("Who's at the door?") during a question and during a read-back | Nothing is recorded or confirmed. The question or read-back comes again |
| R10 | If "didn't manage to ask the current question" appears | "Repeat the question" or "ask me again" brings it back. Note that it happened |

## TASK-003D.2: short retest

**Use made-up information only.** Same setup and `VOICE_DIAGNOSTICS_DIR` as for R1-R10. After a call press **Copy transcript** in the voice panel: the words are only on the page and are gone after a refresh.

| # | Do / say | Expected |
|---|---|---|
| S1 | At a read-back, say something else ("He started"), then "Yes" | It says what was unclear and reads the value again. The yes then counts |
| S2 | Answer a read-back with "Yes, that's right, let's proceed" | Confirmed at once |
| S3 | Give three unclear replies in a row to one read-back | It goes on. The page shows a Confirm button with the value |
| S4 | First name, then last name | One read-back for both, each spelled. Say "No, the last name is ..." to change only that one |
| S5 | A job: pay "before taxes", then how often | One read-back for both |
| S6 | An address with pauses; leave out the ZIP code | It asks only for the ZIP code, then reads the whole address once |
| S7 | At that read-back: "No, the ZIP code is ..." | Only the ZIP code changes |
| S8 | Cough, type and clear your throat while it speaks | It gets quieter for a moment and goes on. Note what still stops it |
| S9 | Interrupt with a full sentence; then with only "stop" | The sentence stops it after about a second. "Stop" alone does not |
| S10 | Press "Noisy place?", then hold the button and talk while it speaks | It stops at once and hears only you while you hold it |

## TASK-INT-001: final retest (I1-I15)

**Use made-up information only.** This replaces S1-S10. Start as in [OBSERVABILITY.md](OBSERVABILITY.md), "Start it", and add a folder for diagnostics:

`VOICE_DIAGNOSTICS_DIR=$PWD/.smoke/voice-calls npm run dev:mastra`

| # | Do / say | Expected |
|---|---|---|
| I1 | New application, Start voice, "I'm helping someone." | Read back once; "Yes" confirms it |
| I2 | Answer at least 20 questions in a row | After every answer the next question comes by itself |
| I3 | Give a full address in one sentence | The whole address is read back once, and says if there is no apartment or county |
| I4 | At the next address question give only the street, then the rest as asked | Only missing parts are asked, then the whole address is read back |
| I5 | At that read-back: "No, the ZIP code is ..." | Only the ZIP code changes; the whole address is read again |
| I6 | First name, middle name, last name | One read-back for all, each spelled |
| I7 | At a read-back say "Maybe", and at the next one "Yes" | It says what was unclear and reads again. The yes then counts |
| I8 | Cough while it speaks | A short cough: it gets quieter for a moment and goes on. A long, voiced cough can still stop it; then it says its question again. Note which ones do |
| I9 | Say a full sentence while it speaks | It stops after about a second |
| I10 | Say only "Stop" while it speaks | **Known limit:** it does not stop. With `VOICE_INTERRUPTION=provider` it does, and so do coughs |
| I11 | Press "Noisy place?", hold the button and talk while it speaks | It stops at once and hears you only while you hold |
| I12 | Give three unclear replies to one read-back, then press Confirm on the page | It goes on; the value is confirmed on the page and not asked again |
| I13 | Add another household member | Their answers stay apart from everybody else's |
| I14 | End voice, reload the page, start again | It continues at the next open question |
| I15 | Find the call in Studio, see below | Its turns, decisions and logs are there, without any of your words |

**Find a call in Studio**
1. Open **Traces**. Each call has one row named `voice.session`, at the time you pressed Start voice. Its turns are the rows "Realtime voice assistant (custom runtime)" above it.
2. Open the `voice.session` row, then its span. Under metadata is the `sessionId` (`vs_...`).
3. To see only this call, click **Filter traces**, choose `sessionId`, then `is`, paste the value and press Enter.
4. For one turn, compare the time, or look for its `turnId`: `turn_1` is the first thing you said. "Where to look" in OBSERVABILITY.md says which entry answers which question.
5. **Logs** shows the decisions in order. Opening an entry leads to its trace.

To report a problem, send the `sessionId`, the turn and the diagnostics file. They contain no words. **Copy transcript** does contain them: use it only with made-up information.

Human acceptance is complete only when you have done this.
