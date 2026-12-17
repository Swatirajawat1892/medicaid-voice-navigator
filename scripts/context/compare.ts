// Compares the two context modes on the same synthetic calls. Needs no server, key or network, and costs nothing.
// Usage: npm run context:compare
import { FIXTURES, type Measured, measure } from "../../tests/context/comparison";

console.log("MOCKED provider, SYNTHETIC caller. Tokens and dollars are estimates of a simulation with nothing cached. Not live measurements.\n");
const usd = (n: number) => `$${n.toFixed(n < 0.1 ? 4 : 2)}`, less = (a: number, b: number) => `${Math.round((1 - b / a) * 100)}% less`;
for (const name of Object.keys(FIXTURES) as (keyof typeof FIXTURES)[]) {
  const [a, b] = [await measure(name, "full"), await measure(name, "bounded")];
  const line = (label: string, x: string, y: string, note = "") => console.log(`  ${label.padEnd(44)} ${x.padStart(9)} ${y.padStart(9)}  ${note}`);
  const row = (label: string, f: (m: Measured) => string | number, note = "") => line(label, String(f(a)), String(f(b)), note);
  console.log(`${name}: ${a.userTurns} user turns, ${a.replies} replies, ${a.confirmed} confirmed, ${a.done ? "form finished" : "not finished"}; same commands in both: ${a.commands === b.commands}`);
  line("", "full", "bounded");
  row("input tokens per reply, average", (m) => m.averageInput, less(a.averageInput, b.averageInput));
  row(`  not just one given sentence (${a.withConversation})`, (m) => m.averageOthers, less(a.averageOthers, b.averageOthers));
  row("    first quarter of them", (m) => m.firstQuarter);
  row("    last quarter of them", (m) => m.lastQuarter);
  row("largest input", (m) => m.maxInput);
  row("largest input without a fallback", (m) => m.maxSelected);
  row("estimated cost, input", (m) => usd(m.inputUsd), less(a.inputUsd, b.inputUsd));
  row("estimated cost, with the assistant's voice", (m) => usd(m.usd), less(a.usd, b.usd));
  row("  per confirmed answer", (m) => usd(m.perConfirmed));
  if (a.done) row("  per completed application", (m) => usd(m.usd));
  console.log(`  whole conversation in bounded mode: ${b.whole.length}${b.whole.length ? ` (${b.whole.join(", ")})` : ""}\n`);
}
