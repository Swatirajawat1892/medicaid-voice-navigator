// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationShell } from "@/components/application/ApplicationApp";
import { createApplication, createServerStore } from "@/components/application/server-store";
import { type ApplicationStore, createInMemoryStore, StoreError } from "@/core/application/store";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const reply = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));

describe("after an unclear network failure", () => {
  /** A store whose answers can get lost, before or after the command was applied. */
  const flaky = () => {
    const inner = createInMemoryStore(reg, { asOf: SYNTHETIC_AS_OF });
    const s = { lose: null as "before" | "after" | null, reachable: true, log: [] as string[], last: { applied: false } as { applied: boolean; candidateId?: string }, inner };
    const store: ApplicationStore = {
      ...inner, durable: true,
      execute: async (c, r) => {
        s.log.push(c.type);
        if (s.lose === "before") { s.last = { applied: false }; throw new StoreError("UNAVAILABLE"); }
        const result = await inner.execute(c, r);
        s.last = { applied: result.ok, ...(result.ok && result.candidateId ? { candidateId: result.candidateId } : {}) };
        if (s.lose === "after") throw new StoreError("UNAVAILABLE");
        return result;
      },
      reconcile: async () => {
        s.log.push("reconcile");
        if (!s.reachable) throw new StoreError("UNAVAILABLE");
        return { view: await inner.load(), command: s.last as { applied: true } };
      },
    };
    return { s, store };
  };
  const open = async (store: ApplicationStore) => { render(<ApplicationShell store={store} />); await screen.findByRole("heading", { level: 2 }); };
  const heading = () => screen.getByRole("heading", { level: 2 }).textContent;
  const status = () => document.querySelector(".save")?.textContent;
  const skip = () => fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));

  it("a change that was saved although its answer got lost counts as saved, and is not sent again", async () => {
    const { s, store } = flaky();
    await open(store);
    s.lose = "after";
    skip();
    await waitFor(() => expect(heading()).toMatch(/^Should (?:you|the contact person) be listed first/));
    expect(status()).toBe("Saved");
    expect(s.log).toEqual(["set_aside", "reconcile"]);
  });
  it("a change that was not saved is reported, and can be made again", async () => {
    const { s, store } = flaky();
    await open(store);
    s.lose = "before";
    skip();
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be saved/);
    expect(status()).toBe("Not saved");
    s.lose = null;
    skip();
    await waitFor(() => expect(status()).toBe("Saved"));
    expect(s.log).toEqual(["set_aside", "reconcile", "set_aside"]);
  });
  it("sends nothing else until the earlier outcome is known, and then lets the person look first", async () => {
    const { s, store } = flaky();
    await open(store);
    Object.assign(s, { lose: "after", reachable: false });
    skip(); // saved on the server, but nobody here can know
    await screen.findByRole("alert");
    skip();
    await waitFor(() => expect(s.log).toEqual(["set_aside", "reconcile", "reconcile"])); // blocked
    Object.assign(s, { lose: null, reachable: true });
    await waitFor(() => expect((screen.getByRole("button", { name: "Skip for now" }) as HTMLButtonElement).disabled).toBe(false));
    skip();
    await screen.findByText(/Your earlier change was saved after all/);
    expect(s.log).toEqual(["set_aside", "reconcile", "reconcile", "reconcile"]); // the new action was not sent
    expect((await s.inner.load()).revision).toBe(1);
    expect(heading()).toMatch(/^Should (?:you|the contact person) be listed first/);
    skip();
    await waitFor(() => expect(screen.queryByText(/saved after all/)).toBeNull());
    expect((await s.inner.load()).revision).toBe(2);
  });
  it("the server store asks about exactly the command whose answer was lost", async () => {
    const calls: { url: string; body: { commandId?: string } | null }[] = [];
    let down = true;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body as string) : null });
      return down ? Promise.reject(new TypeError("network")) : reply({ view: { revision: 5 }, command: { applied: true, recordId: "hm_0001" } });
    });
    const store = createServerStore("app-1");
    await expect(store.execute({ type: "add_record", groupId: "household_member", tag: "person_1" }, 4)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    down = false;
    expect(await store.reconcile!()).toEqual({ view: { revision: 5 }, command: { applied: true, recordId: "hm_0001" } });
    expect(calls.at(-1)).toEqual({ url: `/api/applications/app-1?commandId=${calls[0]!.body!.commandId}`, body: null });
  });
});

describe("creating an application", () => {
  it("makes sure there is a session first, and creates nothing without one", async () => {
    const urls: string[] = [];
    let session = true;
    vi.stubGlobal("fetch", (url: string) => { urls.push(url); return url.endsWith("/session") ? (session ? reply({ ready: true }) : reply({ error: { code: "DATABASE_UNAVAILABLE" } }, 503)) : reply({ applicationId: "a" }, 201); });
    expect(await createApplication("empty", "r1")).toBe("a");
    expect(urls).toEqual(["/api/applications/session", "/api/applications"]);
    urls.length = 0;
    session = false;
    await expect(createApplication("empty", "r1")).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(new Set(urls)).toEqual(new Set(["/api/applications/session"]));
  });
});
