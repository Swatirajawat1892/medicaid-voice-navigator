import { describe, expect, it } from "vitest";
import { ground } from "@/core/voice/grounding";
import { fieldOf, input, turn } from "./fixtures";

/**
 * Manual call of 2026-12-23: a number said as two groups of five (with a pause, in words, then in one piece) was
 * refused three times, because the model sent it with a prefix the caller never said. The number here is
 * fictional, in the same shape. SYNTHETIC data; no provider.
 */
const phone = (value: string, said: Parameters<typeof input>[2]) => ground(input(fieldOf("applicant.phone"), value, said));

describe("a phone number the model sent with a prefix", () => {
  it.each(["+916145550123", "+91 61455 50123", "06145550123", "6145550123", "(614) 555-0123", "+1 614 555 0123"])("%s: the ten digits that were heard are kept", (value) => {
    expect(phone(value, [turn("61455.", 1), turn("50123", 2)])).toEqual({ ok: true, raw: "6145550123" });
    expect(phone(value, "6145550123")).toEqual({ ok: true, raw: "6145550123" });
  });
  it("other digits, or a longer change, are still refused", () => {
    expect(phone("+916145550124", "6145550123")).toMatchObject({ ok: false, code: "NOT_WHAT_WAS_SAID" });
    expect(phone("12346145550123", "6145550123")).toMatchObject({ ok: false, code: "NOT_WHAT_WAS_SAID" });
    expect(phone("614555012", "6145550123")).toMatchObject({ ok: false, code: "NOT_WHAT_WAS_SAID" });
  });
  it("a country code that was said is too many digits for the form, and is said so", () => {
    expect(phone("+916145550123", "plus nine one 61455 50123")).toMatchObject({ ok: false, code: "PART_MISSING", question: expect.stringContaining("without a country code") });
  });
});
