import { createTool } from "@mastra/core/tools";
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
      const { result } = await execute({
        scope: STUDIO_SCOPE,
        toolName: name,
        rawArguments: input,
        toolCallId: agent.toolCallId,
        turn,
      });
      return result;
    },
  });
}

export const proposeAnswersTool = studioTool("propose_answers");
export const confirmAnswersTool = studioTool("confirm_answers");
