import { EnvValidationError } from "./env";

/**
 * Database configuration, separate from env.ts so that the voice runtime
 * neither needs nor validates it. Server-side only. Messages never contain the
 * URL, because it holds the password.
 */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface DatabaseTarget {
  url: string;
  /** Same server and database, however the host was written. */
  identity: string;
  database: string;
}

/** Synthetic demo: only a database on this machine is accepted, so a client or production database cannot be used by mistake. */
export function parseDatabaseUrl(name: string, value: string | undefined): DatabaseTarget {
  if (!value) throw new EnvValidationError([`${name}: not set (see docs/DATABASE_SETUP.md)`]);
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new EnvValidationError([`${name}: not a valid URL`]);
  }
  const database = decodeURIComponent(u.pathname.slice(1));
  if (!["postgres:", "postgresql:"].includes(u.protocol) || !/^[A-Za-z0-9_]+$/.test(database)) throw new EnvValidationError([`${name}: must look like postgresql://user:password@localhost:port/database`]);
  if (!LOOPBACK.has(u.hostname)) throw new EnvValidationError([`${name}: only a database on this computer (localhost) is allowed in synthetic mode`]);
  // Query parameters such as ?host= can redirect the driver elsewhere.
  if (u.search) throw new EnvValidationError([`${name}: query parameters are not allowed`]);
  return { url: value, identity: `local:${u.port || "5432"}/${database}`, database };
}

export const loadDatabaseTarget = (source: Record<string, string | undefined> = process.env): DatabaseTarget => parseDatabaseUrl("DATABASE_URL", source.DATABASE_URL);

/**
 * The only way to get a database that may be wiped. Refuses anything that is
 * or could be the development database.
 */
export function loadTestDatabaseTarget(source: Record<string, string | undefined> = process.env): DatabaseTarget {
  const test = parseDatabaseUrl("TEST_DATABASE_URL", source.TEST_DATABASE_URL);
  if (!test.database.endsWith("_test")) throw new EnvValidationError(["TEST_DATABASE_URL: the database name must end in _test, because tests delete everything in it"]);
  if (source.DATABASE_URL && parseDatabaseUrl("DATABASE_URL", source.DATABASE_URL).identity === test.identity) throw new EnvValidationError(["TEST_DATABASE_URL: is the same database as DATABASE_URL"]);
  return test;
}
