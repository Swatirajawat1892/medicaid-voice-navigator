import { describe, expect, it } from "vitest";
import { describeEnv, EnvValidationError, loadEnv } from "@/config/env";

describe("loadEnv", () => {
  it("defaults to synthetic mode with the mock EMR adapter", () => {
    const env = loadEnv({});
    expect(env.APP_MODE).toBe("synthetic");
    expect(env.EMR_ADAPTER).toBe("mock");
    expect(env.MASTRA_BASE_URL).toBe("http://localhost:4111");
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });

  it("treats empty strings as unset", () => {
    expect(loadEnv({ APP_MODE: "", OPENAI_API_KEY: "" }).APP_MODE).toBe("synthetic");
  });

  it.each([
    ["APP_MODE", "production"],
    ["EMR_ADAPTER", "live"],
    ["MASTRA_BASE_URL", "not a url"],
  ])("rejects %s=%s", (key, value) => {
    expect(() => loadEnv({ [key]: value })).toThrow(EnvValidationError);
  });

  it("never includes values in the error message", () => {
    try {
      loadEnv({ APP_MODE: "secret-looking-value" });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toContain("APP_MODE");
      expect((err as Error).message).not.toContain("secret-looking-value");
    }
  });

  it("describeEnv reports key presence, never the key", () => {
    const summary = describeEnv(loadEnv({ OPENAI_API_KEY: "sk-test-not-real" }));
    expect(summary.openAiKeyConfigured).toBe(true);
    expect(JSON.stringify(summary)).not.toContain("sk-test-not-real");
  });
});
