import { randomUUID } from "node:crypto";
import { loadTestDatabaseTarget } from "@/config/database";
import type { ApplicationCommand } from "@/core/application/commands";
import type { Actor, ApplicationRepository, ExecuteResult } from "@/core/application/repository";
import type { ApplicationView, FieldView } from "@/core/application/view";
import { answerKey, type FormState, restoreFormState } from "@/core/form-engine";
import { createPostgresRepository } from "@/server/applications/postgres-repository";
import { createSessionService } from "@/server/applications/sessions";
import { createPool, type Pool } from "@/server/db/pool";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";

export const TODAY = "2026-12-15";
export const testPool = (options = {}): Pool => createPool(loadTestDatabaseTarget(), options);
export const repositoryOn = (pool: Pool): ApplicationRepository => createPostgresRepository(pool, { today: () => TODAY });
export const newActor = async (pool: Pool): Promise<Actor> => (await createSessionService(pool).issue()).actor;

/** SYNTHETIC. Drives one stored application the way the UI does. Nothing is kept here except the last revision seen. */
export async function openApplication(pool: Pool, start: "empty" | "example" = "empty") {
  const repository = repositoryOn(pool);
  const actor = await newActor(pool);
  const created = await repository.create(actor, { requestId: randomUUID(), start });
  const id = created.applicationId;
  let revision = created.view.revision;

  const run = async (command: ApplicationCommand): Promise<ExecuteResult> => {
    const r = await repository.execute(actor, id, { commandId: randomUUID(), expectedRevision: revision, command });
    revision = r.view.revision;
    return r;
  };
  const must = async (command: ApplicationCommand) => {
    const r = await run(command);
    if (!r.ok) throw new Error(`${JSON.stringify(command)}: ${r.code}`);
    return r;
  };
  const at = (fieldId: string, recordId: string | null = null) => ({ fieldId, recordId });
  const self = {
    id, actor, repository, run, must,
    propose: async (fieldId: string, raw: unknown, recordId: string | null = null) => (await must({ type: "propose", address: at(fieldId, recordId), raw })).candidateId!,
    confirm: (fieldId: string, candidateId: string, recordId: string | null = null) => run({ type: "confirm", address: at(fieldId, recordId), candidateId }),
    set: async (fieldId: string, raw: unknown, recordId: string | null = null) => {
      const candidateId = await self.propose(fieldId, raw, recordId);
      const r = await self.confirm(fieldId, candidateId, recordId);
      if (!r.ok) throw new Error(`confirm ${fieldId}: ${r.code}`);
    },
    add: async (groupId: string, o: { parentId?: string; tag?: string } = {}) => (await must({ type: "add_record", groupId, ...o })).recordId!,
    /** Read again through a new repository with its own connections, so nothing can come from memory. */
    reload: async (): Promise<ApplicationView> => {
      const other = testPool({ max: 1 });
      try {
        return (await repositoryOn(other).load(actor, id)).view;
      } finally {
        await other.end();
      }
    },
    field: async (fieldId: string, recordId: string | null = null) => findField(await self.reload(), fieldId, recordId),
    /** The stored state itself, straight from the table. */
    stored: async (): Promise<FormState> => {
      const { rows } = await pool.query<{ state: unknown; revision: number }>("SELECT state, revision FROM applications WHERE id = $1", [id]);
      const r = restoreFormState(reg, rows[0]!.state);
      if (!r.ok) throw new Error(r.issues.join("; "));
      if (r.state.revision !== rows[0]!.revision) throw new Error("revision mismatch");
      return r.state;
    },
    counts: async () => {
      const n = async (table: string) => Number((await pool.query(`SELECT count(*) AS n FROM ${table} WHERE application_id = $1`, [id])).rows[0].n);
      return { commands: await n("application_commands"), events: await n("application_events") };
    },
    get revision() {
      return revision;
    },
  };
  return self;
}

export const allFields = (v: ApplicationView): FieldView[] => v.sections.flatMap((s) => [...s.fields, ...s.groups.flatMap((g) => g.records.flatMap((r) => r.fields))]);
export const findField = (v: ApplicationView, fieldId: string, recordId: string | null = null): FieldView => allFields(v).find((f) => f.key === answerKey({ fieldId, recordId }))!;
export const findGroup = (v: ApplicationView, groupId: string) => v.sections.flatMap((s) => s.groups).find((g) => g.groupId === groupId)!;
export const person = (v: ApplicationView, name: string) => v.people.find((p) => p.name === name)!.recordId;
