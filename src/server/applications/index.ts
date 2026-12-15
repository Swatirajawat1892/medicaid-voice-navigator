import { loadDatabaseTarget } from "../../config/database";
import { loadEnv } from "../../config/env";
import { loadTrustedOrigins } from "../../config/origins";
import { createPool } from "../db/pool";
import { createApplicationApi, HttpError, type Services } from "./http";
import { createPostgresRepository } from "./postgres-repository";
import { createSessionService } from "./sessions";
import { createVoiceAccess } from "./voice-access";

/** One pool per process. Kept on globalThis because `next dev` reloads modules on every edit. */
const shared = globalThis as typeof globalThis & { __applicationServices?: Services };

function services(): Services {
  if (shared.__applicationServices) return shared.__applicationServices;
  loadEnv(); // Refuses anything but synthetic mode.
  const trustedOrigins = loadTrustedOrigins();
  let pool;
  try {
    pool = createPool(loadDatabaseTarget());
  } catch (e) {
    // The message names the setting, never its value. There is deliberately no in-memory fallback.
    console.error((e as Error).message);
    throw new HttpError("DATABASE_NOT_CONFIGURED");
  }
  return (shared.__applicationServices = { repository: createPostgresRepository(pool), sessions: createSessionService(pool), voice: createVoiceAccess(pool), trustedOrigins });
}

export const applicationApi = createApplicationApi(services);
