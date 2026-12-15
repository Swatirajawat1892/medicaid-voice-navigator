import { randomUUID } from "node:crypto";
import { type ApplicationCommand, applyCommand, type CommandResult } from "../../core/application/commands";
import { ExecuteRequestSchema } from "../../core/application/command-schema";
import { type Channel, ExecutionContext } from "../../core/application/execution-context";
import { type Actor, type ApplicationRepository, type ApplicationStatus, type ApplicationSummary, type ExecuteResult, type LoadedApplication, RepositoryError } from "../../core/application/repository";
import { type ApplicationView, projectApplication } from "../../core/application/view";
import { type FormRegistry, type FormState, removalImpact, restoreFormState } from "../../core/form-engine";
import { type Client, type Pool, transaction } from "../db/pool";
import { auditEntry, fingerprint } from "./audit";
import { findRegistry, startingState } from "./forms";

interface Row {
  id: string;
  form_id: string;
  schema_version: string;
  revision: number;
  state: unknown;
  status: ApplicationStatus;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = "a.id, a.form_id, a.schema_version, a.revision, a.state, a.status, a.created_at, a.updated_at";
/**
 * Access is part of every query, so a row that this actor may not use is never
 * read. $1 = session, $2 = voice binding or null. A voice binding narrows the
 * access of its browser session to one application; it never adds any.
 */
const AUTHORIZED = `FROM applications a JOIN application_access x ON x.application_id = a.id JOIN demo_sessions s ON s.id = x.session_id
  WHERE x.session_id = $1 AND s.expires_at > now()
    AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM voice_bindings b WHERE b.id = $2 AND b.application_id = a.id AND b.session_id = x.session_id AND b.redeemed_at IS NOT NULL AND b.ended_at IS NULL AND b.expires_at > now()))`;
/**
 * AUTHORIZATION LINEARIZATION POINT for everything that changes an application.
 *
 * Call it directly after locking the application row. A command may have
 * waited for that lock, and PostgreSQL then re-reads only the locked row; what
 * the first query saw of the permission tables can be outdated. This second
 * statement takes a new snapshot, compares with the real current time
 * (now() would be the start of the transaction) and share-locks the permission
 * rows until commit.
 *
 * Lock order everywhere: application, then access, session and binding.
 * Ending or replacing a voice binding takes the application lock first too, so
 * it waits for a command that passed this point, and every later command fails
 * here. Expiry needs no lock: a command that passes just before the expiry
 * time may commit shortly after it.
 */
export async function authorizeLocked(c: Client, actor: Actor, applicationId: string): Promise<boolean> {
  const voice = actor.voiceBindingId !== undefined;
  const r = await c.query(
    `SELECT 1 FROM application_access x JOIN demo_sessions s ON s.id = x.session_id
       ${voice ? "JOIN voice_bindings b ON b.application_id = x.application_id AND b.session_id = x.session_id" : ""}
     WHERE x.application_id = $1 AND x.session_id = $2 AND s.expires_at > clock_timestamp()
       ${voice ? "AND b.id = $3 AND b.redeemed_at IS NOT NULL AND b.ended_at IS NULL AND b.expires_at > clock_timestamp()" : ""}
     FOR SHARE OF x, s${voice ? ", b" : ""}`,
    [applicationId, actor.sessionId, ...(voice ? [actor.voiceBindingId] : [])],
  );
  return r.rowCount === 1;
}

const scope = (a: Actor) => [a.sessionId, a.voiceBindingId ?? null];

/** What each channel may ask for. The form engine still decides whether it is valid. */
const ALLOWED: Record<Channel, (c: ApplicationCommand) => boolean> = {
  typed: () => true,
  // Removing a person needs the on-screen summary of what is affected. Spoken removal is for TASK-003D to design.
  voice: (c) => c.type !== "remove_record",
  // Imported data is only ever a suggestion for the person to confirm.
  emr: (c) => c.type === "propose",
};

/** The context this actor may use, or an error. Plain objects are refused however they look. */
function trustedContext(actor: Actor, context: ExecutionContext | undefined, command: ApplicationCommand): ExecutionContext {
  const spoken = actor.voiceBindingId !== undefined;
  const c: unknown = context ?? (spoken ? undefined : ExecutionContext.typed());
  if (!ExecutionContext.isTrusted(c)) throw new RepositoryError("NOT_PERMITTED");
  if (c.channel !== "emr" && (c.channel === "voice") !== spoken) throw new RepositoryError("NOT_PERMITTED");
  if (!ALLOWED[c.channel](command)) throw new RepositoryError("NOT_PERMITTED");
  return c;
}

/** PostgreSQL's date of validation is not used: the engine compares calendar dates in the form's state, Ohio. */
export const ohioToday = (now = new Date()): string => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

export const actorReference = (a: Actor) => (a.voiceBindingId ? `voice:${a.voiceBindingId}` : `session:${a.sessionId}`);
/** Only the person at the browser may do this. */
const browserOnly = (a: Actor) => { if (a.voiceBindingId) throw new RepositoryError("NOT_PERMITTED"); };

function open(row: Row): { registry: FormRegistry; state: FormState } {
  const registry = findRegistry(row.form_id, row.schema_version);
  if (!registry) throw new RepositoryError("UNSUPPORTED_SCHEMA_VERSION");
  const r = restoreFormState(registry, row.state);
  if (!r.ok) throw new RepositoryError(r.code);
  return { registry, state: r.state };
}

/** Turns driver errors into codes. The original is kept as `cause` for the caller's log, which records only its code. */
export async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof RepositoryError) throw e;
    const code = (e as { code?: unknown }).code;
    const sqlState = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : null;
    const is = (...xs: string[]) => sqlState !== null && xs.some((x) => sqlState.startsWith(x));
    // Table or database missing: migrations have not been run.
    if (is("42P01", "3D000", "42703")) throw new RepositoryError("DATABASE_NOT_READY", { cause: e });
    // Lock timeout, statement timeout, deadlock, serialization.
    if (is("55P03", "57014", "40")) throw new RepositoryError("DATABASE_BUSY", { cause: e });
    // Connection, authentication, resources, shutdown; or no SQLSTATE at all from the network layer.
    if (is("08", "28", "53", "57P") || (sqlState === null && (typeof code === "string" || /connect|terminat|timeout/i.test((e as Error).message)))) throw new RepositoryError("DATABASE_UNAVAILABLE", { cause: e });
    throw new RepositoryError("INTERNAL", { cause: e });
  }
}

