# User interface of `/application` (TASK-003E)

Conversation on the left (45%), application on the right (55%). Synthetic data only. Screenshots: [images/ui](images/ui).

## Run the demo: no key, no database, no cost

```bash
npm ci
npm run ui:dev:web        # or: npm run dev:web (port 3000)
```

Open http://localhost:3005/application/demo and press **Play the conversation**. For a presentation use `npm run build:web`, then `npx next start --port 3005`.

| Part | Shows |
|---|---|
| 1. Start | New application, live form, first and last name confirmed together |
| 2. Household | "Can we do Lucia's questions first?": the form changes to Lucia |
| 3. Job and pay | Amount and frequency confirmed together |
| 4. Review | Confirmed, missing, by hand, extra pages needed |

Anything on the form can be changed by hand meanwhile. **Correct an answer by hand** does it for you once an answer is confirmed. **Faster** plays at 2.5 times the speed.

### What is real in the demo

| Real, the same code as in a call | Simulated |
|---|---|
| Form engine, commands, revision check | Storage: this page's memory. Never shown as saved |
| `VoiceSessionController`: turns, interruption | OpenAI Realtime: the same events, made in the page |
| `ApplicationConversation`: grounding, read-backs, confirmation, groups | The model: it says the sentence it is given and calls the expected tool |
| Every component of the page | The caller, microphone and sound (there is none) |

The page says "Simulated" at the top and next to the state. It sends no request; the browser tests check that. **It does not show how well the real assistant understands people.**

`next.config.ts` replaces `node:crypto` in browser bundles with `src/demo/browser-crypto.ts`, because the controller uses `randomUUID`. Nothing else of `node:crypto` works in the browser, so a mistake still fails the build.

## Structure

```
ApplicationShell            loads the application
  LiveVoice / DemoRun       owns the voice session: above all layouts, so no view can restart it
    Workspace               split, full-screen voice, form only; one at a time below 1000 px
      VoicePanel            state, question, heard answers, controls, transcript
        VoiceOrb            drawing only
      GuidedScreen | FormView | HouseholdScreen | ReviewScreen
```

- **One state.** `useApplication` holds the only view of the application. The panel takes the question's ID from the voice session and everything else from that view, so nothing is shown as confirmed before the application says so.
- **`voice-state.ts`** turns what the session reported into one of 14 states. No timers.
- **`orb-scenes.ts`** says how each state looks. WebGL, about 40 frames a second, stopped when hidden, a still drawing without WebGL.
- **Following.** "All sections" opens the section and person being asked about and scrolls to the question. It stops when the person opens something else or edits, and goes on after the edit or with "Go to the current question".
- **Design tokens:** `tokens.css`. Light for the form, dark for the conversation; the moon button makes the form dark too, for this visit only.
- `VoiceSession` (`session.ts`) is what a screen may use. The real hook and the demo both provide it.

## When the microphone is open

`microphone.ts` is the only rule: closed while paused; with the talk button open only while it is held and 0.3 s after; otherwise open unless muted. `use-voice-session.ts` applies it to the microphone **and** to the outgoing track of the speech gate. The gate keeps up to 5 seconds of sound and could send it after the microphone was closed.

- Pausing, ending or changing the mode ends a press. Holding on does not reopen the microphone; the person presses again.
- `TalkButton.tsx` also ends a press when the finger lets go elsewhere, the window loses focus, or another view or layout takes the button away.

## Pause and Interrupt

Both use the voice server's existing `/interrupt`. Nothing on the server was changed.

- **Interrupt** stops the current reply.
- **Pause** also closes the microphone and stops a reply that was on its way. Changes on the form are reported after going on. **Resume** asks the current question again, which is one reply of the assistant.
- **The connection stays open while paused, and the session still ends after its usual time.** A real pause of the session would need a server feature.

## Live scripts and this page

`application-voice-eval.mjs` and `voice-eval.mjs` find voice controls only through `scripts/testing/voice-page.mjs`, which uses `data-testid`. Wording and layout can change; **a test ID may only change together with that file.** Tests check that these scripts have no wording of their own for voice controls and that every test ID exists. `bounded-context-check.mjs` uses the button names "Start voice" and "End voice"; they are kept and tested, and it can move to the driver when the benchmark branch is merged. The free walkthrough does the scripts' steps on the page with a mocked provider. `voice-smoke.mjs` and `name-eval.mjs` use the unchanged first-name page (`/`); its controls are checked there too.

A new script that can cost money is found by what it can do (`scripts/testing/discover.mjs`) and fails the tests until it is listed in `PAID_SCRIPTS`.

## Accessibility

Checked with axe-core 4.14.1 (rules for WCAG 2.0, 2.1 and 2.2, A and AA) on 10 to 11 screens at each of 4 sizes: no findings left. Also checked: controls at least 44 px high, no sideways scrolling, reduced motion, the current question in full view.

Found and fixed: names of buttons that did not contain their visible text; new answers too pale while fading in; 6 px too wide on phones; the current question partly under the fixed head.

**Not done. Automated checks find only part of the problems, so this is not a claim of WCAG 2.2 AA conformance:**
- No test with a screen reader, a real iPad or phone, or with older people.
- No check at 200% and 400% zoom or with Windows high contrast (there are basic styles for it).
- States that change every few seconds ("Listening", "Speaking") are not announced, because the assistant is heard at the same time. To be tried with screen reader users.
- English only.

## Limits

- The real voice mode was tested with a mocked provider only. **It needs one call with a real microphone before the client demo.**
- The sphere reacts to events, not to loudness. That would need the audio level from the voice hook.
- Frame rate was not measured on a real tablet.
- The server does not report "thinking". "One moment" is shown from the end of the person's turn until the reply is heard.
- The first page (`/`, first-name test) and `/form-engine` are developer pages and keep their look.

## Next to another checkout

| | This worktree | Usual |
|---|---|---|
| Web | 3005 (`npm run ui:dev:web`) | 3000 |
| Mastra and Studio | 4115 | 4111 |
| PostgreSQL, development / tests | 5441 / 5442 (`npm run ui:db:up`) | 5433 / 5434 |
| Browser walkthroughs | 3065 (`WALKTHROUGH_PORT`) | 3056 |

Its `.env` needs `COMPOSE_FILE=compose.ui.yaml`, `MASTRA_BASE_URL=http://localhost:4115`, `APP_ORIGINS=http://localhost:3005`, `WALKTHROUGH_PORT=3065` and its own database URLs, as described in [OBSERVABILITY.md](OBSERVABILITY.md).

New screenshots: `node --env-file=.env --import tsx scripts/smoke/ui-walkthrough.mjs --shots=docs/images/ui` after `npm run build:web`.
