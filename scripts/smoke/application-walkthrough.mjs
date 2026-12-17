// Scripted walkthrough of /application in real Chrome, at desktop and iPad sizes.
// SYNTHETIC data only. Starts its own production server on the TEST database. Fails if the page
// talks to anything except its own application API.
// Needs: npm run build:web, npm run db:test:up. Usage: npm run test:walkthrough
// Options: [--shots=dir] [chromePath]
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { LOCAL_ONLY, localOnly, startTestServer, WALKTHROUGH_PORT } from "./_test-server.mjs";

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=");
const server = await startTestServer(WALKTHROUGH_PORT);
const URL_ = server.url;
const SHOTS = arg("shots");
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/google-chrome");
const SIZES = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "ipad-portrait", width: 820, height: 1180, touch: true },
  { name: "ipad-landscape", width: 1180, height: 820, touch: true },
];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const browser = localOnly(await chromium.launch({ executablePath: CHROME, headless: true, args: LOCAL_ONLY }));
let failed = 0;
for (const size of SIZES) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: !!size.touch, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => m.type() === "error" && !/favicon/.test(m.location().url) && problems.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("request", (r) => ((/\/api\//.test(r.url()) && !/\/api\/applications(\/|$|\?)/.test(r.url())) || new URL(r.url()).origin !== new URL(URL_).origin) && problems.push(`unexpected request: ${r.url()}`));

  const main = page.getByRole("main");
  const ask = () => main.getByRole("heading", { level: 2 }).first();
  const check = (ok, what) => { if (!ok) throw new Error(what); };
  const expectAsk = async (text) => { await ask().filter({ hasText: text }).waitFor({ timeout: 5000 }).catch(async () => { throw new Error(`expected "${text}", saw "${await ask().textContent()}"`); }); };
  const choose = async (q, ...labels) => {
    await expectAsk(q);
    for (const l of labels) await main.getByLabel(l, { exact: true }).check();
    await main.getByRole("button", { name: /^Confirm: / }).click();
  };
  const type = async (q, value) => {
    await expectAsk(q);
    await main.getByRole("textbox").fill(value);
    await main.getByRole("button", { name: "Check my answer" }).click();
    await main.getByRole("button", { name: "Yes, confirm" }).click();
  };
  const blank = async (q) => { await expectAsk(q); await main.getByRole("button", { name: "Leave this blank" }).click(); };
  const shot = async (name) => {
    // Nothing may be wider than the screen, and touch targets must be big enough.
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(wide <= 0, `${name}: page is ${wide}px wider than the screen`);
    const small = await page.evaluate(() => [...document.querySelectorAll(".app button, .app summary, .app .choice, .app input[type=text]")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).map((e) => e.textContent || e.tagName));
    check(small.length === 0, `${name}: controls under 44px: ${small.join(" | ")}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size.name}-${name}.png`, fullPage: true });
  };
  /** Opens a section by its title. */
  const nav = async (name) => {
    const title = main.locator(".section h2").getByRole("button", { name });
    if ((await title.count()) === 0) await page.getByRole("group", { name: "View" }).getByRole("button", { name: "All sections" }).click();
    if ((await title.getAttribute("aria-expanded")) === "false") await title.click();
  };
  const tab = (name) => page.getByRole("group", { name: "View" }).getByRole("button", { name }).click();

  try {
    await page.goto(`${URL_}/application`);
    await page.getByRole("button", { name: "Start a new application" }).click();
    await choose("Are you the contact person", "The contact person");
    await choose("Should you be listed first", "Yes");
    await choose("Would you like to name an authorized representative", "No");
    await type("What is your first name?", "Maria");
    await shot("1-guided");
    await blank("middle name");
    await type("What is your last name?", "Example");
    await blank("suffix");
    await choose("Are you currently homeless?", "No");
    await expectAsk("What is your home address");
    for (const [label, value] of [["Street address", "100 Sample Street"], ["City", "Columbus"], ["State", "Ohio"], ["Zip code", "43004"]]) await main.getByLabel(label, { exact: true }).fill(value);
    await main.getByRole("button", { name: "Check my answer" }).click();
    await main.getByText("100 Sample Street, Columbus, OH 43004").waitFor();
    await shot("2-read-back");
    await main.getByRole("button", { name: "Yes, confirm" }).click();
    await choose("Is your mailing address different", "No");
    await type("best phone number", "614 555 0100");
    await blank("another phone");
    await choose("by email", "No");
    await blank("language");
    await choose("Which health coverage programs", "Medicaid for Adults, Children, or Families");
    await blank("Help Me Grow");
    await expectAsk("Who should be listed first");
    await main.getByRole("button", { name: "Add Person 1" }).click();
    await type("What is your first name?", "Maria");
    check((await main.locator(".subject").textContent()).includes("Maria (Person 1)"), "the question must name its person");

    // Example family: sections, branches, removal, review.
    await page.getByRole("button", { name: "All applications" }).click();
    await page.getByRole("button", { name: "Continue: Maria" }).waitFor();
    await shot("0-home");
    await page.getByRole("button", { name: "Start with the example family" }).click();
    await nav(/^Step 2/);
    await main.getByRole("heading", { name: "Maria (Person 1)" }).waitFor();
    await shot("3-household");
    await main.getByRole("group", { name: "Household members" }).getByRole("button", { name: /^Lucia/ }).click();
    await main.getByRole("button", { name: /^Change: Does Lucia have a medical condition/ }).click();
    await main.getByLabel("Yes", { exact: true }).check();
    await main.getByRole("button", { name: "Confirm: Yes" }).click();
    await main.getByRole("button", { name: /^Appendix E.*Needed/ }).waitFor();
    await nav(/^Appendix E/);
    check((await main.getByRole("checkbox", { checked: true }).count()) === 0, "nobody may be preselected for Appendix E");
    await shot("4-appendix-e");
    await nav(/^Step 3/);
    await main.getByRole("button", { name: /^Change: How much do you earn/ }).first().click();
    await shot("5-income");
    await nav(/^Step 2/);
    await main.getByRole("group", { name: "Household members" }).getByRole("button", { name: /^Maria/ }).click();
    await main.getByRole("button", { name: /^Remove Maria/ }).click();
    await page.getByRole("dialog").getByText("must have a Person 1").waitFor();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size.name}-6-remove.png` });
    await page.getByRole("dialog").getByRole("button", { name: /^Remove Maria/ }).click();
    await main.getByRole("button", { name: "Add Person 1" }).waitFor();
    await tab("Review");
    await main.getByText("It is not ready to submit").waitFor();
    await main.getByText("Person 1 is missing").waitFor();
    await shot("7-review");
    const stored = await page.evaluate(() => localStorage.length + sessionStorage.length);
    check(stored === 0, "nothing may be kept in browser storage");
    check(problems.length === 0, problems.join("; "));
    console.log(`PASS ${size.name} (${size.width}x${size.height})`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${size.name}: ${e.message}${problems.length ? ` | ${problems.join("; ")}` : ""}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size.name}-failure.png`, fullPage: true });
  }
  await context.close();
}
await browser.close();
server.stop();
console.log(failed ? `WALKTHROUGH FAILED (${failed})` : "WALKTHROUGH PASSED");
process.exit(failed ? 1 : 0);
