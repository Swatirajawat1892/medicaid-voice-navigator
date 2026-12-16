/**
 * Names and labels of the application's own metrics. Labels are fixed words
 * only. IDs belong to traces and logs, never to a label.
 * Mastra derives further metrics (mastra_agent_duration_ms, token counts, ...)
 * from the spans; those are the ones Studio's Metrics page shows.
 */
export const METRICS = {
  // Voice performance
  voice_first_audible_ms: { unit: "ms", about: "Speech stopped until the browser played audible sound. Measured in the browser.", labels: [] },
  voice_speech_stop_to_model_audio_ms: { unit: "ms", about: "Speech stopped until the provider started sending the answer's audio. Measured on the server.", labels: [] },
  voice_model_first_audio_ms: { unit: "ms", about: "Reply requested until its audio started.", labels: ["trigger"] },
  voice_transcription_ms: { unit: "ms", about: "End of the user's turn until its transcript arrived.", labels: [] },
  voice_interruption_to_silence_ms: { unit: "ms", about: "Interruption until the browser was silent. Measured in the browser.", labels: [] },
  voice_response_ms: { unit: "ms", about: "Reply requested until the provider finished it.", labels: ["status", "trigger"] },
  voice_session_ms: { unit: "ms", about: "Length of a voice session.", labels: ["reason"] },
  // Input reliability
  voice_input: { unit: "count", about: "User turns by decision of the input gate. Empty and low-confidence transcripts are reasons.", labels: ["decision", "reason"] },
  voice_input_ignored: { unit: "count", about: "Speech on which nothing was done: doubtful, or an ID number.", labels: ["reason"] },
  voice_interruption: { unit: "count", about: "The assistant was cut off.", labels: ["cause"] },
  voice_suspected_false_interruption: { unit: "count", about: "It was cut off by sound the input gate then rejected. SUSPECTED only: nobody checked.", labels: ["reason"] },
  // Confirmation
  confirmation: { unit: "count", about: "Decisions on whether the user confirmed a value.", labels: ["code", "reason", "attempt"] },
  readback: { unit: "count", about: "Read-backs: delivered, interrupted or not_said.", labels: ["status"] },
  confirmation_on_screen: { unit: "count", about: "Values confirmed with the button instead of by voice (first-name test only).", labels: ["status"] },
  // Harness
  grounding: { unit: "count", about: "Was the value what the user said?", labels: ["status", "code", "dataType"] },
  tool_call: { unit: "count", about: "Tool calls by result.", labels: ["tool", "status", "code"] },
  tool_ms: { unit: "ms", about: "Time a tool call took.", labels: ["tool", "status"] },
  context_build_ms: { unit: "ms", about: "Time to build the context of one reply.", labels: ["step"] },
  context_characters: { unit: "characters", about: "Length of the context.", labels: ["step"] },
  context_facts: { unit: "facts", about: "Known facts in the context.", labels: ["step"] },
  context_tools: { unit: "tools", about: "Tools offered with the reply.", labels: ["step"] },
  // Form
  form_question: { unit: "count", about: "Questions: asked (fully played), confirmed, deferred, declined, not_applicable, not_said, undelivered, interrupted, asked_for.", labels: ["status"] },
  form_record_added: { unit: "count", about: "People, jobs and other entries added.", labels: ["groupId"] },
  form_branch: { unit: "count", about: "Sections that started or stopped applying.", labels: ["sectionId", "applicability"] },
  form_changed_elsewhere: { unit: "count", about: "The application was changed on screen during the conversation.", labels: [] },
  // Database
  app_command: { unit: "count", about: "Commands by result. STALE_REVISION is a revision conflict.", labels: ["command", "status", "code"] },
  app_operation_ms: { unit: "ms", about: "Time of one repository call, with its transaction.", labels: ["operation", "status"] },
  app_reconciliation: { unit: "count", about: "Commands whose result was unclear.", labels: ["status"] },
  db_transaction_ms: { unit: "ms", about: "BEGIN until COMMIT or ROLLBACK.", labels: ["status"] },
  db_connection_wait_ms: { unit: "ms", about: "Waiting for a database connection before BEGIN.", labels: [] },
  // Transcription usage. The reply model's tokens are in Mastra's own metrics.
  transcription_tokens: { unit: "tokens", about: "Reported by the provider.", labels: ["kind"] },
} as const satisfies Record<string, { unit: string; about: string; labels: readonly string[] }>;

export type MetricName = keyof typeof METRICS;
export type Labels = Record<string, string | undefined>;
export const isMetric = (n: string): n is MetricName => Object.hasOwn(METRICS, n);
