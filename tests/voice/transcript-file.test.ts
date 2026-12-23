import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { transcriptFile } from "@/integrations/realtime/transcript-file";

/** SYNTHETIC DEMO ONLY: the local transcript file (VOICE_TRANSCRIPTS_DIR). */
const dirs: string[] = [];
const fresh = () => { const d = mkdtempSync(path.join(tmpdir(), "transcripts-")); dirs.push(d); return path.join(d, "calls"); };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("demo transcript file", () => {
  it("writes what was said, the gate's decision and why answers were refused, readable only by the owner", () => {
    const dir = fresh();
    const t = transcriptFile(dir, "vs_0000-abcdef12", "gpt-realtime-2.1-mini, reasoning minimal, context bounded", () => 65_000);
    t.assistant("What is your phone number?", "completed");
    t.user(3, "six one four", "accepted", "accepted");
    t.event({ kind: "response_held", reason: "phone" });
    t.user(4, "mmm", "clarify", "low_confidence");
    t.event({ kind: "grounding", code: "NOT_WHAT_WAS_SAID", fieldId: "applicant.phone" });
    t.event({ kind: "grounding", code: "GROUNDED", fieldId: "applicant.phone" });
    t.event({ kind: "confirmation", code: "AFFIRMED", reason: "answer_itself", fieldId: "applicant.is_homeless" });
    t.event({ kind: "speech_started" });
    t.refusedCall("propose_answer", '{"value":"+916145550123"}', "NOT_WHAT_WAS_SAID");
    const [file] = readdirSync(dir);
    const text = readFileSync(path.join(dir, file!), "utf8");
    expect(text).toMatch(/^SYNTHETIC DEMO CALL/);
    expect(text).toContain("01:05 Assistant: What is your phone number?");
    expect(text).toContain("01:05 You [3]: six one four");
    expect(text).toContain("You [4] (clarify: low_confidence): mmm");
    expect(text).toContain("waiting for the rest of the answer (phone)");
    expect(text).toContain("answer not taken: NOT_WHAT_WAS_SAID (applicant.phone)");
    expect(text).toContain("confirmed from the answer itself (applicant.is_homeless)");
    expect(text).toContain(`model's propose_answer was: {"value":"+916145550123"} (NOT_WHAT_WAS_SAID)`);
    expect(text).not.toContain("GROUNDED");
    expect(text).not.toContain("speech_started");
    expect(statSync(path.join(dir, file!)).mode & 0o077).toBe(0);
  });
  it("a call that never said anything leaves no file", () => {
    const dir = fresh();
    transcriptFile(dir, "vs_1", "x", () => 0);
    expect(existsSync(dir)).toBe(false);
  });
});
