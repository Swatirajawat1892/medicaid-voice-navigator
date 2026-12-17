// The conversation and the form in real Chrome, at desktop, tablet and phone sizes. SYNTHETIC data only. Free.
// 1. The simulated demo: layout, keyboard, accessibility (axe, WCAG 2.2 A and AA), reduced motion. It may not send any request.
// 2. The real page and the real voice hook with a MOCKED provider: microphone, connection, voice server and events are
//    replaced in the browser. Shows that the page reacts correctly; says nothing about how the real provider behaves.
// Needs: npm run build:web, npm run db:test:up. Usage: npm run test:walkthrough   Options: [--shots=dir] [chromePath]
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { LOCAL_ONLY, localOnly, startTestServer, WALKTHROUGH_PORT } from "./_test-server.mjs";

const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8);
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/google-chrome");
const SIZES = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "ipad-landscape", width: 1180, height: 820, touch: true },
  { name: "ipad-portrait", width: 820, height: 1180, touch: true },
  { name: "mobile", width: 390, height: 844, touch: true },
];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const check = (ok, what) => { if (!ok) throw new Error(what); };

const server = await startTestServer(WALKTHROUGH_PORT);
// Software WebGL, so that the sphere is drawn without a graphics card.
const browser = localOnly(await chromium.launch({ executablePath: CHROME, headless: true, args: [...LOCAL_ONLY, "--enable-unsafe-swiftshader"] }));

const tools = (page, size) => {
  const wide = size.width >= 1000;
  const panel = page.getByRole("region", { name: "Voice assistant" });
  const button = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
  return {
    wide, panel, button,
    main: page.getByRole("main"),
    state: (s) => page.locator(`.voice[data-state="${s}"]`).waitFor({ state: "attached", timeout: 30_000 }),
    show: async (name) => { if (!wide) await page.getByRole("group", { name: "Show" }).getByRole("button", { name }).click(); },
    tab: (name) => page.getByRole("group", { name: "View" }).getByRole("button", { name }).click(),
    look: async (name) => {
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(over <= 0, `${name}: page is ${over}px wider than the screen`);
      const small = await page.evaluate(() => [...document.querySelectorAll(".app button, .app summary, .app .choice, .app input[type=text], .demo-bar button")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).map((e) => e.textContent || e.tagName));
      check(small.length === 0, `${name}: controls under 44px: ${small.join(" | ")}`);
      if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
      // From the top: a button that is scrolled halfway under the fixed head is not too small.
      const found = await page.evaluate(async () => {
        const form = document.querySelector(".form-side"), at = form?.scrollTop ?? 0;
        if (form) form.scrollTop = 0;
        const { violations } = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] });
        if (form) form.scrollTop = at;
        return violations.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes[0].target.join(" ")} ${v.nodes[0].any[0]?.message ?? ""}`);
      });
      check(found.length === 0, `${name}: accessibility: ${found.join("; ")}`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size.name}-${name}.png` });
    },
  };
};

