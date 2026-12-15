import type { AddressValue, FieldDef, FieldValue, MoneyValue } from "./types";

/**
 * Turns raw input into a typed value, or says exactly why it cannot. Never
 * guesses: "I don't know" is UNKNOWN_VALUE (defer the question), not false,
 * zero or an empty answer; ambiguous input asks for clarification.
 */
export type NormalizeCode =
  | "UNKNOWN_VALUE" | "EMPTY" | "INVALID_FORMAT" | "INVALID_DATE" | "AMBIGUOUS_DATE" | "INVALID_OPTION" | "AMBIGUOUS_FREQUENCY"
  | "GROSS_REQUIRED" | "BASIS_UNSPECIFIED" | "NOT_COLLECTABLE";

export type Normalized = { ok: true; value: FieldValue } | { ok: false; code: NormalizeCode; needsClarification: boolean };

const good = (value: FieldValue): Normalized => ({ ok: true, value });
const bad = (code: NormalizeCode, needsClarification = false): Normalized => ({ ok: false, code, needsClarification });

const UNKNOWN = /^(i\s+)?(do\s*n['’]?t|do\s+not)\s+(know|remember)|^(not\s+sure|unsure|unknown|no\s+idea|idk|dunno|maybe|n\/?a|\?+|tbd)\.?$/i;

export const US_STATES: Readonly<Record<string, string>> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  PR: "Puerto Rico", GU: "Guam", VI: "U.S. Virgin Islands", AS: "American Samoa", MP: "Northern Mariana Islands",
};

function usState(raw: string): string | null {
  const s = raw.trim().replace(/\.$/, "");
  if (Object.hasOwn(US_STATES, s.toUpperCase())) return s.toUpperCase();
  return Object.entries(US_STATES).find(([, name]) => name.toLowerCase() === s.toLowerCase())?.[0] ?? null;
}

const isRealDate = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 1800 && y <= 2200 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const pad = (n: number) => String(n).padStart(2, "0");

/** Stores ISO (YYYY-MM-DD), or YYYY-MM / YYYY where the field accepts partial dates. Slashes are US order, as printed on the form. */
function date(raw: string, partial: boolean): Normalized {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(raw);
  if (iso || us) {
    const [y, m, d] = (iso ? [iso[1], iso[2], iso[3]] : [us![3], us![1], us![2]]).map(Number) as [number, number, number];
    return isRealDate(y, m, d) ? good(`${y}-${pad(m)}-${pad(d)}`) : bad("INVALID_DATE");
  }
  if (/^\d{1,2}[/-]\d{1,2}[/-]\d{2}$/.test(raw)) return bad("AMBIGUOUS_DATE", true); // two-digit year
  const ym = /^(\d{4})-(\d{1,2})$/.exec(raw) ?? /^(\d{1,2})\/(\d{4})$/.exec(raw);
  if (ym) {
    const [y, m] = raw.includes("/") ? [Number(ym[2]), Number(ym[1])] : [Number(ym[1]), Number(ym[2])];
    if (!isRealDate(y, m, 1)) return bad("INVALID_DATE");
    return partial ? good(`${y}-${pad(m)}`) : bad("AMBIGUOUS_DATE", true);
  }
  if (/^\d{4}$/.test(raw)) return !isRealDate(Number(raw), 1, 1) ? bad("INVALID_DATE") : partial ? good(raw) : bad("AMBIGUOUS_DATE", true);
  return bad("INVALID_DATE");
}

/** Plain decimal with optional thousands separators. Rejects "12k", "1,2,3" and scientific notation. */
function decimal(raw: string): number | null {
  if (!/^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(raw)) return null;
  return Number(raw.replaceAll(",", ""));
}

function cents(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && Math.abs(raw * 100 - Math.round(raw * 100)) < 1e-6 ? Math.round(raw * 100) : null;
  if (typeof raw !== "string") return null;
  const s = raw.trim().replace(/^\$\s*/, "").replace(/\s*(dollars?|usd)$/i, "");
  return /\.\d{3,}$/.test(s) || decimal(s) === null ? null : Math.round(decimal(s)! * 100);
}

/**
 * Money input: a number or string, or { amount, basis }. A field printed as
 * gross accepts only amounts stated as gross: net pay is never stored as
 * gross, and an unstated basis needs clarification.
 */
function money(raw: unknown, grossOnly: boolean): Normalized {
  const obj = raw !== null && typeof raw === "object" ? (raw as { amount?: unknown; basis?: unknown }) : { amount: raw, basis: undefined };
  const n = cents(obj.amount);
  if (n === null) return typeof obj.amount === "string" && UNKNOWN.test(obj.amount.trim()) ? bad("UNKNOWN_VALUE") : bad("INVALID_FORMAT");
  if (grossOnly) {
    if (obj.basis === "net") return bad("GROSS_REQUIRED", true);
    if (obj.basis !== "gross") return bad("BASIS_UNSPECIFIED", true);
  }
  const value: MoneyValue = { currency: "USD", cents: n, ...(grossOnly ? { basis: "gross" as const } : {}) };
  return good(value);
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Pay-frequency wording. "Bimonthly" can mean twice a month or every two months, so it is never guessed. */
const FREQUENCY_WORDS: Record<string, string> = {
  "every week": "weekly", "once a week": "weekly", "every 2 weeks": "biweekly", "every two weeks": "biweekly", "every other week": "biweekly", "bi weekly": "biweekly",
  "twice a month": "twice_monthly", "two times a month": "twice_monthly", "semi monthly": "twice_monthly", semimonthly: "twice_monthly", "twice monthly": "twice_monthly",
  "every month": "monthly", "once a month": "monthly", annually: "yearly", "once a year": "yearly", "every year": "yearly",
};

function option(field: FieldDef, raw: unknown): { value: string } | NormalizeCode {
  if (typeof raw !== "string") return "INVALID_FORMAT";
  const k = key(raw);
  const opts = field.options ?? [];
  const hit = opts.find((o) => o.value === raw.trim()) ?? opts.find((o) => key(o.label) === k || key(o.value) === k);
  if (hit) return { value: hit.value };
  if (opts.some((o) => o.value === "twice_monthly")) {
    if (/^bi ?monthly$/.test(k)) return "AMBIGUOUS_FREQUENCY";
    const mapped = FREQUENCY_WORDS[k];
    if (mapped && opts.some((o) => o.value === mapped)) return { value: mapped };
  }
  return UNKNOWN.test(raw.trim()) ? "UNKNOWN_VALUE" : "INVALID_OPTION";
}

function address(raw: unknown): Normalized {
  if (raw === null || typeof raw !== "object") return bad("INVALID_FORMAT", true);
  const r = raw as Record<string, unknown>;
  const str = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim().replace(/\s+/g, " ") : "");
  const state = usState(str("state"));
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(str("zip"));
  if (!str("line1") || !str("city") || !state || !zip) return bad("INVALID_FORMAT", true);
  const value: AddressValue = { line1: str("line1"), unit: str("unit") || null, city: str("city"), state, zip: zip[2] ? `${zip[1]}-${zip[2]}` : zip[1]!, county: str("county") || null };
  return good(value);
}

export function normalizeValue(field: FieldDef, raw: unknown): Normalized {
  if (raw === null || raw === undefined) return bad("EMPTY");
  if (typeof raw === "string") {
    if (raw.trim() === "") return bad("EMPTY");
    // Free text may legitimately say anything; every other type treats these as unknown.
    if (!["text", "person_name"].includes(field.dataType) && UNKNOWN.test(raw.trim())) return bad("UNKNOWN_VALUE");
  }
  switch (field.dataType) {
    case "text": {
      if (typeof raw !== "string") return bad("INVALID_FORMAT");
      const s = raw.normalize("NFC").trim().replace(/\s+/g, " ");
      if (UNKNOWN.test(s)) return bad("UNKNOWN_VALUE");
      if (field.validation.format === "us_state") {
        const st = usState(s);
        return st ? good(st) : bad("INVALID_FORMAT");
      }
      return good(s);
    }
    case "person_name": {
      if (typeof raw !== "string") return bad("INVALID_FORMAT");
      const s = raw.normalize("NFC").trim().replace(/\s+/g, " ");
      return /^\p{L}[\p{L}\p{M}' .-]{0,49}$/u.test(s) ? good(s) : bad("INVALID_FORMAT");
    }
    case "boolean": {
      if (typeof raw === "boolean") return good(raw);
      if (typeof raw !== "string") return bad("INVALID_FORMAT");
      const k = key(raw);
      return ["yes", "y", "true"].includes(k) ? good(true) : ["no", "n", "false"].includes(k) ? good(false) : bad("INVALID_FORMAT", true);
    }
    case "integer": case "decimal": {
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? decimal(raw.trim()) : null;
      if (n === null || !Number.isFinite(n) || (field.dataType === "integer" && !Number.isInteger(n))) return bad("INVALID_FORMAT");
      return good(n);
    }
    case "date":
      return typeof raw === "string" ? date(raw.trim(), field.validation.datePrecision === "partial") : bad("INVALID_DATE");
    case "money":
      return money(raw, field.validation.moneyBasis === "gross");
    case "enum": {
      const o = option(field, raw);
      return typeof o === "string" ? bad(o, o === "AMBIGUOUS_FREQUENCY") : good(o.value);
    }
    case "multi_select": {
      const list = Array.isArray(raw) ? raw : [raw];
      if (list.length === 0) return bad("EMPTY");
      const picked = new Set<string>();
      for (const item of list) {
        const o = option(field, item);
        if (typeof o === "string") return bad(o);
        picked.add(o.value);
      }
      // Stored in form order so equal selections are equal values.
      return good(field.options!.filter((o) => picked.has(o.value)).map((o) => o.value));
    }
    case "phone": {
      if (typeof raw !== "string" || !/^[\d\s().+-]+$/.test(raw.trim())) return bad("INVALID_FORMAT");
      const d = raw.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
      return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? good(`+1${d}`) : bad("INVALID_FORMAT");
    }
    case "email": {
      const s = typeof raw === "string" ? raw.trim() : "";
      return s.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(s) ? good(s) : bad("INVALID_FORMAT");
    }
    case "address":
      return address(raw);
    case "record_refs":
      return Array.isArray(raw) && raw.length > 0 && raw.every((x) => typeof x === "string") ? good([...new Set(raw as string[])]) : bad("EMPTY");
    case "informational": case "sensitive_id": case "signature":
      return bad("NOT_COLLECTABLE");
  }
}
