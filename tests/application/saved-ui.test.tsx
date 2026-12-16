// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationApp, ApplicationShell } from "@/components/application/ApplicationApp";
import { createServerStore } from "@/components/application/server-store";
import { type ApplicationStore, createInMemoryStore, StoreError } from "@/core/application/store";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";

/** Saving, conflicts and recovery as the user sees them. The server is simulated here; tests/integration uses the real one. */
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
});
const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); window.history.replaceState(null, "", "/application"); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const reply = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));
const sent = (i: number) => JSON.parse(fetchMock.mock.calls[i]![1]!.body as string);
const skip = { type: "set_aside", address: { fieldId: "applicant.phone", recordId: null }, as: "deferred" } as const;

describe("server store", () => {
  it("repeats a request without an answer once, with the same command ID", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("network")).mockImplementationOnce(() => reply({ ok: true, replayed: true, view: {} }));
    expect(await createServerStore("a").execute(skip, 4)).toMatchObject({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sent(0)).toEqual(sent(1));
    expect(sent(0)).toMatchObject({ expectedRevision: 4, command: skip });
  });
  it("never repeats an outdated or refused command", async () => {
    for (const [code, status] of [["STALE_REVISION", 409], ["INVALID_FORMAT", 422]] as const) {
      fetchMock.mockReset().mockImplementation(() => reply({ ok: false, code, needsClarification: false, view: {} }, status));
      expect(await createServerStore("a").execute(skip, 4)).toMatchObject({ ok: false, code });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
  it("reports a lost session, a foreign application and an unavailable server", async () => {
    for (const [code, status, expected] of [["NO_SESSION", 401, "NO_SESSION"], ["NOT_FOUND", 404, "NOT_FOUND"], ["DATABASE_UNAVAILABLE", 503, "UNAVAILABLE"]] as const) {
      fetchMock.mockReset().mockImplementation(() => reply({ error: { code } }, status));
      await expect(createServerStore("a").load()).rejects.toMatchObject({ code: expected });
    }
    fetchMock.mockReset().mockImplementation(() => Promise.resolve(new Response("<html>Bad gateway</html>", { status: 502 })));
    await expect(createServerStore("a").load()).rejects.toBeInstanceOf(StoreError);
  });
});

describe("save state", () => {
  const memory = () => createInMemoryStore(reg, { asOf: SYNTHETIC_AS_OF });
  const show = async (store: ApplicationStore) => { render(<ApplicationShell store={store} />); await screen.findByRole("heading", { level: 2 }); };
  const status = () => document.querySelector(".save")?.textContent;
  const answer = () => { fireEvent.click(screen.getByLabelText("Someone helping")); fireEvent.click(screen.getByRole("button", { name: "Confirm: Someone helping" })); };

  it("says Saved only after the store has answered", async () => {
    const inner = memory();
    let finish = () => {};
    await show({ ...inner, durable: true, execute: async (c, r) => { await new Promise<void>((f) => { finish = f; }); return inner.execute(c, r); } });
    expect(status()).toBe("Saved");
    answer();
    await waitFor(() => expect(status()).toBe("Saving…"));
    await act(async () => { finish(); await new Promise((r) => setTimeout(r, 5)); });
    expect(status()).toBe("Saving…"); // proposed, confirmation still on its way
    await act(async () => { finish(); await new Promise((r) => setTimeout(r, 5)); });
    expect(status()).toBe("Saved");
  });
  it("says Not saved when saving failed, until something is saved again", async () => {
    const inner = memory();
    let down = true;
    await show({ ...inner, durable: true, execute: (c, r) => (down ? Promise.reject(new StoreError("UNAVAILABLE")) : inner.execute(c, r)) });
    answer();
    await waitFor(() => expect(status()).toBe("Not saved"));
    down = false;
    fireEvent.click(screen.getByRole("button", { name: "Confirm: Someone helping" }));
    await waitFor(() => expect(status()).toBe("Saved"));
  });
  it("never claims that the in-memory store saves anything", async () => {
    await show(memory());
    expect(status()).toBeUndefined();
  });
  it("after a change in another tab it shows the latest answers, says so, and does not repeat the action", async () => {
    const store = memory();
    await show({ ...store, durable: true });
    const address = { fieldId: "parties.respondent_role", recordId: null };
    const p = await store.execute({ type: "propose", address, raw: "contact_person" }, 0);
    await store.execute({ type: "confirm", address, candidateId: p.ok ? p.candidateId! : "" }, 1);
    answer();
    expect((await screen.findByRole("alert")).textContent).toMatch(/changed somewhere else.*Your last action was not saved/);
    expect(status()).toBe("Not saved");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toMatch(/^Should (?:you|the contact person) be listed first/); // the latest state
    expect((await store.load()).sections[0]!.fields[0]).toMatchObject({ confirmed: "The contact person" });
  });
});

describe("saved applications", () => {
  const item = { applicationId: "7d2a3c52-1f0e-4a55-9c8e-0f0f6f1f2a3b", status: "draft", createdAt: "2026-12-15T10:00:00Z", updatedAt: "2026-12-15T11:00:00Z", title: "Maria", progress: { required: 9, confirmed: 4 } };
  it("lists applications; a failure is shown as a failure, not as an empty list", async () => {
    fetchMock.mockImplementation(() => reply({ error: { code: "DATABASE_UNAVAILABLE" } }, 503));
    render(<ApplicationApp initialId={null} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/can't be reached right now/);
    expect(screen.queryByText(/no saved applications/)).toBeNull();
    fetchMock.mockImplementation(() => reply({ applications: [item, { ...item, applicationId: "x", title: null, progress: null }] }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Continue: Maria" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Continue/ })).toHaveLength(1); // another form version can't be opened
  });
  it("trying to start again after a failure asks for the same application", async () => {
    fetchMock.mockImplementation((_, init) => (init?.method === "POST" ? reply({ error: { code: "DATABASE_UNAVAILABLE" } }, 503) : reply({ applications: [] })));
    render(<ApplicationApp initialId={null} />);
    const start = await screen.findByRole("button", { name: "Start a new application" });
    const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === "POST").map((c) => JSON.parse(c[1]!.body as string).requestId);
    fireEvent.click(start);
    await screen.findByRole("alert");
    await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(start);
    await waitFor(() => expect(posts()).toHaveLength(4)); // two attempts, each repeated once
    expect(new Set(posts()).size).toBe(1);
    await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
  });
  it("archives only after asking", async () => {
    fetchMock.mockImplementation((_, init) => (init?.method === "POST" ? reply({ archived: true }) : reply({ applications: [item] })));
    render(<ApplicationApp initialId={null} />);
    fireEvent.click(await screen.findByRole("button", { name: "Archive: Maria" }));
    const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === "POST").length;
    expect(posts()).toBe(0);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(posts()).toBe(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