async function demo(page, size) {
  const t = tools(page, size);
  const requests = [];
  page.on("request", (r) => { if (/\/(api|voice-api)\//.test(r.url())) requests.push(r.url()); });
  await page.goto(`${server.url}/application/demo`);
  await page.getByText("No AI, no microphone, no sound.").waitFor();
  await t.button("Faster").click();
  await t.show("Voice");
  await t.look("2-ready");
  await t.panel.getByRole("button", { name: "Play the conversation" }).click();
  for (const s of ["connecting", "speaking", "listening", "hearing", "processing", "confirming"]) await t.state(s);
  await t.panel.getByText("Simulated", { exact: true }).waitFor();
  await t.panel.getByText("Are these right?").waitFor({ timeout: 60_000 });
  await t.look("3-group-confirmation");
  // The form shows the same answers as pending, and as confirmed only after the yes.
  await t.show("Application");
  const name = t.main.locator('[data-key="applicant.first_name"]');
  check(/Not confirmed yet|Confirmed/.test(await name.textContent()), "the first name must have a state");
  await name.getByText("Confirmed", { exact: true }).waitFor({ timeout: 30_000 });
  await t.main.locator(".row.asking").first().waitFor();
  // Wait until it has stopped scrolling, then the question must be in full view, also below the fixed head.
  const inView = () => page.evaluate(() => {
    const row = document.querySelector(".row.asking")?.getBoundingClientRect(), form = document.querySelector(".form-side"), head = document.querySelector(".app-head");
    const top = getComputedStyle(head).position === "sticky" ? head.getBoundingClientRect().bottom : form.getBoundingClientRect().top;
    return !!row && row.top >= top - 1 && row.bottom <= innerHeight;
  });
  for (let i = 0; i < 20 && !(await inView()); i++) await page.waitForTimeout(150);
  check(await inView(), "the current question must be in full view");
  await t.look("4-live-form");
  // A correction by hand, through the page's own commands.
  await t.button("Correct an answer by hand").click();
  await page.getByText(/^Changed the (last name|phone number)/).waitFor();
  await t.main.locator('[data-key="applicant.last_name"]').getByText("Sample", { exact: true }).waitFor();
  // Pause: nothing more is said until the person goes on.
  await t.show("Voice");
  await t.panel.getByRole("button", { name: "Pause", exact: true }).click();
  await t.state("paused");
  const lines = () => t.panel.locator(".voice-lines li").count();
  const before = await lines();
  await page.waitForTimeout(2_500);
  check((await lines()) === before, "nobody may speak while paused");
  await t.look("5-paused");
  await t.panel.getByRole("button", { name: "Resume" }).click();
  await t.state("speaking");
  await t.panel.getByRole("button", { name: "Interrupt the assistant" }).click();
  await t.state("interrupted");
  if (t.wide) {
    await t.panel.getByRole("button", { name: "Full screen" }).click();
    check(!(await t.main.isVisible()), "full screen must hide the form");
    await t.look("6-full-screen");
    await page.keyboard.press("Escape");
    await t.main.waitFor();
  }
  // Another person is asked for; the form follows.
  await t.button("2. Household").click();
  await t.show("Voice");
  await t.panel.getByRole("button", { name: "Play the conversation" }).click();
  await t.panel.locator(".voice-about").getByText("Lucia").waitFor({ timeout: 60_000 });
  await t.show("Application");
  await t.main.getByRole("heading", { level: 3, name: /^Lucia/ }).waitFor();
  await t.look("7-household-member");
  await t.tab("Household");
  await t.main.getByText("The assistant is asking about Lucia now").waitFor();
  await t.look("8-household");
  await t.button("4. Review").click();
  if (!t.wide) await t.show("Application");
  await t.main.getByText("It is not ready to submit").waitFor();
  await t.look("9-review");
  await t.button("Dark form").click();
  await t.tab("All sections");
  await t.look("10-dark");
  check(requests.length === 0, `the demo sent requests: ${requests.join(", ")}`);
}

/** Replaces microphone and connection. The voice server's answers come from page.route below. */
const mockProvider = () => {
  const mock = { channel: null, tracks: [], peers: [] };
  window.mock = mock;
  navigator.mediaDevices.getUserMedia = async () => { const s = new AudioContext().createMediaStreamDestination().stream; mock.tracks.push(...s.getAudioTracks()); return s; };
  window.RTCPeerConnection = class {
    connectionState = "new";
    constructor() { mock.peers.push(this); }
    addTrack() {}
    getSenders() { return []; }
    createDataChannel() { mock.channel = { close() {} }; return mock.channel; }
    async createOffer() { return { type: "offer", sdp: "v=0" }; }
    async setLocalDescription() {}
    async setRemoteDescription() { this.to("connected"); }
    to(s) { this.connectionState = s; this.onconnectionstatechange?.(); }
    close() { this.connectionState = "closed"; }
  };
  mock.event = (e) => mock.channel.onmessage({ data: JSON.stringify(e) });
};

async function mockedCall(page, size) {
  const t = tools(page, size);
  await page.addInitScript(mockProvider);
  const calls = [];
  let conversation = { revision: 0, kind: "answer", key: "parties.respondent_role", listId: null, prompt: "Who is filling this out?", personId: null, readBack: null, confirmOnScreen: [], group: [], delivery: "ok", saving: "ok", started: true };
  await page.route("**/voice-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/voice-api/, "");
    const what = path.split("/").at(-1);
    if (what !== "state") calls.push(what);
    if (what === "application-sessions") return route.fulfill({ status: 201, json: { sessionId: "s1", sessionToken: "t1", mic: { speechGate: false } } });
    if (what === "call") return route.fulfill({ status: 201, contentType: "application/sdp", body: "v=0" });
    if (what === "state") return route.fulfill({ json: { session: { status: "connected", endReason: null }, inputTurns: [], conversation } });
    return route.fulfill({ json: { ok: true } });
  });
  const event = (...events) => page.evaluate((list) => list.forEach((e) => window.mock.event(e)), events);
  const mic = () => page.evaluate(() => window.mock.tracks.map((x) => x.enabled && x.readyState === "live"));
  /** Like the voice server: saves through the application's own API, then reports the new revision. */
  const saves = (command) => page.evaluate(async (c) => {
    const path = `/api/applications/${new URLSearchParams(location.search).get("id")}`;
    const { view } = await (await fetch(path)).json();
    const r = await (await fetch(`${path}/commands`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ commandId: crypto.randomUUID(), expectedRevision: view.revision, command: c }) })).json();
    return { revision: r.view.revision, candidateId: r.candidateId };
  }, command);

  await page.goto(`${server.url}/application`);
  await t.look("1-welcome");
  await t.button("Start a new application").click();
  await t.main.getByRole("heading", { level: 2 }).first().waitFor();
  if (!t.wide) await t.button("Use voice").click();
  await t.panel.getByRole("button", { name: "Start voice" }).click();
  await t.state("processing"); // connected, nothing said yet
  await event({ type: "output_audio_buffer.started", response_id: "r1" }, { type: "response.output_audio_transcript.done", response_id: "r1", item_id: "a1", transcript: "Who is filling this out?" });
  await t.state("speaking");
  await event({ type: "output_audio_buffer.stopped", response_id: "r1" });
  await t.state("listening");
  await t.panel.getByText("Who is filling this out?").first().waitFor();
  await event({ type: "input_audio_buffer.speech_started" });
  await t.state("hearing");
  await event({ type: "input_audio_buffer.speech_stopped" }, { type: "input_audio_buffer.committed", item_id: "u1" });
  await t.state("processing");
  const address = { fieldId: "parties.respondent_role", recordId: null };
  const p = await saves({ type: "propose", address, raw: "contact_person" });
  conversation = { ...conversation, kind: "confirm", revision: p.revision, readBack: "delivered" };
  await event({ type: "output_audio_buffer.started", response_id: "r2" }, { type: "response.output_audio_transcript.done", response_id: "r2", item_id: "a2", transcript: "I have The contact person. Is that right?" }, { type: "output_audio_buffer.stopped", response_id: "r2" });
  await t.state("confirming");
  await t.panel.getByText("Heard, not confirmed yet").waitFor();
  await t.show("Application");
  const row = t.main.locator('[data-key="parties.respondent_role"]');
  await row.getByText("Not confirmed yet").waitFor();
  await t.show("Voice");

  // Pause closes the microphone and stops the assistant on the voice server; going on asks the question again.
  await t.panel.getByRole("button", { name: "Pause", exact: true }).click();
  await t.state("paused");
  check(!(await mic()).includes(true), "the microphone must be closed while paused");
  check(calls.filter((x) => x === "interrupt").length === 1, "pausing must stop the assistant");
  await event({ type: "output_audio_buffer.started", response_id: "r3" }, { type: "output_audio_buffer.cleared", response_id: "r3" });
  await page.waitForTimeout(200);
  check(calls.filter((x) => x === "interrupt").length === 2, "a reply that was on its way must be stopped too");
  await t.panel.getByRole("button", { name: "Resume" }).click();
  check((await mic()).every(Boolean), "the microphone must be open again");
  check(calls.filter((x) => x === "repeat-question").length === 1, "going on must ask the question again");
  await t.panel.getByRole("button", { name: "Mute microphone" }).click();
  check(!(await mic()).includes(true), "muted means that the microphone is closed");
  await t.panel.getByRole("button", { name: "Unmute microphone" }).click();

  // The yes is given on screen: the form changes, and the assistant is told once.
  await t.panel.getByRole("button", { name: "Yes, that's right" }).click();
  await t.show("Application");
  await row.getByText("Confirmed", { exact: true }).waitFor();
  await page.waitForTimeout(1_700);
  check(calls.filter((x) => x === "application-changed").length === 1, "the assistant must be told once about the change");

  // An unstable connection is shown, and the state returns when it does.
  await page.evaluate(() => window.mock.peers.at(-1).to("disconnected"));
  await t.show("Voice");
  await t.state("reconnecting");
  await page.evaluate(() => window.mock.peers.at(-1).to("connected"));
  await page.locator('.voice:not([data-state="reconnecting"])').waitFor();
  check(calls.filter((x) => x === "application-sessions").length === 1 && !calls.includes("end"), "changing views must keep the same session");
  await page.evaluate(() => window.mock.peers.at(-1).to("failed"));
  await t.state("disconnected");
  await t.panel.getByText("Voice isn't connected").waitFor();
  await t.look("11-connection-lost");
  await t.panel.getByRole("button", { name: "Continue on screen" }).click();
  await t.main.getByRole("heading", { level: 2 }).first().waitFor();
  check((await page.evaluate(() => localStorage.length + sessionStorage.length)) === 0, "nothing may be kept in browser storage");
}

