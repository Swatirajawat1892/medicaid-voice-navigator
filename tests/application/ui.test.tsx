// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ApplicationShell } from "@/components/application/ApplicationApp";
import { type ApplicationStore, createInMemoryStore } from "@/core/application/store";
import type { FormState } from "@/core/form-engine";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { scenario, syntheticHousehold, SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { everyBranchOpen } from "./every-field";

/** Drives the real components, store and engine. Only the browser is simulated. */
beforeAll(() => {
  // jsdom does not implement modal dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
});
afterEach(cleanup);

const open = async (initial?: FormState, wrap: (s: ApplicationStore) => ApplicationStore = (s) => s) => {
  const store = wrap(createInMemoryStore(reg, { asOf: SYNTHETIC_AS_OF, ...(initial ? { initial } : {}) }));
  render(<ApplicationShell store={store} />);
  await screen.findByRole("heading", { level: 1 });
  return store;
};
const main = () => within(screen.getByRole("main"));
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const click = async (name: string | RegExp, scope = main()) => { fireEvent.click(scope.getByRole("button", { name })); await settle(); };
const asked = () => main().getAllByRole("heading", { level: 2 })[0]!.textContent;
const pick = (...labels: string[]) => { for (const l of labels) fireEvent.click(main().getByLabelText(l)); };
/** Guided answers. */
const choose = async (q: RegExp, ...labels: string[]) => { expect(asked()).toMatch(q); pick(...labels); await click(/^Confirm/); };
const type = async (q: RegExp, value: string) => { expect(asked()).toMatch(q); fireEvent.change(main().getByRole("textbox"), { target: { value } }); await click("Check my answer"); await click("Yes, confirm"); };
const tab = (name: string) => click(name, within(screen.getByRole("group", { name: "View" })));
/** The title of a section; pressing it opens the section. */
const title = (name: RegExp | string) => main().queryAllByRole("button", { name }).find((b) => b.hasAttribute("aria-expanded"));
const section = async (name: RegExp) => {
  if (!title(name)) await tab("All sections");
  if (title(name)!.getAttribute("aria-expanded") === "false") { fireEvent.click(title(name)!); await settle(); }
};
const row = (q: string | RegExp) => main().getAllByText(q)[0]!.closest("li")!;
/** Section-mode choice. */
const set = async (q: string | RegExp, action: RegExp, label: string) => {
  await click(action, within(row(q)));
  const form = main().getByRole("heading", { level: 4 }).closest("li")!;
  fireEvent.click(within(form).getByLabelText(label));
  await click(/^Confirm/, within(form));
};
const setup = (role = "contact_person", same = true) => scenario(reg).setAll(null, { "parties.respondent_role": role, "parties.contact_is_person_1": same, "parties.wants_authorized_representative": false });

describe("guided questions", () => {
  it("starts an empty application and stores nothing until the named answer is confirmed", async () => {
    const store = await open();
    expect(asked()).toMatch(/^Are you the contact person/);
    expect(main().queryByRole("button", { name: /Back/ })).toBeNull();
    await click("Confirm");
    expect(screen.getByRole("alert").textContent).toMatch(/choose an answer/);
    pick("The contact person");
    await settle();
    expect((await store.load()).revision).toBe(0); // selecting is not answering
    await click("Confirm: The contact person");
    expect((await store.load()).sections[0]!.fields[0]).toMatchObject({ state: "confirmed", confirmed: "The contact person" });
    expect(asked()).toMatch(/^Should (?:you|the contact person) be listed first in the household/);
  });

  it("reads typed answers back, with spelling for names, before confirming; then lets the person go back and correct", async () => {
    const store = await open(setup().state);
    expect(asked()).toBe("What is your first name?");
    fireEvent.change(main().getByRole("textbox"), { target: { value: "  Maria " } });
    await click("Check my answer");
    expect(main().getByText("M - A - R - I - A")).toBeTruthy();
    expect((await store.load()).sections[1]!.fields[0]).toMatchObject({ state: "pending", confirmed: null });
    await click("Yes, confirm");
    expect(asked()).toMatch(/^What is your middle name/);
    await click("Leave this blank");
    await type(/last name/, "Example");
    await click("Skip for now"); // suffix
    await click("Back to the previous answer");
    await click("Back to the previous answer");
    await click("Back to the previous answer");
    await click("Back to the previous answer");
    expect(asked()).toBe("What is your first name?");
    fireEvent.change(main().getByRole("textbox"), { target: { value: "Marla" } });
    await click("Check my answer");
    expect(main().getByText(/stays “Maria” until you confirm/)).toBeTruthy();
    await click("Keep “Maria”");
    const f = (await store.load()).sections[1]!.fields;
    expect(f.slice(0, 4).map((x) => [x.state, x.confirmed])).toEqual([["confirmed", "Maria"], ["declined", null], ["confirmed", "Example"], ["deferred", null]]);
  });

  it("enters the applicant and several household members; each question names its person", async () => {
    const s = setup();
    s.setAll(null, {
      "applicant.first_name": "Maria", "applicant.last_name": "Example", "applicant.is_homeless": true, "applicant.mailing_address_differs": false, "applicant.phone": "6145550100", "applicant.wants_email": false, "application.health_programs": ["families"],
    });
    const store = await open(s.state);
    while (asked()!.includes("(optional)")) await click("Leave this blank");
    expect(asked()).toBe("Who should be listed first in the household?");
    await click("Add Person 1");
    expect(asked()).toMatch(/^Let's start with you\. What is your first name\?/);
    await type(/first name/, "Maria");
    expect(main().getByText(/^About/).textContent).toBe("About Maria (Person 1)");
    expect(asked()).toMatch(/^What is your middle name/);

    await section(/^Step 2/);
    for (const name of ["Daniel", "Lucia"]) {
      await click("Add a person");
      await click(/^Answer: What is this person's first name/);
      fireEvent.change(main().getByRole("textbox"), { target: { value: name } });
      await click("Check my answer");
      await click("Yes, confirm");
    }
    const view = await store.load();
    expect(view.people.map((p) => [p.label, p.isPrimary])).toEqual([["Maria", true], ["Daniel", false], ["Lucia", false]]);
    expect(new Set(view.people.map((p) => p.recordId)).size).toBe(3);
    expect(main().getByText("How is Lucia related to you?")).toBeTruthy();
    await click(/^Daniel/, within(main().getByRole("group", { name: "Household members" })));
    expect(main().queryByText("How is Lucia related to you?")).toBeNull();
    expect(main().getByText("How is Daniel related to you?")).toBeTruthy();
  });

  it("a helper is never addressed as the applicant", async () => {
    await open(setup("helper").state);
    expect(asked()).toBe("What is the contact person's first name?");
    await type(/first name/, "Maria");
    await click("Leave this blank");
    await type(/^What is Maria's last name/, "Example");
    await click("Leave this blank");
    await choose(/^Is Maria currently homeless/, "No");
    expect(asked()).toMatch(/^What is Maria's home address/);
  });

  it("finishes when nothing is left to ask, without claiming the application is done", async () => {
    const s = scenario(reg);
    const store = await open(s.state);
    for (let i = 0; i < 80 && (await store.load()).steps.length > 0; i++) {
      await click("Skip for now");
    }
    expect(asked()).toMatch(/every question we can ask right now/);
    expect(main().getByText(/not ready to submit/)).toBeTruthy();
  });
});

describe("conditional questions", () => {
  const person = (extra: Record<string, unknown> = {}) => {
    const s = setup();
    const id = s.add("household_member", { tag: "person_1" });
    s.setAll(id, { "person.first_name": "Maria", ...extra });
    return { s, id };
  };
  it("tax filing opens and closes its follow-ups; 'claimed as a dependent' is always asked", async () => {
    await open(person().s.state);
    await section(/^Step 2/);
    expect(main().queryByText(/file jointly/)?.closest("details")).toBeTruthy(); // waiting, not asked
    await set(/^Do you plan to file/, /^Answer/, "Yes");
    expect(row(/^Will you file jointly/).className).toContain("unanswered");
    await set(/^Will you file jointly/, /^Answer/, "Yes");
    expect(row(/^What is your spouse's name/)).toBeTruthy();
    await set(/^Do you plan to file/, /^Change/, "No");
    expect(main().queryByText(/^Will you file jointly/)).toBeNull();
    expect(row(/claimed as a dependent/).className).toContain("unanswered");
  });

  it("not wanting coverage skips those questions; changing back keeps the old answers but asks to check them", async () => {
    const { s, id } = person({ "person.wants_health_coverage": true, "person.is_pregnant": false, "person.served_in_military": true });
    const store = await open(s.state);
    const get = async (fieldId: string) => (await store.load()).sections.find((x) => x.sectionId === "step_2")!.groups[0]!.records.find((r) => r.recordId === id)!.fields.find((f) => f.address.fieldId === fieldId)!;
    await section(/^Step 2/);
    await set("Do you want health coverage?", /^Change/, "No");
    expect(main().queryByText("Are you pregnant?")).toBeNull();
    expect(main().getByText(/questions don't apply/)).toBeTruthy();
    await set("Do you want health coverage?", /^Change/, "Yes");
    expect(await get("person.is_pregnant")).toMatchObject({ state: "needs_review", confirmed: null, previous: "No" });

    await click(/^Check: Are you pregnant/);
    expect(main().getByText(/It applies again, so please check it/)).toBeTruthy();
    await click("Yes, this is still right");
    expect(await get("person.is_pregnant")).toMatchObject({ state: "confirmed", confirmed: "No" });
    await click(/^Check: Are you serving/);
    await click("Change it");
    pick("No");
    await click("Confirm: No");
    expect(await get("person.served_in_military")).toMatchObject({ state: "confirmed", confirmed: "No" });
  });

  it("several earlier answers can be kept with one press, with every value shown", async () => {
    const { s, id } = person({ "person.wants_health_coverage": true, "person.is_pregnant": false, "person.served_in_military": true });
    const store = await open(s.set("person.wants_health_coverage", false, id).set("person.wants_health_coverage", true, id).state);
    await section(/^Step 2/);
    const box = main().getByText("2 earlier answers to check again").closest("div")!;
    expect(within(box).getAllByRole("definition").map((d) => d.textContent)).toEqual(["No", "Yes"]);
    await click(/Keep all 2/);
    expect((await store.load()).sections.find((x) => x.sectionId === "step_2")!.counts.needs_review).toBeUndefined();
  });

  it("an appendix becomes needed, names what it covers, collects nothing and preselects nobody", async () => {
    const { scenario: s, ids } = syntheticHousehold();
    const store = await open(s.state);
    const nav = () => title(/^Appendix E/)!;
    await tab("All sections");
    expect(nav().textContent).toMatch(/Not needed/);
    await section(/^Step 2/);
    await click(/^Lucia/, within(main().getByRole("group", { name: "Household members" })));
    await set(/^Does Lucia have a medical condition/, /^Change/, "Yes");
    expect(nav().textContent).toMatch(/Needed, not available here yet/);
    await section(/^Appendix E/);
    expect(main().getByText(/can't be filled in here yet/)).toBeTruthy();
    expect(main().queryByRole("textbox")).toBeNull();
    const boxes = main().getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([false, false, false]);
    fireEvent.click(boxes[2]!);
    await settle();
    const group = (await store.load()).sections.find((x) => x.sectionId === "appendix_e")!.groups.find((g) => g.deliberateSelection)!;
    expect(group.records.map((r) => r.parentId)).toEqual([ids.lucia]);
  });
});

describe("income", () => {
  it("adds several jobs, each for a chosen person, and checks amounts", async () => {
    const { scenario: s, ids } = syntheticHousehold();
    const store = await open(s.state);
    await section(/^Step 3/);
    const jobs = within(main().getByRole("heading", { level: 3, name: "Current employment" }).parentElement!);
    await click("Add a current job", jobs);
    await click("Add a current job", jobs);
    expect(jobs.getByRole("alert").textContent).toMatch(/choose a person first/); // nobody is preselected
    fireEvent.click(jobs.getByLabelText(/^Daniel/));
    await click("Add a current job", jobs);
    const all = (await store.load()).sections.find((x) => x.sectionId === "step_3")!.groups.find((g) => g.groupId === "employment")!.records;
    expect(all.map((r) => r.parentId)).toEqual([ids.maria, ids.maria, ids.daniel]);

    const daniel = within(jobs.getByRole("article", { name: /^Daniel/ }));
    await click(/^Answer: How much does Daniel earn/, daniel);
    const amount = () => daniel.getByPlaceholderText("0.00");
    const enter = async (value: string, basis?: RegExp) => { fireEvent.change(amount(), { target: { value } }); if (basis) fireEvent.click(daniel.getByLabelText(basis)); await click("Check my answer", daniel); };
    await enter("12k");
    expect(daniel.getByRole("alert").textContent).toMatch(/couldn't read/);
    await enter("500");
    expect(daniel.getByRole("alert").textContent).toMatch(/before or after taxes/);
    await enter("500", /take-home/);
    expect(daniel.getByRole("alert").textContent).toMatch(/pay before taxes/);
    await enter("-5", /gross pay/);
    expect(daniel.getByRole("alert").textContent).toMatch(/outside what this question accepts/);
    await enter("500", /gross pay/);
    expect(daniel.getByText("$500.00 gross")).toBeTruthy();
    await click("Yes, confirm", daniel);
    expect(jobs.getAllByRole("article")[0]!.textContent).toContain("$850.00 gross"); // Maria's pay is untouched
  });
});

describe("removing people", () => {
  it("says what will be affected, asks first, and flags answers that mention the person", async () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("income.anyone_left_job", true).set("income.people_who_left_job", [ids.daniel, ids.lucia]);
    const store = await open(s.state);
    await section(/^Step 2/);
    await click(/^Lucia/, within(main().getByRole("group", { name: "Household members" })));
    await click(/^Remove Lucia/);
    const dialog = within(main().getByRole("dialog"));
    expect(dialog.getByText(/answers will no longer be part/)).toBeTruthy();
    expect(dialog.getByText("1 other answer will need another look.")).toBeTruthy();
    await click("Keep", dialog);
    expect((await store.load()).people).toHaveLength(3);
    await click(/^Remove Lucia/);
    await click(/^Remove Lucia/, within(main().getByRole("dialog")));
    expect((await store.load()).people.map((p) => p.label)).toEqual(["Maria", "Daniel"]);
    await tab("Review");
    const left = row("Who left a job?");
    expect(left.textContent).toContain("Daniel; Lucia (removed)");
    expect(left.textContent).toContain("Please check again");
    await click(/^Open/, within(left));
    expect(main().queryByRole("button", { name: /still right/ })).toBeNull(); // can't keep a removed person
    await click("Choose again");
    pick("Daniel");
    await click("Confirm: Daniel");
    expect((await store.load()).sections.find((x) => x.sectionId === "step_3")!.fields.find((f) => f.question === "Who left a job?")).toMatchObject({ state: "confirmed", confirmed: "Daniel" });
  });
  it("a pending answer that names a removed person has to be chosen again, without that person", async () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("income.anyone_left_job", true).propose("income.people_who_left_job", [ids.daniel, ids.lucia]);
    const store = await open(s.state);
    await section(/^Step 2/);
    await click(/^Lucia/, within(main().getByRole("group", { name: "Household members" })));
    await click(/^Remove Lucia/);
    await click(/^Remove Lucia/, within(main().getByRole("dialog")));
    await section(/^Step 3/);
    await click("Answer: Who left a job?");
    expect(main().queryByRole("button", { name: "Yes, confirm" })).toBeNull();
    await click("Confirm: Daniel");
    expect((await store.load()).sections.find((x) => x.sectionId === "step_3")!.fields.find((f) => f.question === "Who left a job?")).toMatchObject({ state: "confirmed", confirmed: "Daniel" });
  });
  it("removing Person 1 reopens the household and asks for a new one", async () => {
    const store = await open(syntheticHousehold().scenario.state);
    await section(/^Step 2/);
    await click(/^Remove Maria/);
    expect(within(main().getByRole("dialog")).getByText(/must have a Person 1/)).toBeTruthy();
    await click(/^Remove Maria/, within(main().getByRole("dialog")));
    const g = (await store.load()).sections.find((x) => x.sectionId === "step_2")!.groups[0]!;
    expect(g).toMatchObject({ status: "open", missingTag: "person_1" });
    expect(main().getByRole("button", { name: "Add Person 1" })).toBeTruthy();
    await click("No, that's everyone");
    expect(main().getByRole("alert").textContent).toMatch(/needs a Person 1/);
  });
});

describe("review, progress and unsupported work", () => {
  it("separates every state, counts only known supported questions, and never says ready", async () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.propose("employment.pay_frequency", "weekly", ids.job2).set("coverage.job_coverage_offered", true);
    const store = await open(s.state);
    const { progress } = await store.load();
    expect(screen.getByText(`${progress.confirmed} of ${progress.required}`)).toBeTruthy();
    expect(screen.getByText(/not the whole official application/)).toBeTruthy();
    await tab("Review");
    const text = screen.getByRole("main").textContent!;
    for (const t of ["It is not ready to submit", "Waiting for you to confirm (1)", "Not answered yet", "Lists to finish", "To complete outside this page", "Step 6: Read and sign this application", "Appendix A: Health coverage from jobs", "Unclear on the official form", "Confirmed answers"]) expect(text, t).toContain(t);
    expect(text).not.toMatch(/ready for submission|application complete|submit application/i);
    expect(main().queryByRole("button", { name: /^(submit|sign|send)/i })).toBeNull();
  });
  it("manual-only questions are shown as placeholders with no input, also in guided mode", async () => {
    await open(everyBranchOpen().state);
    await section(/^Step 2/);
    const ssn = row(/Social Security number is written by hand/);
    expect(ssn.textContent).toContain("Fill in by hand");
    expect(within(ssn).queryByRole("button")).toBeNull();
    await section(/^Step 6/);
    expect(main().getByText(/filled in by hand on the official form/)).toBeTruthy();
    expect(main().queryByRole("textbox")).toBeNull();
  });
  it("all 104 implemented questions open with a labelled control", async () => {
    const s = everyBranchOpen();
    const store = await open(s.state);
    const seen = new Set<string>();
    const view = await store.load();
    for (const sec of view.sections.filter((x) => x.implementation === "implemented")) {
      await section(new RegExp(`^${sec.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      const people = sec.groups.some((g) => g.isPeople) ? view.people.map((p) => p.number - 1) : [null];
      for (const p of people) {
        if (p !== null) { fireEvent.click(within(main().getByRole("group", { name: "Household members" })).getAllByRole("button")[p]!); await settle(); }
        const records = sec.groups.flatMap((g) => g.records).filter((r) => p === null || r.recordId === view.people[p]!.recordId);
        // Several records can ask the same question, so each opened one is matched in order.
        const waiting = [...sec.fields, ...records.flatMap((r) => r.fields)].filter((f) => f.state === "unanswered" || f.state === "confirmed");
        const n = main().queryAllByRole("button", { name: /^(Answer|Change): / }).length;
        for (let i = 0; i < n; i++) {
          const b = main().getAllByRole("button", { name: /^(Answer|Change): / })[i]!;
          const q = b.getAttribute("aria-label")!.replace(/^\w+: /, "");
          fireEvent.click(b);
          const form = main().getByRole("heading", { level: 4 }).closest("li")!;
          const controls = [...within(form).queryAllByRole("textbox"), ...within(form).queryAllByRole("radio"), ...within(form).queryAllByRole("checkbox")];
          expect(controls.length, q).toBeGreaterThan(0);
          const at = waiting.findIndex((f) => f.question === q);
          expect(at, q).toBeGreaterThanOrEqual(0);
          seen.add(waiting.splice(at, 1)[0]!.address.fieldId);
          fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
        }
      }
    }
    expect(reg.form.fields.filter((f) => f.implementation === "implemented" && !seen.has(f.id)).map((f) => f.id)).toEqual([]);
  }, 60_000);
});

describe("failures are visible", () => {
  it("a failed save says so, keeps the draft and can be retried", async () => {
    let fail = true;
    await open(setup().state, (s) => ({ ...s, execute: (c, r) => (fail ? Promise.reject(new Error("down")) : s.execute(c, r)) }));
    fireEvent.change(main().getByRole("textbox"), { target: { value: "Maria" } });
    await click("Check my answer");
    expect(main().getByRole("alert").textContent).toMatch(/couldn't be saved/);
    expect((main().getByRole("textbox") as HTMLInputElement).value).toBe("Maria");
    fail = false;
    await click("Check my answer");
    expect(main().getByRole("button", { name: "Yes, confirm" })).toBeTruthy();
  });
  it("an application that cannot be loaded says so", async () => {
    render(<ApplicationShell store={{ durable: true, load: () => Promise.reject(new Error("down")), execute: () => Promise.reject(new Error()), previewRemoval: async () => null }} />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/couldn't be loaded/));
  });
});
