import { createHash, randomBytes, randomUUID } from "node:crypto";
import { type Actor, RepositoryError, type VoiceActor } from "../../core/application/repository";
import { type Pool, transaction } from "../db/pool";
import { actorReference, authorizeLocked, guarded } from "./postgres-repository";

/**
 * Lets a voice session work on one application without ever seeing the
 * browser's credential. Contract: docs/INTEGRATION_CONTRACT.md. Nothing calls
 * `redeem` yet; connecting the voice runtime is TASK-003D.
 *
 *  1. The browser asks for a grant on /api/applications/:id/voice-grant, the
 *     only path its session cookie is sent to.
 *  2. It passes the grant, in a request body, when it starts the voice session.
 *  3. The voice backend redeems it once and keeps the VoiceActor in memory.
 */
export const GRANT_SECONDS = 60;
/** As long as one provider session can last. */
export const BINDING_MINUTES = 60;

const hash = (grant: string) => createHash("sha256").update(grant).digest();

export interface VoiceAccess {
  /** NOT_FOUND if this browser session may not use the application. */
  issueGrant(actor: Actor, applicationId: string): Promise<{ grant: string; expiresInSeconds: number }>;
  /**
   * Null for anything that is not a fresh, unused grant with intact access.
   * A new binding ends the previous one of the same application.
   */
  redeem(grant: string): Promise<{ actor: VoiceActor; applicationId: string } | null>;
  /**
   * Call when the voice session ends. Harmless if it already has. When it
   * returns, no command of this binding can be applied any more.
   */
  end(actor: VoiceActor): Promise<void>;
}

export function createVoiceAccess(pool: Pool): VoiceAccess {
  return {
    issueGrant: (actor, applicationId) =>
      guarded(async () => {
        if (actor.voiceBindingId) throw new RepositoryError("NOT_PERMITTED"); // A voice session cannot extend itself.
        const grant = randomBytes(32).toString("base64url");
        const r = await pool.query(
          `INSERT INTO voice_bindings (id, application_id, session_id, grant_hash, grant_expires_at)
           SELECT $1, a.id, x.session_id, $2, now() + make_interval(secs => $3)
           FROM applications a JOIN application_access x ON x.application_id = a.id JOIN demo_sessions s ON s.id = x.session_id
           WHERE a.id = $4 AND x.session_id = $5 AND s.expires_at > now() AND a.status <> 'archived'`,
          [randomUUID(), hash(grant), GRANT_SECONDS, applicationId, actor.sessionId],
        );
        if (!r.rowCount) throw new RepositoryError("NOT_FOUND");
        return { grant, expiresInSeconds: GRANT_SECONDS };
      }),

    redeem: (grant) =>
      guarded(async () => {
        if (typeof grant !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(grant)) return null;
        return transaction(pool, async (c) => {
          // Locks the application first: one redemption at a time, and none while it is being archived.
          const found = (await c.query<{ id: string; application_id: string; session_id: string; revision: number }>(
            `SELECT b.id, b.application_id, b.session_id, a.revision
             FROM voice_bindings b JOIN applications a ON a.id = b.application_id JOIN demo_sessions s ON s.id = b.session_id
             WHERE b.grant_hash = $1 AND b.redeemed_at IS NULL AND b.grant_expires_at > now() AND s.expires_at > now() AND a.status <> 'archived'
             FOR UPDATE OF a, b`,
            [hash(grant)],
          )).rows[0];
          if (!found) return null;
          // Waiting for the lock takes time: check everything that can expire once more.
          const valid = await c.query("SELECT 1 FROM voice_bindings WHERE id = $1 AND grant_expires_at > clock_timestamp()", [found.id]);
          if (!valid.rowCount || !(await authorizeLocked(c, { sessionId: found.session_id }, found.application_id))) return null;
          await c.query("UPDATE voice_bindings SET ended_at = now() WHERE application_id = $1 AND redeemed_at IS NOT NULL AND ended_at IS NULL", [found.application_id]);
          await c.query("UPDATE voice_bindings SET redeemed_at = now(), expires_at = now() + make_interval(mins => $2) WHERE id = $1", [found.id, BINDING_MINUTES]);
          const actor: VoiceActor = { sessionId: found.session_id, voiceBindingId: found.id };
          await c.query("INSERT INTO application_events (application_id, event_type, previous_revision, resulting_revision, actor_reference) VALUES ($1, 'voice.bound', $2, $2, $3)", [found.application_id, found.revision, actorReference(actor)]);
          return { actor, applicationId: found.application_id };
        });
      }),

    end: (actor) =>
      guarded(async () => {
        await transaction(pool, async (c) => {
          // Application lock first: waits for a command that is being applied, and blocks every later one.
          const b = (await c.query<{ application_id: string; revision: number }>("SELECT b.application_id, a.revision FROM voice_bindings b JOIN applications a ON a.id = b.application_id WHERE b.id = $1 AND b.session_id = $2 FOR UPDATE OF a", [actor.voiceBindingId, actor.sessionId])).rows[0];
          if (!b) return;
          const r = await c.query("UPDATE voice_bindings SET ended_at = clock_timestamp() WHERE id = $1 AND redeemed_at IS NOT NULL AND ended_at IS NULL", [actor.voiceBindingId]);
          if (r.rowCount) await c.query("INSERT INTO application_events (application_id, event_type, previous_revision, resulting_revision, actor_reference) VALUES ($1, 'voice.ended', $2, $2, $3)", [b.application_id, b.revision, actorReference(actor)]);
        });
      }),
  };
}
