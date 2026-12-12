import { describe, expect, it } from "vitest";
import { transcriptMentionsValue } from "@/core/harness/readback";

describe("transcriptMentionsValue", () => {
  it.each([
    ["I have Maria, is that right?", "Maria", true],
    ["That's M-A-R-I-A?", "Maria", true],
    ["Your name is José.", "Jose", true],
    ["Sure, take your time.", "Maria", false],
    ["", "Maria", false],
    ["Anything", "", false],
  ])("%j mentions %j => %s", (transcript, value, expected) => {
    expect(transcriptMentionsValue(transcript, value)).toBe(expected);
  });
});
