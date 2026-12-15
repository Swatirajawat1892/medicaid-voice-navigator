import type { Provenance } from "@/core/form-engine";

/**
 * Where a command came from, as established by server code. It decides the
 * provenance stored with an answer, so it must never be built from a request
 * body or from arguments a language model produced.
 *
 * The private field makes that enforceable: an object that was parsed from
 * JSON, spread or cast is not an ExecutionContext, and the repository refuses
 * it at runtime. Server code creates one from facts it verified itself:
 *  - typed: a same-origin request with a valid browser session;
 *  - voice: a turn accepted by the voice runtime's own input gate;
 *  - emr:   a record returned by the server's EMR adapter (none exists yet).
 */
export type Channel = "typed" | "voice" | "emr";

const REFERENCE = /^[A-Za-z0-9_-]{1,64}$/;

export class ExecutionContext {
  readonly #channel: Channel;
  readonly #reference: string | null;

  private constructor(channel: Channel, reference: string | null) {
    // References are opaque IDs. Refusing anything else keeps answers and transcripts out of the audit trail.
    if (reference !== null && !REFERENCE.test(reference)) throw new TypeError("ExecutionContext: reference must be an opaque ID");
    this.#channel = channel;
    this.#reference = reference;
  }

  static typed(): ExecutionContext {
    return new ExecutionContext("typed", null);
  }
  /** `turnId`: the accepted user turn this command answers. */
  static voice(input: { turnId: string }): ExecutionContext {
    return new ExecutionContext("voice", input.turnId);
  }
  /** `recordRef`: opaque pointer to the source record. */
  static emr(input: { recordRef: string }): ExecutionContext {
    return new ExecutionContext("emr", input.recordRef);
  }
  static isTrusted(x: unknown): x is ExecutionContext {
    return typeof x === "object" && x !== null && #channel in x;
  }

  get channel(): Channel {
    return this.#channel;
  }
  get reference(): string | null {
    return this.#reference;
  }

  /** Provenance for a value proposed with this command. Voice references include the binding, so turns of different calls never mix. */
  provenance(commandId: string, voiceBindingId: string | null): Provenance {
    switch (this.#channel) {
      case "typed": return { source: "typed", evidenceRef: `command:${commandId}` };
      case "voice": return { source: "user_statement", evidenceRef: `voice:${voiceBindingId}/${this.#reference}` };
      case "emr": return { source: "prefill", evidenceRef: `emr:${this.#reference}` };
    }
  }
}
