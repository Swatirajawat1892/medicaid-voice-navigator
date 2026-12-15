import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadTrustedOrigins } from "@/config/origins";
import { CLARIFICATION_REASONS } from "@/core/application/clarification";
import { CommandSchema } from "@/core/application/command-schema";
import { ExecutionContext } from "@/core/application/execution-context";

const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? files(path.join(d, x.name)) : /\.tsx?$/.test(x.name) ? [path.join(d, x.name)] : []));

describe("clarification reasons", () => {
  it("are exactly the ones the form engine can report", () => {
    // Every `bad("CODE", true)` in the normalizer, plus the one code it passes as a condition.
    const source = readFileSync("src/core/form-engine/value-normalizer.ts", "utf8");
    const codes = [...source.matchAll(/bad\("([A-Z_]+)", true\)/g)].map((m) => m[1]!).concat([...source.matchAll(/bad\(o, o === "([A-Z_]+)"\)/g)].map((m) => m[1]!));
    expect([...new Set(codes)].sort()).toEqual([...CLARIFICATION_REASONS].sort());
  });
  it("anything else is refused, however code-like it looks", () => {
    const clarify = (reason: unknown) => CommandSchema.safeParse({ type: "clarify", address: { fieldId: "applicant.phone", recordId: null }, reason }).success;
    expect(CLARIFICATION_REASONS.every(clarify)).toBe(true);
    for (const r of ["MARIA_EXAMPLE", "INVALID_DATE", "invalid_format", "", null]) expect(clarify(r), String(r)).toBe(false);
  });
});

describe("execution context", () => {
  it("references must be opaque IDs, so speech or names cannot be passed along", () => {
    for (const turnId of ["my name is Maria", "", "a/b", "x".repeat(65)]) expect(() => ExecutionContext.voice({ turnId })).toThrow(TypeError);
  });
  it("only the server's own code creates one", () => {
    const users = files("src").filter((f) => /ExecutionContext\.(typed|voice|emr)\(/.test(readFileSync(f, "utf8")));
    expect(users.sort()).toEqual(["src/server/applications/http.ts", "src/server/applications/postgres-repository.ts", "src/server/applications/voice-port.ts"]);
    for (const f of files("src/components")) expect(readFileSync(f, "utf8"), f).not.toMatch(/execution-context/);
  });
});

describe("trusted origins", () => {
  it("default to the local address and can be configured exactly", () => {
    expect(loadTrustedOrigins({})).toEqual(["http://localhost:3000"]);
    expect(loadTrustedOrigins({ APP_ORIGINS: "https://demo.example, http://127.0.0.1:3000" })).toEqual(["https://demo.example", "http://127.0.0.1:3000"]);
  });
  it.each(["https://demo.example/", "https://demo.example/app", "demo.example", "http://demo.example", "*", "https://*", "ftp://localhost"])("refuses %s", (APP_ORIGINS) => expect(() => loadTrustedOrigins({ APP_ORIGINS })).toThrow(/APP_ORIGINS/));
});
