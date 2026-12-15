# Integration contract: voice and EMR with saved applications

For whoever implements TASK-003D (voice, Mastra) and later the EMR adapter. The database, repository and HTTP parts below exist and are tested. **Nothing in the voice runtime uses them yet, and no EMR adapter exists.** Synthetic data only.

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
- Removing a person by voice is blocked until TASK-003D defines how the effects are read out and confirmed.
- The audit event records the channel and reference. After a confirmation, the answer keeps the provenance of the proposed value; the `answer.confirmed` event shows which channel confirmed it.

## Giving a voice session access

The session cookie has `Path=/api/applications`, so the browser never sends it to `/voice-api` or Mastra. **Keep it that way.** The browser exchanges it for a grant instead:

```
Browser                     Next.js /api/applications            Voice backend (TASK-003D)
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

### What TASK-003D must do

1. Mount a start route that takes the grant in the body, redeems it and refuses to start without it. Return one generic error for every bad grant.
2. Create the voice context only after the input gate accepted the turn.
3. **Never confirm from an old prompt.** A pending answer can survive from an earlier call or the screen. Before sending `confirm`, read the value back in the current call and get a clear yes in a later accepted turn. The repository cannot check this; today's rules for spoken confirmation stay in force.
4. Use a new `commandId` for each intended action and repeat the same one only when retrying without an answer. On `STALE_REVISION`, look at the returned view and ask again instead of repeating.
5. After an unclear failure, call `reconcile(actor, applicationId, commandId)` before doing anything else.
6. Call `end` when the call ends for any reason.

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
