// Saved applications in real Chrome, with a real web server and real PostgreSQL (TEST database only).
// Create -> fill in -> add people -> confirm income -> refresh -> restart the server -> resume -> correct -> review,
// plus a second tab, another browser, and a database that stops answering. SYNTHETIC data only.
// Needs: npm run build:web, npm run db:test:up. Usage: npm run test:walkthrough   Options: [--shots=dir] [chromePath]
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { LOCAL_ONLY, localOnly, startTestServer, WALKTHROUGH_PORT } from "./_test-server.mjs";

const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8);
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/google-chrome");
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const docker = (...args) => {
  const r = spawnSync("docker", ["compose", "--profile", "test", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`docker compose ${args.join(" ")} failed`);
  return r.stdout.trim();
};
const check = (ok, what) => { if (!ok) throw new Error(what); };
const step = (what) => console.log(`PASS ${what}`);

const server = await startTestServer(WALKTHROUGH_PORT);
const browser = localOnly(await chromium.launch({ executablePath: CHROME, headless: true, args: LOCAL_ONLY }));
const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let paused = false;
let failure = null;

const on = (p) => {
  const main = p.getByRole("main");
  const saved = () => p.locator(".save.saved").waitFor();
  return {
    main, saved,
    nav: async (name) => {
      const title = main.locator(".section h2").getByRole("button", { name });
      if ((await title.count()) === 0) await p.getByRole("group", { name: "View" }).getByRole("button", { name: "All sections" }).click();
      if ((await title.getAttribute("aria-expanded")) === "false") await title.click();
    },
    ask: (text) => main.getByRole("heading", { level: 2 }).first().filter({ hasText: text }).waitFor({ timeout: 8000 }),
    choose: async (label) => { await main.getByLabel(label, { exact: true }).check(); await main.getByRole("button", { name: /^Confirm: / }).click(); await saved(); },
    type: async (value) => { await main.getByRole("textbox").fill(value); await main.getByRole("button", { name: "Check my answer" }).click(); await main.getByRole("button", { name: "Yes, confirm" }).click(); await saved(); },
    shot: async (name) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/saved-${name}.png`, fullPage: true }); },
  };
};
const ui = on(page);
const row = (scope, text) => scope.getByRole("listitem").filter({ hasText: text }).first();

try {
  await page.goto(`${server.url}/application`);
  await page.getByText("You have no saved applications in this browser yet.").waitFor();
  // The server creates the application, but every answer to the browser is lost.
  const isCreate = (url) => url.pathname === "/api/applications";
  let created = 0;
  await page.route(isCreate, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    if ((await route.fetch()).ok()) created++;
    await route.abort();
  });
  await page.getByRole("button", { name: "Start a new application" }).click();
  await page.getByText("Saved applications can't be reached right now").waitFor();
  await page.unroute(isCreate);
  check(created === 2, "the application should have been requested twice");
  await page.getByRole("button", { name: "Start a new application" }).click();
  await ui.ask("Are you the contact person");
  await page.getByRole("button", { name: "All applications" }).click();
  await page.getByRole("button", { name: /^Continue/ }).waitFor();
  check((await page.getByRole("button", { name: /^Continue/ }).count()) === 1, "lost answers must not leave a second application");
  await page.getByRole("button", { name: /^Continue/ }).click();
  step("lost answers while creating: one application, and it is reachable");

  // The same for a command: it is saved, but both answers get lost.
  await ui.ask("Are you the contact person");
  const isCommand = (url) => url.pathname.endsWith("/commands");
  let sent = 0;
  await page.route(isCommand, async (route) => {
    sent++;
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Skip for now" }).click();
  await ui.ask("Should the contact person be listed first");
  await ui.saved();
  await page.unroute(isCommand);
  check(sent === 2, "one action should be sent once and repeated once");
  step("lost answers while saving: the page finds out that the change was saved");
  await ui.nav(/^Who is taking part/);
  await ui.main.getByRole("button", { name: /^Answer: Are you the contact person/ }).click();
  await ui.choose("The contact person");
  await page.getByRole("button", { name: "One question at a time" }).click();
  await ui.ask("Should you be listed first");
  await ui.choose("Yes");
  await ui.choose("No");
  await ui.ask("What is your first name?");
  await ui.type("Maria");
  const address = page.url();
  check(/\?id=[0-9a-f-]{36}$/.test(address), "the address should name the application");
  step("create an application and fill in the applicant");

  await ui.nav(/^Step 2/);
  for (const [button, name] of [["Add Person 1", "Maria"], ["Add a person", "Daniel"]]) {
    await ui.main.getByRole("button", { name: button }).click();
    await ui.main.getByRole("button", { name: /^Answer: .*first name\?/ }).click();
    await ui.type(name);
  }
  await ui.nav(/^Step 3/);
  await row(ui.main, "Is anyone in the household employed").getByRole("button").click();
  await ui.choose("Employed");
  await ui.main.getByRole("button", { name: "Add a current job" }).click();
  await ui.main.getByLabel("Maria (Person 1)").check();
  await ui.main.getByRole("button", { name: "Add a current job" }).click();
  await ui.main.getByRole("button", { name: /^Answer: How much do you earn/ }).click();
  await ui.main.getByPlaceholder("0.00").fill("850");
  await ui.main.getByLabel("Before taxes (gross pay)").check();
  await ui.main.getByRole("button", { name: "Check my answer" }).click();
  await ui.main.getByRole("button", { name: "Yes, confirm" }).click();
  await ui.main.getByText("$850.00 gross").waitFor();
  // Entered and read back, but deliberately not confirmed.
  await ui.main.getByRole("button", { name: /^Answer: What is the name of your employer/ }).click();
  await ui.main.getByRole("textbox").fill("Sample Bakery");
  await ui.main.getByRole("button", { name: "Check my answer" }).click();
  await ui.main.getByRole("button", { name: "Yes, confirm" }).waitFor();
  await ui.saved();
  step("add household members and confirm income");

  const progress = () => page.locator(".meter strong").textContent();
  const before = await progress();
  await page.reload();
  await ui.saved();
  check((await progress()) === before, "progress changed after a refresh");
  await ui.nav(/^Step 3/);
  await ui.main.getByText("$850.00 gross").waitFor();
  check((await row(ui.main, "What is the name of your employer").textContent()).includes("Not confirmed yet"), "a pending answer must still be pending");
  step("refresh: confirmed and pending answers are restored");

  const pid = server.pid();
  await server.stop();
  await row(ui.main, "What is the name of your employer").getByRole("button").click();
  await ui.main.getByRole("button", { name: "Yes, confirm" }).click();
  await page.locator(".save.failed").waitFor();
  await ui.main.getByText("couldn't be saved").waitFor();
  await ui.shot("1-server-down");
  await server.start();
  check(server.pid() !== pid, "the server must be a new process");
  await ui.main.getByRole("button", { name: "Yes, confirm" }).click();
  await ui.saved();
  await page.goto(`${server.url}/application`);
  await page.getByRole("button", { name: "Continue: Maria" }).click();
  await ui.saved();
  check(page.url() === address && (await progress()) !== before, "the same application should open with one more answer");
  step("restart the web server: an action meanwhile says it was not saved; afterwards the application resumes");

  await ui.nav(/^Step 3/);
  await ui.main.getByRole("button", { name: /^Change: How much do you earn/ }).click();
  await ui.main.getByPlaceholder("0.00").fill("900");
  await ui.main.getByRole("button", { name: "Check my answer" }).click();
  await ui.main.getByRole("button", { name: "Yes, confirm" }).click();
  await ui.main.getByText("$900.00 gross").waitFor();
  await ui.saved();
  step("correct a confirmed answer");

  const second = await context.newPage();
  const other = on(second);
  await second.goto(address);
  await other.saved();
  await second.getByRole("button", { name: "Skip for now" }).click();
  await other.saved();
  await page.getByRole("button", { name: "One question at a time" }).click();
  await ui.main.getByRole("button", { name: "Skip for now" }).click();
  await page.getByText("This application was changed somewhere else").waitFor();
  await ui.shot("2-conflict");
  await second.close();
  step("a change in another tab: the latest state is shown and nothing is overwritten");

  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(address);
  await stranger.getByText("This browser has no access to this application").waitFor();
  step("another browser cannot open it, even with the address");

  // Never the database of another checkout: the container must be the one under test.
  if (docker("port", "db-test", "5432").split(":").at(-1) !== new URL(process.env.TEST_DATABASE_URL).port) throw new Error("db-test of this Compose file is not the database in TEST_DATABASE_URL (see COMPOSE_FILE in docs/OBSERVABILITY.md)");
  docker("pause", "db-test");
  paused = true;
  await ui.main.getByRole("button", { name: "Skip for now" }).click();
  await ui.main.getByText("couldn't be saved").waitFor({ timeout: 40_000 });
  await stranger.goto(`${server.url}/application`);
  // Without a cookie the list needs no database, so ask for something that does.
  await stranger.getByRole("button", { name: "Start a new application" }).click();
  await stranger.getByText("Saved applications can't be reached right now").waitFor({ timeout: 40_000 });
  docker("unpause", "db-test");
  paused = false;
  await page.reload();
  await ui.saved();
  step("a database that stops answering gives a clear message; afterwards everything is still there");

  await page.getByRole("button", { name: "Review" }).click();
  await ui.main.getByText("It is not ready to submit").waitFor();
  await ui.main.getByText(/^Step 3: .* \(\d+\)$/).last().click();
  for (const t of ["$900.00 gross", "Sample Bakery"]) await ui.main.getByText(t, { exact: true }).first().waitFor();
  await ui.main.getByText(/^Earlier answers that are no longer used/).click();
  await ui.main.getByText(/\$850\.00 gross \(changed\)/).waitFor();
  await ui.shot("3-review");
  step("review shows the corrected answer and keeps the earlier one");

  const seen = await page.evaluate(() => ({ cookie: document.cookie, storage: localStorage.length + sessionStorage.length }));
  check(seen.cookie === "" && seen.storage === 0, "scripts must not see the session or stored answers");
  const cookies = await context.cookies(`${server.url}/api/applications`);
  check(cookies.length === 1 && cookies[0].httpOnly && cookies[0].sameSite === "Strict", "the session cookie must be HttpOnly and SameSite=Strict");
  check(!/Maria|Sample Bakery|postgres(ql)?:\/\//.test(server.log.join("")), "the server log must not contain answers or connection details");
  check(errors.length === 0, errors.join("; "));
  step("session not readable by scripts; no answers or connection details in the server log");
} catch (e) {
  failure = e;
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/saved-failure.png`, fullPage: true });
} finally {
  if (paused) docker("unpause", "db-test");
  await browser.close();
  await server.stop();
}
console.log(failure ? `PERSISTENCE WALKTHROUGH FAILED: ${failure.message}` : "PERSISTENCE WALKTHROUGH PASSED");
process.exit(failure ? 1 : 0);
