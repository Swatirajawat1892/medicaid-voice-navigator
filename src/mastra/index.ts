import { Mastra } from "@mastra/core";
import { loadEnv } from "../config/env";
import { sampleFieldDefinitionTool } from "./tools/sample-field-definition-tool";

// Fail fast: refuse to start outside synthetic mode.
loadEnv();

export const mastra = new Mastra({
  tools: { sampleFieldDefinitionTool },
  server: {
    port: 4111,
    // Studio and API stay bound to loopback; never expose publicly.
    host: "localhost",
  },
});
