/**
 * Stands in for `node:crypto` in browser bundles (next.config.ts). Only the
 * simulated demo needs it: it runs the voice server's own turn logic in the
 * page. Only `randomUUID` exists here on purpose, so that browser code that
 * imports anything else from node:crypto still fails to build.
 */
export const randomUUID = (): string => globalThis.crypto.randomUUID();
