import { Mastra } from "@mastra/core";
import { medicaidAssistant } from "./agents/medicaid-assistant";
import { savedApplicationAssistant } from "./agents/saved-application-assistant";
import { voiceRoutes } from "./routes/voice-routes";
import { confirmAnswersTool, proposeAnswersTool } from "./tools/application-tools";
import { savedApplicationTools } from "./tools/saved-application-tools";
import { sampleFieldDefinitionTool } from "./tools/sample-field-definition-tool";
import { loadTrustedOrigins } from "../config/origins";
import { ohioMedicaidRegistry } from "../../forms/ohio-medicaid/2025-11";
import { startObservability } from "../observability";
import { loadObservabilityConfig } from "../observability/config";
// runtime loads env first and fails fast outside synthetic mode
import { env } from "./runtime";

const { fields, sections, groups } = ohioMedicaidRegistry.form;
const observability = await startObservability(loadObservabilityConfig(), {
  fields: new Map(fields.map((f) => [f.id, f.section])), sections: new Set(sections.map((s) => s.id)), groups: new Set(groups.map((g) => g.id)),
});
// The same address the web app uses to reach this server. Always on this computer.
const self = new URL(env.MASTRA_BASE_URL);

export const mastra = new Mastra({
  ...observability.mastra,
  agents: { medicaidAssistant, savedApplicationAssistant },
  tools: {
    sampleFieldDefinitionTool,
    propose_answers: proposeAnswersTool,
    confirm_answers: confirmAnswersTool,
    ...savedApplicationTools,
  },
  server: {
    port: Number(self.port || 4111),
    // Studio and API stay bound to loopback; never expose publicly.
    host: "localhost",
    apiRoutes: voiceRoutes,
    // Only the local Next.js app (and Studio itself) may call from a browser.
    cors: { origin: [...loadTrustedOrigins(), `http://localhost:${self.port || 4111}`] },
  },
});
