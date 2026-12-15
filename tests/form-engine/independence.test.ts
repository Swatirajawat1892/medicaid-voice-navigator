import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : []));
const engine = files("src/core/form-engine");
const form = files("forms");

describe("the form engine stands alone", () => {
  it("imports only zod and its own modules (and the engine never imports a form)", () => {
    for (const f of [...engine, ...form]) {
      const imports = [...readFileSync(f, "utf8").matchAll(/(?:from|import)\s+"([^"]+)"/g)].map((m) => m[1]!);
      for (const i of imports.filter((x) => x !== "zod")) {
        expect(i.startsWith("."), `${f} imports ${i}`).toBe(true);
        const target = path.normalize(path.join(path.dirname(f), i));
        const allowed = engine.includes(f) ? ["src/core/form-engine"] : ["src/core/form-engine", "forms"];
        expect(allowed.some((a) => target.startsWith(a)), `${f} imports ${i}`).toBe(true);
      }
    }
  });
  it("never evaluates strings, reads a clock or uses randomness", () => {
    for (const f of [...engine, ...form]) expect(readFileSync(f, "utf8"), f).not.toMatch(/\beval\(|new Function|Date\.now|new Date\(\)|Math\.random|randomUUID/);
  });
});
