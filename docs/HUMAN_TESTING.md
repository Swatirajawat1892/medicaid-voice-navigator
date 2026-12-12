# Human voice testing (TASK-002.1)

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