/** The sphere moves, and stands still when the person asked for less motion. */
async function motion() {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const page = await (await browser.newContext({ viewport: { width: 1180, height: 820 }, reducedMotion })).newPage();
    await page.goto(`${server.url}/application/demo`);
    const orb = page.locator(".orb canvas");
    await orb.waitFor();
    await page.waitForTimeout(500);
    const first = await orb.screenshot();
    await page.waitForTimeout(700);
    const moved = !first.equals(await orb.screenshot());
    check(moved === (reducedMotion === "no-preference"), `${reducedMotion}: the sphere ${moved ? "moved" : "stood still"}`);
    await page.context().close();
  }
}

let failed = 0;
const run = async (name, work) => {
  try {
    await work();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
for (const size of SIZES) {
  for (const [name, work] of [["demo", demo], ["mocked provider", mockedCall]]) {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: !!size.touch });
    const page = await context.newPage();
    const problems = [];
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    await run(`${name}, ${size.name} (${size.width}x${size.height})`, async () => {
      try {
        await work(page, size);
        check(problems.length === 0, problems.join("; "));
      } catch (e) {
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/failure-${size.name}.png` });
        throw e;
      }
    });
    await context.close();
  }
}
await run("motion and reduced motion", motion);
await browser.close();
await server.stop();
console.log(failed ? `UI WALKTHROUGH FAILED (${failed})` : "UI WALKTHROUGH PASSED");
process.exit(failed ? 1 : 0);
