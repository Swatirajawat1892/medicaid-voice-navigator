import { Agent } from "@mastra/core/agent";
import { buildAssistantInstructions } from "../../core/harness/instructions";
import { env, repo, STUDIO_SCOPE, studioReady } from "../runtime";
import { confirmAnswersTool, proposeAnswersTool } from "../tools/application-tools";

/**
 * Studio text agent. Same instructions builder, tools and executor policies
 * as the voice runtime; operates on the Studio sandbox session only.
 */
export const medicaidAssistant = new Agent({
  id: "medicaid-assistant",
  name: "Medicaid Assistant (synthetic demo)",
  description: "Collects and confirms the applicant's first name using the shared execution harness. Synthetic data only.",
  instructions: async () => {
    await studioReady;
    return buildAssistantInstructions("studio", await repo.getState(STUDIO_SCOPE.sessionId));
  },
  model: env.MASTRA_AGENT_MODEL,
  tools: { propose_answers: proposeAnswersTool, confirm_answers: confirmAnswersTool },
});
