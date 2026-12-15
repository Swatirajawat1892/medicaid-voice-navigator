import { describe, expect, it } from "vitest";
import { loadDatabaseTarget, loadTestDatabaseTarget } from "@/config/database";

const DEV = "postgresql://u:pw-secret@localhost:5433/navigator_dev";
const TEST = "postgresql://u:pw-secret@localhost:5434/navigator_test";
const messageOf = (f: () => unknown) => {
  try {
    f();
    return null;
  } catch (e) {
    return (e as Error).message;
  }
};

describe("database configuration", () => {
  it("accepts local databases", () => {
    expect(loadDatabaseTarget({ DATABASE_URL: DEV })).toMatchObject({ database: "navigator_dev", identity: "local:5433/navigator_dev" });
    expect(loadTestDatabaseTarget({ DATABASE_URL: DEV, TEST_DATABASE_URL: TEST }).database).toBe("navigator_test");
  });
  it.each([
    ["nothing", undefined], ["another host", "postgresql://u:pw-secret@db.client.example:5432/emr"], ["a host in a parameter", `${DEV}?host=db.client.example`],
    ["another protocol", "mysql://u:pw-secret@localhost/x"], ["no database", "postgresql://u:pw-secret@localhost:5433/"], ["no URL", "pw-secret"],
  ])("refuses %s, without repeating the value", (_, DATABASE_URL) => {
    const message = messageOf(() => loadDatabaseTarget({ DATABASE_URL }));
    expect(message).toContain("DATABASE_URL");
    expect(message).not.toMatch(/pw-secret|client\.example/);
  });
});

describe("destructive tests can only reach a test database", () => {
  it.each([
    ["the development database", DEV, DEV],
    ["the same database written another way", "postgresql://u:pw-secret@127.0.0.1:5434/navigator_test", TEST],
    ["a name that does not end in _test", DEV, "postgresql://u:pw-secret@localhost:5434/navigator_dev"],
    ["nothing, instead of falling back to DATABASE_URL", DEV, undefined],
  ])("refuses %s", (_, DATABASE_URL, TEST_DATABASE_URL) => {
    expect(messageOf(() => loadTestDatabaseTarget({ DATABASE_URL, TEST_DATABASE_URL }))).toContain("TEST_DATABASE_URL");
  });
});
