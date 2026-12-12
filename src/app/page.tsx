import { VoiceConsole } from "@/components/voice/VoiceConsole";
import { describeEnv, loadEnv } from "@/config/env";
import { probeMastra } from "@/lib/mastra-status";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const env = loadEnv();
  const summary = describeEnv(env);
  const mastra = await probeMastra(env.MASTRA_BASE_URL);

  return (
    <>
      <div className="banner" role="status">
        <strong>SYNTHETIC DEMO.</strong> AI assistant, fictional data only. Not connected to any EMR. Does not determine eligibility, sign or
        submit applications. Only the applicant&apos;s first name is collected in this build.
      </div>
      <main className="shell">
        <div className="title">
          <h1>Medicaid Voice Navigator</h1>
          <span>Voice slice (TASK-002)</span>
        </div>
        {!mastra.reachable && (
          <div className="error" style={{ marginBottom: 16 }}>
            Backend not reachable ({mastra.reason}). Start it with <code>npm run dev:mastra</code>.
          </div>
        )}
        <VoiceConsole />
        <details style={{ marginTop: 20 }}>
          <summary>Runtime</summary>
          <div className="card kv" style={{ marginTop: 8 }}>
            <span>App mode</span>
            <span>{summary.appMode}</span>
            <span>EMR adapter</span>
            <span>{summary.emrAdapter} (no live EMR)</span>
            <span>OpenAI key on server</span>
            <span>{summary.openAiKeyConfigured ? "configured (never sent to browser)" : "missing"}</span>
            <span>Mastra backend</span>
            <span>{mastra.reachable ? `reachable · tools: ${mastra.toolIds.join(", ")}` : "not reachable"}</span>
          </div>
        </details>
      </main>
    </>
  );
}
