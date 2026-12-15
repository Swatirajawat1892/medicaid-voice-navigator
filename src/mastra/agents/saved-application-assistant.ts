import { Agent } from "@mastra/core/agent";
import { env } from "../runtime";
import { SANDBOX_INSTRUCTIONS, savedApplicationTools } from "../tools/saved-application-tools";

/**
 * Text agent for trying the saved-application tools in Studio (TASK-003D).
 * Same tools, checks and form engine as the voice assistant, on a sandbox
 * application of its own. Synthetic data only.
 */
export const savedApplicationAssistant = new Agent({
  id: "saved-application-assistant",
  name: "Saved application assistant (synthetic demo)",
  description: "Fills in a sandbox Medicaid application in PostgreSQL by text, with the same tools as the voice assistant. Synthetic data only.",
  instructions: SANDBOX_INSTRUCTIONS,
  model: env.MASTRA_AGENT_MODEL,
  tools: savedApplicationTools,
});
