// Which scripts can cause costs, judged by what they can do and not by a list. The tests compare this with PAID_SCRIPTS.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Without lines that are only a comment. Comments next to code stay: a pattern that cut them out would also cut code
 * after a "/*" inside a text, and hide a script that costs money. Too many matches are safe, too few are not.
 */
const code = (s) => s.split("\n").filter((l) => !/^\s*(\/\/|\*[\s/]|\/\*\*?((?!\*\/).)*(\*\/\s*)?$)/.test(l)).join("\n");
const REACHES_PROVIDER = /["'`]openai["'`/]|openai\.com/;
const LAUNCHES_BROWSER = /\bplaywright|\.launch\(|connectOverCDP/;
/** The wording, the test ID, or the driver that knows the test ID. */
const STARTS_VOICE = /Start (voice|conversation)|voice[-]start|voicePage\(/i;
const ASKS_APPROVAL = /\bopenPaidRun\(/;

/** Code of a script with everything it imports from scripts/: a helper can't hide what its caller is able to do. */
export function reachableCode(file, read = (f) => readFileSync(f, "utf8"), seen = new Set()) {
  const f = path.normalize(file);
  if (seen.has(f)) return "";
  seen.add(f);
  const own = code(read(f));
  const imports = [...own.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+\.(?:mjs|ts))["']/g)].map((m) => path.join(path.dirname(f), m[1]));
  return [own, ...imports.filter((x) => x.startsWith(`scripts${path.sep}`)).map((x) => reachableCode(x, read, seen))].join("\n");
}
export const canCost = (text) => REACHES_PROVIDER.test(text) || ASKS_APPROVAL.test(text) || (LAUNCHES_BROWSER.test(text) && STARTS_VOICE.test(text));

/** Every script below scripts/ that can reach the provider, start a voice call, or asks for approval. */
export const scriptsThatCanCost = (dir = "scripts") =>
  (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: "utf8" }) : []).filter((f) => /\.([cm]?js|tsx?)$/.test(f) && !/\.d\.[cm]?ts$/.test(f)).map((f) => path.join(dir, f)).filter((f) => canCost(reachableCode(f))).sort();
