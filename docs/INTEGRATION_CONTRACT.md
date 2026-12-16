# Integration contract: voice and EMR with saved applications

How voice and, later, the EMR adapter work with saved applications. Voice follows this contract since TASK-003D. **No EMR adapter exists.** Synthetic data only.

## One way in

Every change goes through `ApplicationRepository.execute(actor, applicationId, request, context)` (`src/core/application/repository.ts`). Do not write to the tables or call `applyCommand` on stored state yourself.

| Argument | Who supplies it | Notes |
|---|---|---|
| `actor` | Server | A verified browser session or a redeemed voice binding |
| `request` | Client or language model | `commandId`, `expectedRevision`, `command`. Validated again by the repository; unknown properties are refused |
| `context` | Server | Where the command came from. Decides the stored provenance |

A language model may choose the command. It never supplies the actor, application ID, context, provenance or date.

## Execution context

`ExecutionContext` (`src/core/application/execution-context.ts`) has a private field, so a parsed, copied or cast object is refused at runtime with `NOT_PERMITTED`.

| Channel | Create with | Actor | Stored provenance | Allowed |
|---|---|---|---|---|
| typed | `ExecutionContext.typed()` | Browser session | `typed`, `command:<id>` | Everything |
| voice | `ExecutionContext.voice({ turnId })` | Voice binding | `user_statement`, `voice:<binding>/<turn>` | Everything except `remove_record` |
| emr | `ExecutionContext.emr({ recordRef })` | Either | `prefill`, `emr:<ref>` | `propose` only |

- The channel must match the actor. A voice binding without a context is refused, never treated as typed.
- `turnId` and `recordRef` must be opaque IDs (letters, digits, `_`, `-`, at most 64). Never pass words the person said.
- Removing a person or entry by voice is not possible (owner decision, TASK-003D). The assistant points to the screen, which shows the effects and asks first.
- The audit event records the channel and reference. After a confirmation, the answer keeps the provenance of the proposed value; the `answer.confirmed` event shows which channel confirmed it.

## Giving a voice session access

The session cookie has `Path=/api/applications`, so the browser never sends it to `/voice-api` or Mastra. **Keep it that way.** The browser exchanges it for a grant instead:

```
Browser                     Next.js /api/applications            Voice backend (Mastra)
  | POST /:id/voice-grant  ->| cookie, origin and access checked
  |<- { grant, 60 seconds }  |
  | start voice session, grant in the request body ------------->| voiceAccess.redeem(grant)
  |                                                              |   -> { actor, applicationId }, once
  |                                                              | repository.execute(actor, ..., voice context)
  |                                                              | voiceAccess.end(actor) when the call ends
```

- **Grant:** 256 random bits, valid for 60 seconds, usable once, for one application. Only its hash is stored. Send it in a body, never in a URL, log, or browser storage.
- **Binding:** created by `redeem`, valid for at most 60 minutes, for one application. It is checked in the database on every operation and stops working at once when it expires or is ended, or when the browser session expires or loses access.
- **One voice session per application:** a new binding ends the previous one. A voice session cannot issue grants, create or archive applications, or reach the person's other applications.
- Keep the `VoiceActor` in server memory. Do not send it to the browser or put it into model instructions.

### When a permission ends: the authorization point

A command can wait for the application's row lock. PostgreSQL then re-reads only that row, so what the command saw of the permission tables can be outdated. Before TASK-003D such a command could still commit after its voice binding was replaced, ended or expired. `tests/integration/revocation.test.ts` reproduces this; 7 of its 9 tests failed on `48e30e1`.

Now `authorizeLocked` runs **after** the lock is held: a new statement, compared with the real current time, share-locking the permission rows until commit. That statement is the authorization point.

- Lock order everywhere: application, then access, session and binding.
- Ending or replacing a binding takes the application lock first. It waits for a command that has passed the authorization point. When it returns, nothing from that binding can commit any more.
- Expiry takes no lock: a command that passes just before the expiry time may commit a few milliseconds after it.

### How the voice backend meets its duties

| Duty | Where |
|---|---|
| Start only with a grant from the request body; one answer for every bad grant | `POST /voice/application-sessions`, `VoiceSessionManager.createForApplication` |
| Give the permission back after a failed start, an unused session (90 s) or the end of a call. After a server crash it expires by itself, at most 60 minutes later | `VoiceSessionManager.end` / `release` |
| Stop the previous call's audio and tools | Same server: at once. Another server: at its next step, which is refused |
| Voice context only from an accepted turn | `ApplicationConversation` gets accepted turns only; `createVoicePort` adds the context |
| Never confirm from an old prompt | Read-backs live in memory, per conversation and revision; see "Confirming" |
| New command ID per intended action, the same one for a doubled call | `commandIdFor(binding, action)` |
| Reconcile before anything else after an unclear failure | `ApplicationConversation.run` / `settle` |

## Confirming by voice

`ApplicationConversation.confirmationVerdict` is the only place that decides it, for plain replies and for the `confirm_answer` tool. All of this must hold:

1. The value is the current candidate of the current question, for that person or record.
2. A reply in **this** conversation said exactly this value, for the right person and entry (`saysBack`), and finished playing without interruption. Checked per type: every address part and number, the required spelling, the date, the amount with "before taxes", exactly the chosen options. Another person, another number or a second value makes it invalid.
3. The application still has the revision of that reply.
4. Everything the user said after it, in accepted turns, is a clear yes. "Yes, she is my daughter" counts if every further word is in the sentence that was read back.

For several answers read back together, 1 to 3 hold for the exact set: if one candidate changes, a new read-back is needed. Each answer is saved by its own command, and only those PostgreSQL took are called confirmed. If saving stops halfway, the rest stay candidates and are read back again. Saving stops at the first refusal, at an unclear result that can't be cleared up, and when the application has a revision that is not from this group: the yes was about the state that was read back (TASK-INT-001). A part is never reported as the whole.

Asking again always means a new complete read-back, never "is that right, yes or no?".

Speech the transcriber was unsure about changes nothing: no answer, skip, correction, change of person, finished list or rejection.

The model's call to `confirm_answer` is only a request to check this. A change on screen clears all read-backs.

### What the EMR adapter must do

Create the context only from a record the server fetched itself, and only propose. Skip questions that already have a pending or confirmed answer: a proposal replaces a pending one.

## Unclear failures

When no usable answer arrives, a change may or may not have been saved. `GET /api/applications/:id?commandId=<id>` (or `reconcile`) returns the current state and whether that command was applied. It waits for a command that is still running. The page works like this:

| Outcome | What the page does |
|---|---|
| Applied | Continues as if the answer had arrived |
| Not applied, nothing changed | Says it was not saved; the person can repeat it |
| Something else changed | Shows the latest state and asks the person to check |
| Cannot find out yet | Sends nothing else. The next action asks again first. If the earlier change was saved, it shows that instead of carrying out the new action |

## Sessions, creation and origins

- `POST /api/applications/session` sets the cookie, or keeps a valid one. Creating an application without a session is refused with `NO_SESSION`.
- The same creation `requestId` returns the same application. With different input it is refused with `REQUEST_ID_REUSED`.
- Every change must come from an origin in `APP_ORIGINS` (default `http://localhost:3000`): scheme, host and port must match exactly, and the `Host` header must match too. Plain `http` is only accepted for this computer.

## Form versions

An application stays on the form version it was started with. When a new version is introduced, add it to `src/server/applications/forms.ts` and **keep the old definition there**. An unknown version is refused, never converted by guessing.
