import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * SYNTHETIC DEMO ONLY, and only when VOICE_TRANSCRIPTS_DIR is set (the demo
 * launcher sets it; nothing else does). One local text file per call: what the
 * user said, what the assistant said, and the codes that explain why an answer
 * was taken, refused or asked again. It is the one place where words are kept:
 * traces, logs and metrics still never contain them (docs/OBSERVABILITY.md).
 * Never shared or sent anywhere. A problem with the file never affects a call.
 */
export interface TranscriptSink {
  user(turn: number, text: string | null, decision: string, reason: string): void;
  assistant(text: string, status: string): void;
  /** What the model asked a tool to do, written only when it was refused: the reason is then visible. */
  refusedCall(name: string, args: string, code: string | undefined): void;
  /** A conversation or tool event; only those that explain a decision are written. */
  event(e: { kind: string; code?: string | undefined; reason?: string | undefined; status?: string | undefined; fieldId?: string | undefined; toolName?: string | undefined; origin?: string | undefined; parts?: string | undefined }): void;
}

/** Events worth a line, and how to write them. Everything else (audio, timing, provider) is left out. */
function describe(e: Parameters<TranscriptSink["event"]>[0]): string | null {
  const where = e.fieldId ? ` (${e.fieldId})` : "";
  switch (e.kind) {
    case "grounding": return e.code === "GROUNDED" ? null : `answer not taken: ${e.code}${where}`;
    case "confirmation": return e.reason === "answer_itself" ? `confirmed from the answer itself${where}` : `confirmation: ${e.code}${e.reason && e.reason !== e.code ? ` ${e.reason}` : ""}${where}`;
    case "tool_executed": return e.status === "executed" || e.status === "replayed" ? `tool ${e.toolName}` : `tool ${e.toolName} refused: ${e.code ?? e.status}`;
    case "question": return e.status === "reused" ? `filled from an earlier confirmed answer${where}` : `question ${e.status}${e.reason ? ` ${e.reason}` : ""}${where}`;
    case "revision": return e.origin === "screen" ? "changed on screen" : null;
    case "structured": return `${e.code === "spelling" ? "spelling" : "parts"} ${e.status ?? ""}${e.parts ? `: ${e.parts}` : ""}${where}`;
    case "response_held": return `waiting for the rest of the answer (${e.reason})`;
    default: return null;
  }
}

export function transcriptFile(dir: string, sessionId: string, about: string, clock: () => number): TranscriptSink {
  const file = path.join(dir, `call-${new Date().toISOString().replace(/[:.]/g, "-")}-${sessionId.slice(-8)}.txt`);
  let broken = false, started = false;
  const write = (line: string) => {
    if (broken) return;
    try {
      // Made with the first line: a call that never connected leaves no file.
      if (!started) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        appendFileSync(file, `SYNTHETIC DEMO CALL - local transcript, not shared. ${new Date().toISOString()} ${sessionId}\n${about}\n\n`, { mode: 0o600 });
        started = true;
      }
      appendFileSync(file, `${line}\n`, { mode: 0o600 });
    } catch {
      broken = true;
      console.warn("The demo transcript could not be written.");
    }
  };
  const at = () => {
    const s = Math.round(clock() / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  };
  return {
    user: (turn, text, decision, reason) => write(`${at()} You [${turn}]${decision === "accepted" ? "" : ` (${decision}: ${reason})`}: ${text ?? "(no transcript)"}`),
    refusedCall: (name, args, code) => write(`${at()}   - model's ${name} was: ${args.length > 300 ? `${args.slice(0, 300)}...` : args} (${code ?? "refused"})`),
    assistant: (text, status) => { if (text.trim()) write(`${at()} Assistant${status === "completed" ? "" : ` (${status})`}: ${text.trim()}`); },
    event: (e) => {
      const d = describe(e);
      if (d) write(`${at()}   - ${d}`);
    },
  };
}
