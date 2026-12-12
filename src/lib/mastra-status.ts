/**
 * Server-side probe of the local Mastra server. Returns registered tool IDs
 * only, never payloads. Used by the home page and /api/health.
 */
export type MastraStatus =
  | { reachable: true; toolIds: string[] }
  | { reachable: false; reason: "timeout" | "unreachable" | "bad_status" };

export async function probeMastra(baseUrl: string, timeoutMs = 1500): Promise<MastraStatus> {
  try {
    const res = await fetch(new URL("/api/tools", baseUrl), {
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) return { reachable: false, reason: "bad_status" };
    const body = (await res.json()) as Record<string, unknown>;
    return { reachable: true, toolIds: Object.keys(body).sort() };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return { reachable: false, reason: name === "TimeoutError" ? "timeout" : "unreachable" };
  }
}
