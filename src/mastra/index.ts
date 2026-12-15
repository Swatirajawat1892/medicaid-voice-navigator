import { Mastra } from "@mastra/core";
import { medicaidAssistant } from "./agents/medicaid-assistant";
import { savedApplicationAssistant } from "./agents/saved-application-assistant";
import { voiceRoutes } from "./routes/voice-routes";
import { confirmAnswersTool, proposeAnswersTool } from "./tools/application-tools";
import { savedApplicationTools } from "./tools/saved-application-tools";
import { sampleFieldDefinitionTool } from "./tools/sample-field-definition-tool";
// runtime loads env first and fails fast outside synthetic mode
import "./runtime";

export const mastra = new Mastra({
  agents: { medicaidAssistant, savedApplicationAssistant },
  tools: {
    sampleFieldDefinitionTool,
    propose_answers: proposeAnswersTool,
    confirm_answers: confirmAnswersTool,
    ...savedApplicationTools,
  },
  server: {
    port: 4111,
    // Studio and API stay bound to loopback; never expose publicly.
    host: "localhost",
    apiRoutes: voiceRoutes,
    // Only the local Next.js app (and Studio itself) may call from a browser.
    cors: { origin: ["http://localhost:3000", "http://localhost:4111"] },
  },
});
