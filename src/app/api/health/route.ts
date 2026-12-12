import { describeEnv, loadEnv } from "@/config/env";
import { probeMastra } from "@/lib/mastra-status";

export const dynamic = "force-dynamic";

export async function GET() {
  const env = loadEnv();
  const mastra = await probeMastra(env.MASTRA_BASE_URL);
  return Response.json({ web: "ok", ...describeEnv(env), mastra });
}
