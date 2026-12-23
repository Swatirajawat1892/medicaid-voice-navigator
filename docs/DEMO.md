# Demo integration

One branch for testing by hand and for the client demo: `main`, the redesigned UI (PR #6), and the model configurations and cost tracking (PR #7). SYNTHETIC data only. Not merged into `main` until the owner has tested it.

## Start

Once:
1. `cd ~/dev/medicaid-demo`
2. Put your key into `.env` after `OPENAI_API_KEY=`. Nothing else needs changing. Never commit `.env`.
3. Docker must be running. Node 24 (`nvm use 24`).

Then one of the two:

| Command | Configuration |
|---|---|
| `npm run demo:baseline` | **Baseline:** `gpt-realtime-2.1`, full context, as in `main` today |
| `npm run demo:optimized` | **Cost-optimized:** `gpt-realtime-2.1-mini`, minimal reasoning, bounded context |

Open **http://localhost:3010/application**. It prints which configuration is running. To switch, stop it with Ctrl+C and start the other; the applications stay.

- The demo uses its own ports (3010, voice 4120) and its own database (`compose.demo.yaml`, port 5453), so your other checkout and its data are not touched. Stop the database with `npm run demo:db:down`; its data stays.
- **Without any cost or network:** http://localhost:3010/application/demo is a simulated call that runs the real conversation rules. A safe fallback for the client demo.
- **Every voice call is real and costs money.** Baseline: your 29.5-minute call of 17 December cost about $5.15, roughly $0.17 a minute. Cost-optimized: about $0.017 a minute in a 3-minute benchmark call; a long call has not been measured. Estimates from list prices.

## After your calls

While the demo runs, in a second terminal:

```bash
npm run demo:calls                       # one line per call: configuration, minutes, replies, errors, latency p50/p90, tokens, estimated cost
MASTRA_BASE_URL=http://localhost:4120 npm run obs:report -- --session=latest    # the last call in detail
```

**Transcripts.** Each call made with the demo launcher is written to `data/local/demo-transcripts/call-<time>-<id>.txt`: what you said (with the input gate's decision when it was not simply accepted), what the assistant said, and a short note whenever an answer was refused and why (for example `answer not taken: NOT_WHAT_WAS_SAID (applicant.email)`). Local only, readable only by you, never committed, never sent anywhere. Only the demo launcher turns this on (`VOICE_TRANSCRIPTS_DIR`); traces, logs and metrics still contain no words. Delete the folder whenever you like.

Your calls are listed under **PEOPLE**, automated tests under **AUTOMATED TESTS**: the page tells which it is. Traces of each call are in Studio at http://localhost:4120. Costs are estimates from list prices and the tokens OpenAI reported, not the bill. With bounded context OpenAI reports only part of the caller's audio, so these costs can be slightly too low.

## Manual test checklist

Do it once with each configuration, then compare with `npm run demo:calls`.

- [ ] **Start:** "Start a new application", then the voice button. The assistant says it is an AI assistant and that this is a demo with made-up information.
- [ ] **Yes and no:** answer two ordinary yes/no questions (homeless, different mailing address, email). A clear "yes" or "no" is saved at once with a short acknowledgement, no read-back. Who is who, the authorized representative, citizenship, immigration, pregnancy, incarceration, disability and whether a person wants coverage are still read back and need your "yes". "I think so" or a mumbled answer is never saved.
- [ ] **Phone with a pause:** say the first six digits, pause about a second, then the last four. The assistant waits instead of talking over you, and reads back the whole number.
- [ ] **Email in pieces:** say an address with letters and digits in pieces ("s one smith at example dot com"), or spell it ("S-M-I-T-H at ..."), or with "at the rate". It is read back once.
- [ ] **Household, listed first:** say you are the contact person and that you should be listed first, then "yes" to "Shall I list you first in the household?". Your name is not asked again; it comes from Step 1.
- [ ] **Name:** say a first name, then deny the read-back ("No, that's not right") and say it again.
- [ ] **Address:** say a whole address. Then change the ZIP code ("Change the ZIP code to 43005").
- [ ] **Correction:** later, change an earlier answer ("I need to change my date of birth to ..."). The old value stays until you confirm the new one.
- [ ] **Unclear speech:** mumble or cough. The first time it only asks you to say it again; then it repeats the question; after three unclear tries it points to the screen.
- [ ] **Interrupting:** start talking while the assistant asks a question. It goes quiet within about half a second and listens; your first words are kept. A cough or a click does not stop it.
- [ ] **Dates:** say a date of birth as "12 July 1997", or in pieces ("August" ... "2027" ... "twelve"). Only a missing part is asked for, then the date is read back once.
- [ ] **Employer address:** say "Neal Street, Ohio" without the number. It asks for the house number on Neal Street, then the city; nothing is guessed.
- [ ] **On screen:** type an answer into the form during the call. The conversation moves on and does not ask it again.
- [ ] **Pause and end:** pause, resume, then end the call. The page shows that the call is over.
- [ ] **Review:** the review page shows the confirmed answers and what is still open.
- [ ] **Your numbers:** `npm run demo:calls` lists the call under PEOPLE with its configuration, latency, errors, tokens and cost.

## Known limits

- Spelling a name letter by letter is not reliable yet: the transcriber often mishears single letters. Saying the name and confirming the read-back works; for unusual names, type them on screen.
- The cost-optimized configuration passed the address and long-call scenarios in the benchmark and failed spelling; it was tested much less than the baseline.
- Signatures, sending and some parts of the form are done on screen or by hand.
- The reasons for the name, phone and email failures in the call of 2026-12-22 were inferred from codes and the values typed afterwards: traces keep no words. The transcript of your next call shows them directly.