export function createPostgresRepository(pool: Pool, options: { today?: () => string } = {}): ApplicationRepository {
  const today = options.today ?? (() => ohioToday());

  const find = async (q: Pool | Client, actor: Actor, applicationId: string, lock: boolean): Promise<Row> => {
    const r = await q.query<Row>(`SELECT ${COLUMNS} ${AUTHORIZED} AND a.id = $3${lock ? " FOR UPDATE OF a" : ""}`, [...scope(actor), applicationId]);
    if (!r.rows[0] || (lock && !(await authorizeLocked(q as Client, actor, applicationId)))) throw new RepositoryError("NOT_FOUND");
    return r.rows[0];
  };
  const loaded = (row: Row): LoadedApplication => {
    const { registry, state } = open(row);
    return { applicationId: row.id, status: row.status, updatedAt: row.updated_at.toISOString(), view: projectApplication(registry, state) };
  };

  return {
    create: (actor, { requestId, start }) =>
      guarded(async () => {
        browserOnly(actor);
        const id = await transaction(pool, async (c) => {
          // Serializes this session's creations, so a doubled request sees the first one's result.
          const session = await c.query("SELECT 1 FROM demo_sessions WHERE id = $1 AND expires_at > now() FOR UPDATE", [actor.sessionId]);
          if (!session.rowCount) throw new RepositoryError("NOT_FOUND");
          const earlier = await c.query<{ application_id: string; request_start: string }>("SELECT application_id, request_start FROM application_access WHERE session_id = $1 AND request_id = $2", [actor.sessionId, requestId]);
          if (earlier.rows[0]) {
            if (earlier.rows[0].request_start !== start) throw new RepositoryError("REQUEST_ID_REUSED");
            return earlier.rows[0].application_id;
          }
          const { state } = startingState(start);
          const newId = randomUUID();
          await c.query("INSERT INTO applications (id, form_id, schema_version, revision, state) VALUES ($1, $2, $3, $4, $5)", [newId, state.formId, state.schemaVersion, state.revision, JSON.stringify(state)]);
          await c.query("INSERT INTO application_access (application_id, session_id, request_id, request_start) VALUES ($1, $2, $3, $4)", [newId, actor.sessionId, requestId, start]);
          await c.query("INSERT INTO application_events (application_id, event_type, resulting_revision, actor_reference, metadata) VALUES ($1, 'application.created', $2, $3, $4)", [newId, state.revision, actorReference(actor), JSON.stringify({ start })]);
          return newId;
        });
        return loaded(await find(pool, actor, id, false));
      }),

    list: (actor) =>
      guarded(async () => {
        const r = await pool.query<Row>(`SELECT ${COLUMNS} ${AUTHORIZED} AND a.status <> 'archived' ORDER BY a.updated_at DESC, a.id LIMIT 50`, scope(actor));
        return r.rows.map((row): ApplicationSummary => {
          const base = { applicationId: row.id, status: row.status, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
          try {
            const { view } = loaded(row);
            return { ...base, title: view.applicantName ?? "Application without a name yet", progress: { required: view.progress.required, confirmed: view.progress.confirmed } };
          } catch (e) {
            // One application that cannot be opened must not hide the others.
            if (e instanceof RepositoryError) return { ...base, title: null, progress: null };
            throw e;
          }
        });
      }),

    load: (actor, applicationId) => guarded(async () => loaded(await find(pool, actor, applicationId, false))),

    revision: (actor, applicationId) =>
      guarded(async () => {
        const r = await pool.query<{ revision: number }>(`SELECT a.revision ${AUTHORIZED} AND a.status <> 'archived' AND a.id = $3`, [...scope(actor), applicationId]);
        if (!r.rows[0]) throw new RepositoryError("NOT_FOUND");
        return r.rows[0].revision;
      }),

    execute: (actor, applicationId, request, requestedContext) =>
      guarded(async () => {
        // Checked here and not only in the HTTP layer, so every channel passes the same gate.
        const parsed = ExecuteRequestSchema.safeParse(request);
        if (!parsed.success) throw new RepositoryError("INVALID_REQUEST");
        const { commandId, expectedRevision, command } = parsed.data as typeof request;
        const context = trustedContext(actor, requestedContext, command);
        return transaction(pool, async (c): Promise<ExecuteResult> => {
          // The row lock makes everything below one at a time per application; `find` then checks the permission again.
          const row = await find(c, actor, applicationId, true);
          const { registry, state } = open(row);
          const view = (s: FormState): ApplicationView => projectApplication(registry, s);
          const refuse = (code: Extract<ExecuteResult, { ok: false }>["code"], needsClarification = false): ExecuteResult => ({ ok: false, code, needsClarification, view: view(state) });

          // Before the revision check: a retry of an applied command always carries an old revision.
          const digest = fingerprint(commandId, expectedRevision, command, context);
          const earlier = (await c.query<{ command_fingerprint: Buffer; outcome_metadata: { candidateId?: string; recordId?: string } }>("SELECT command_fingerprint, outcome_metadata FROM application_commands WHERE application_id = $1 AND command_id = $2", [applicationId, commandId])).rows[0];
          if (earlier) return earlier.command_fingerprint.equals(digest) ? { ok: true, view: view(state), ...earlier.outcome_metadata, replayed: true } : refuse("COMMAND_ID_REUSED");
          if (row.status === "archived") return refuse("ARCHIVED");
          if (expectedRevision !== row.revision) return refuse("STALE_REVISION");

          const r: CommandResult = applyCommand(registry, state, command, { asOf: today(), provenance: context.provenance(commandId, actor.voiceBindingId ?? null) });
          if (!r.ok) return refuse(r.code, r.needsClarification);

          const ids = { ...(r.candidateId ? { candidateId: r.candidateId } : {}), ...(r.recordId ? { recordId: r.recordId } : {}) };
          const audit = auditEntry(command, r);
          const origin = { channel: context.channel, ...(context.reference ? { reference: context.reference } : {}) };
          const updated = await c.query("UPDATE applications SET state = $3, revision = $4, updated_at = now() WHERE id = $1 AND revision = $2", [applicationId, row.revision, JSON.stringify(r.state), r.state.revision]);
          if (updated.rowCount !== 1) throw new Error("locked application was not updated");
          await c.query("INSERT INTO application_commands (application_id, command_id, command_fingerprint, expected_revision, resulting_revision, outcome_code, outcome_metadata) VALUES ($1, $2, $3, $4, $5, 'OK', $6)", [applicationId, commandId, digest, expectedRevision, r.state.revision, JSON.stringify(ids)]);
          await c.query("INSERT INTO application_events (application_id, command_id, event_type, previous_revision, resulting_revision, affected_field_id, affected_record_id, actor_reference, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)", [applicationId, commandId, audit.eventType, row.revision, r.state.revision, audit.fieldId, audit.recordId, actorReference(actor), JSON.stringify({ ...audit.metadata, ...origin })]);
          return { ok: true, view: view(r.state), ...ids, replayed: false };
        });
      }),

    reconcile: (actor, applicationId, commandId) =>
      guarded(() =>
        transaction(pool, async (c) => {
          const application = loaded(await find(c, actor, applicationId, true));
          const done = (await c.query<{ outcome_metadata: { candidateId?: string; recordId?: string } }>("SELECT outcome_metadata FROM application_commands WHERE application_id = $1 AND command_id = $2", [applicationId, commandId])).rows[0];
          return { ...application, command: done ? { applied: true as const, ...done.outcome_metadata } : { applied: false as const } };
        }),
      ),

    previewRemoval: (actor, applicationId, recordId) =>
      guarded(async () => {
        const { registry, state } = open(await find(pool, actor, applicationId, false));
        return removalImpact(registry, state, recordId);
      }),

    archive: (actor, applicationId) =>
      guarded(() =>
        transaction(pool, async (c) => {
          browserOnly(actor);
          const row = await find(c, actor, applicationId, true);
          if (row.status === "archived") return;
          await c.query("UPDATE applications SET status = 'archived', updated_at = now() WHERE id = $1", [applicationId]);
          await c.query("INSERT INTO application_events (application_id, event_type, previous_revision, resulting_revision, actor_reference, metadata) VALUES ($1, 'application.archived', $2, $2, $3, $4)", [applicationId, row.revision, actorReference(actor), JSON.stringify({ from: row.status })]);
        }),
      ),
  };
}
