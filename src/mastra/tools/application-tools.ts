import { createTool } from "@mastra/core/tools";
import type { ConfirmationEvidence } from "../../core/harness/confirmation-evidence";
import { ERROR_MESSAGES } from "../../core/harness/errors";
import { applyPresentation } from "../../core/harness/presentation";
import { TOOL_SPECS, ToolResultSchema, type ToolName, type ToolResult } from "../../core/harness/tool-specs";
import { execute, repo, STUDIO_SCOPE, studioReady, studioTurns } from "../runtime";
import { passthroughSchema } from "./passthrough-schema";

/**
 * Mastra-facing wrappers for the Studio text agent. Definitions come from the
 * shared TOOL_SPECS; execution goes through the shared executor with a
 * server-defined scope. Client-supplied requestContext is ignored.
 * Direct calls without an agent turn (e.g. POST /api/tools/:id/execute or the
 * Studio tool playground) are refused: there is no turn to confirm against.
 */
/**
 * The user's own latest typed message from the agent run (not model output).
 * Handles plain {role, content: string}, content-part arrays, and Mastra's
 * stored format {content: {parts: [{type: "text", text}]}}.
 */
export function lastUserText(messages: unknown): string | null {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown };
    if (m?.role !== "user") continue;
    const c = m.content as unknown;
    if (typeof c === "string") return c;
    const parts = Array.isArray(c) ? c : Array.isArray((c as { parts?: unknown })?.parts) ? (c as { parts: unknown[] }).parts : null;
    if (parts) {
      const text = parts
        .map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : ""))
        .join(" ")
        .trim();
      return text || null;
    }
    return null;
  }
  return null;
}

function studioTool(name: ToolName) {
  const spec = TOOL_SPECS[name];
  return createTool({
    id: name,
    description: spec.description,
    inputSchema: passthroughSchema(spec.input),
    outputSchema: ToolResultSchema,
    execute: async (input, context): Promise<ToolResult> => {
      const agent = context?.agent;
      if (!agent?.toolCallId || !agent.runId) {
        return { ok: false, tool: name, code: "AGENT_CONTEXT_REQUIRED", message: ERROR_MESSAGES.AGENT_CONTEXT_REQUIRED };
      }
      await studioReady;
      const state = await repo.getState(STUDIO_SCOPE.sessionId);
      const { turn, deliveredPrevious } = studioTurns.observeRun(agent.runId, state?.version ?? 0);
      if (deliveredPrevious) {
        await repo.transact(STUDIO_SCOPE.sessionId, (d) =>
          applyPresentation(d.state, { outcome: "delivered", ...deliveredPrevious }),
        );
      }
      // Both tools are checked against the user's own last message (never model text).
      const evidence: ConfirmationEvidence = { kind: "text_message", text: lastUserText(agent.messages) };
      const { result } = await execute({
        scope: STUDIO_SCOPE,
        toolName: name,
        rawArguments: input,
        toolCallId: agent.toolCallId,
        turn,
        evidence,
      });
      return result;
    },
  });
}

export const proposeAnswersTool = studioTool("propose_answers");
export const confirmAnswersTool = studioTool("confirm_answers");
