import { randomUUID } from "node:crypto";
import { loadDatabaseTarget } from "../../config/database";
import type { ApplicationRepository } from "../../core/application/repository";
import { ApplicationConversation } from "../../core/voice/conversation";
import type { ContextMode } from "../../core/voice/selection";
import type { ApplicationAccess } from "../../integrations/realtime/voice-session-manager";
import { confirmationPlan, READ_BACK_ALWAYS } from "../../../forms/ohio-medicaid/2025-11/confirmation";
import { IMMEDIATE_ONLY } from "../../core/voice/policy";
import { contactIsPerson1, spokenChoices } from "../../../forms/ohio-medicaid/2025-11/voice";
import { observeRepository } from "../../observability/database-instrumentation";
import { recordHarnessEvent } from "../../observability/harness-instrumentation";
import { createPool, type Pool } from "../db/pool";
import { findRegistry } from "./forms";
import { createPostgresRepository as plainRepository } from "./postgres-repository";
import { createVoiceAccess, type VoiceAccess } from "./voice-access";
import { createSessionService } from "./sessions";
import { commandIdFor, createTypedPort, createVoicePort } from "./voice-port";

/** The same repository, with its calls timed (docs/OBSERVABILITY.md). */
const createPostgresRepository = (p: Pool) => observeRepository(plainRepository(p));

/** Saved applications for the voice backend (Mastra process). Same repository and rules as the web API, with its own connections. */
export function createApplicationAccess(services: () => { repository: ApplicationRepository; voice: VoiceAccess }, o: { confirmation?: "grouped" | "immediate"; yesNo?: "read_back" | "answer"; context?: ContextMode } = {}): ApplicationAccess {
  return {
    open: async (grant, record) => {
      const { repository, voice } = services();
      const redeemed = await voice.redeem(grant);
      if (!redeemed) return null;
      const { actor, applicationId } = redeemed;
      const end = () => voice.end(actor);
      try {
        const port = createVoicePort(repository, actor, applicationId);
        const { formId, schemaVersion } = await port.load();
        const registry = findRegistry(formId, schemaVersion)!;
        const plan = { ...(o.confirmation === "grouped" ? confirmationPlan : IMMEDIATE_ONLY), streamline: o.yesNo === "answer" ? { except: READ_BACK_ALWAYS } : null };
        const conversation = await ApplicationConversation.open({ registry, port, phrases: spokenChoices, sameAnswers: contactIsPerson1, record, plan, commandId: (action) => commandIdFor(actor.voiceBindingId, action), ...(o.context ? { context: o.context } : {}) });
        return { conversation, applicationId, bindingId: actor.voiceBindingId, end };
      } catch (e) {
        // Never leave a permission behind that nobody uses.
        await end().catch(() => undefined);
        throw e;
      }
    },
  };
}

let pool: Pool | null = null;
const connection = () => (pool ??= createPool(loadDatabaseTarget(), { max: 5, application_name: "medicaid-voice-navigator-voice" }));

/**
 * SYNTHETIC. A saved application of its own for the Mastra Studio text agent,
 * created on first use. It belongs to a session nobody else has.
 */
export async function openSandboxConversation(): Promise<{ conversation: ApplicationConversation; applicationId: string }> {
  const repository = createPostgresRepository(connection());
  const { actor } = await createSessionService(connection()).issue();
  const { applicationId, view } = await repository.create(actor, { requestId: randomUUID(), start: "empty" });
  const conversation = await ApplicationConversation.open({ registry: findRegistry(view.formId, view.schemaVersion)!, port: createTypedPort(repository, actor, applicationId), phrases: spokenChoices, record: recordHarnessEvent, commandId: (action) => commandIdFor(applicationId, action) });
  return { conversation, applicationId };
}

/** Connects on first use: the voice server starts, and the first-name test works, without a database. */
export const applicationAccess = (confirmation: "grouped" | "immediate", context: ContextMode = "full", yesNo: "read_back" | "answer" = "read_back"): ApplicationAccess => createApplicationAccess(() => {
  return { repository: createPostgresRepository(connection()), voice: createVoiceAccess(connection()) };
}, { confirmation, context, yesNo });
