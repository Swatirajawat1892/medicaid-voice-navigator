import { describeEnv, loadEnv } from "@/config/env";
import { probeMastra } from "@/lib/mastra-status";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const env = loadEnv();
  const summary = describeEnv(env);
  const mastra = await probeMastra(env.MASTRA_BASE_URL);

  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "32px 20px" }}>
      <div
        role="status"
        style={{ background: "#fff4ce", border: "1px solid #e0c060", borderRadius: 8, padding: "10px 14px", marginBottom: 24 }}
      >
        <strong>SYNTHETIC DEMO.</strong> Fictional data only. Not connected to any EMR. Does not determine
        eligibility, sign or submit applications.
      </div>

      <h1 style={{ fontSize: 26, margin: "0 0 4px" }}>Medicaid Voice Navigator</h1>
      <p style={{ marginTop: 0, color: "#555" }}>Foundation build (TASK-001). The voice assistant is not implemented yet.</p>

      <h2 style={{ fontSize: 18, marginTop: 28 }}>Runtime</h2>
      <table style={{ borderCollapse: "collapse" }}>
        <tbody>
          <Row k="App mode" v={summary.appMode} />
          <Row k="EMR adapter" v={`${summary.emrAdapter} (no live EMR)`} />
          <Row k="OpenAI key configured" v={summary.openAiKeyConfigured ? "yes (server only)" : "no (not needed yet)"} />
          <Row k="Mastra server" v={summary.mastraBaseUrl} />
          <Row
            k="Mastra status"
            v={mastra.reachable ? `reachable, tools: ${mastra.toolIds.join(", ") || "(none)"}` : `not reachable (${mastra.reason}). Run npm run dev:mastra`}
          />
        </tbody>
      </table>

      <h2 style={{ fontSize: 18, marginTop: 28 }}>Not implemented yet</h2>
      <ul>
        <li>Voice (OpenAI Realtime over WebRTC): TASK-002</li>
        <li>Form state, persistence, branching: TASK-003</li>
        <li>Context builder, mock EMR prefill, developer console: TASK-004</li>
      </ul>
    </main>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <tr>
      <td style={{ padding: "4px 16px 4px 0", color: "#555" }}>{k}</td>
      <td style={{ padding: "4px 0", fontFamily: "ui-monospace, monospace", fontSize: 14 }}>{v}</td>
    </tr>
  );
}
