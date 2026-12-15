import { loadDatabaseTarget } from "../../config/database";
import type { ApplicationRepository } from "../../core/application/repository";
import { ApplicationConversation } from "../../core/voice/conversation";
import type { ApplicationAccess } from "../../integrations/realtime/voice-session-manager";
import { spokenChoices } from "../../../forms/ohio-medicaid/2025-11/voice";
import { createPool, type Pool } from "../db/pool";
import { findRegistry } from "./forms";
import { createPostgresRepository } from "./postgres-repository";
import { createVoiceAccess, type VoiceAccess } from "./voice-access";
import { commandIdFor, createVoicePort } from "./voice-port";

/** Saved applications for the voice backend (Mastra process). Same repository and rules as the web API, with its own connections. */
export function createApplicationAccess(services: () => { repository: ApplicationRepository; voice: VoiceAccess }): ApplicationAccess {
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
        const conversation = await ApplicationConversation.open({ registry, port, phrases: spokenChoices, record, commandId: (action) => commandIdFor(actor.voiceBindingId, action) });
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
/** Connects on first use: the voice server starts, and the first-name test works, without a database. */
export const applicationAccess: ApplicationAccess = createApplicationAccess(() => {
  pool ??= createPool(loadDatabaseTarget(), { max: 5, application_name: "medicaid-voice-navigator-voice" });
  return { repository: createPostgresRepository(pool), voice: createVoiceAccess(pool) };
});
