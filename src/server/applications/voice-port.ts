import { createHash } from "node:crypto";
import { ExecutionContext } from "../../core/application/execution-context";
import { type Actor, type ApplicationRepository, type BrowserActor, RepositoryError, type VoiceActor } from "../../core/application/repository";
import { AccessEndedError, type ApplicationPort } from "../../core/voice/conversation";

/**
 * One voice binding's access to its one application. The actor and the
 * application are fixed here, by server code, from a redeemed grant: nothing
 * that comes from the browser or the model can change them.
 */
export function createVoicePort(repository: ApplicationRepository, actor: VoiceActor, applicationId: string): ApplicationPort {
  return createPort(repository, actor, applicationId, (turnId) => ExecutionContext.voice({ turnId }));
}
/** The same for typed text: the Mastra developer agent on its own sandbox application. */
export function createTypedPort(repository: ApplicationRepository, actor: BrowserActor, applicationId: string): ApplicationPort {
  return createPort(repository, actor, applicationId, () => ExecutionContext.typed());
}

function createPort(repository: ApplicationRepository, actor: Actor, applicationId: string, contextFor: (turnId: string) => ExecutionContext): ApplicationPort {
  const guard = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (e) {
      if (e instanceof RepositoryError && e.code === "NOT_FOUND") throw new AccessEndedError();
      throw e;
    }
  };
  return {
    load: async () => (await guard(repository.load(actor, applicationId))).view,
    revision: () => guard(repository.revision(actor, applicationId)),
    execute: (command, o) => guard(repository.execute(actor, applicationId, { commandId: o.commandId, expectedRevision: o.expectedRevision, command }, contextFor(o.turnId))),
    reconcile: async (commandId) => {
      const { view, command } = await guard(repository.reconcile(actor, applicationId, commandId));
      return { view, command };
    },
  };
}

/** The same action of the same binding always gets the same command ID, so a doubled tool call is applied once. */
export function commandIdFor(bindingId: string, action: string): string {
  const h = createHash("sha256").update(`${bindingId}\n${action}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
