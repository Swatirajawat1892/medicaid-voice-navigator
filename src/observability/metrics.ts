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
  voice_sound_filter: { unit: "count", about: "While the assistant spoke, the page's microphone filter heard possible_speech, held a sound back, or passed sustained_speech or closing_words on.", labels: ["decision"] },
  voice_sound_filter_ms: { unit: "ms", about: "Length of a held sound, or of the voiced sound that was passed on. Measured in the browser.", labels: ["decision"] },
  voice_speech_to_silence_ms: { unit: "ms", about: "The user began to speak until the browser was silent, with the time the filter needed. Compare voice_interruption_to_silence_ms, which starts when the provider noticed the speech.", labels: [] },
  voice_talk_button: { unit: "count", about: "Hold-to-talk: switched on or off, pressed, released.", labels: ["status"] },
  voice_talk_button_ms: { unit: "ms", about: "How long the button was held.", labels: [] },
  // Confirmation
  confirmation: { unit: "count", about: "Decisions on whether the user confirmed a value or a group. retries: earlier read-backs without a yes or no.", labels: ["code", "reason", "retries", "grouping"] },
  confirmation_group: { unit: "count", about: "Answers confirmed together: complete, partial (the rest is read back again) or refused.", labels: ["status", "code"] },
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
  // Answers in parts (addresses)
  structured_answer: { unit: "count", about: "Started, complete, reopened for a correction, deferred, declined, left_for_screen.", labels: ["status"] },
  structured_part: { unit: "count", about: "Parts that were requested, accepted, corrected or unclear.", labels: ["part", "status"] },
  change_request: { unit: "count", about: "A change the user asked for was not taken up by a tool call: reopened, unclear, called off or left for the screen.", labels: ["status"] },
  structured_retry: { unit: "count", about: "The same part had to be asked again.", labels: ["part"] },
  // Form
  form_question: { unit: "count", about: "Questions: planned, asked (fully played), asked_again, confirmation_asked, confirmation_asked_again, left_for_screen, confirmed_on_screen, confirmed, deferred, declined, not_applicable, not_said, undelivered, interrupted, asked_for.", labels: ["status"] },
  form_record_added: { unit: "count", about: "People, jobs and other entries added.", labels: ["groupId"] },
  form_branch: { unit: "count", about: "Sections that started or stopped applying.", labels: ["sectionId", "applicability"] },
  form_revision: { unit: "count", about: "New revisions by who made them: voice, screen, or reconciled after an unclear result.", labels: ["origin"] },
  form_change_notice: { unit: "count", about: "Notices of the page that it saved something: none (already known), quiet (another question) or obsolete (the current question).", labels: ["status"] },
  form_changed_elsewhere: { unit: "count", about: "The application was changed on screen during the conversation.", labels: [] },
  // Database
  app_command: { unit: "count", about: "Commands by result. STALE_REVISION is a revision conflict.", labels: ["command", "status", "code"] },
  app_operation_ms: { unit: "ms", about: "Time of one repository call, with its transaction.", labels: ["operation", "status"] },
  app_reconciliation: { unit: "count", about: "Commands whose result was unclear.", labels: ["status"] },
  db_transaction_ms: { unit: "ms", about: "BEGIN until COMMIT or ROLLBACK.", labels: ["status"] },
  db_connection_wait_ms: { unit: "ms", about: "Waiting for a database connection before BEGIN.", labels: [] },
  // `pricedModel`, because the storage has a column `model` of its own and would hide a label with that name.
  // Estimated cost (docs/COST_ENGINEERING.md). From list prices, never the provider's billing.
  cost_response_usd: { unit: "usd", about: "Estimated cost of one reply. Replies without any price are in cost_unpriced, not here as 0.", labels: ["pricedModel", "category", "status", "traffic"] },
  cost_transcription_usd: { unit: "usd", about: "Estimated cost of one transcript.", labels: ["pricedModel", "traffic"] },
  cost_unpriced: { unit: "count", about: "Replies and transcripts whose cost is unknown, incomplete or rests on an assumption.", labels: ["component", "reason"] },
  cost_tokens: { unit: "tokens", about: "Tokens of the replies by price lane. Cached tokens are in no other lane.", labels: ["kind", "pricedModel", "traffic"] },
  context_input_tokens: { unit: "tokens", about: "Input of one reply: instructions, tools and conversation history, cached or not.", labels: ["category"] },
  context_selection: { unit: "count", about: "Bounded context: replies with selected items, or with the whole conversation and why.", labels: ["status", "reason"] },
  context_items: { unit: "items", about: "Bounded context: items of the conversation one reply got.", labels: [] },
  cache_hit_percent: { unit: "percent", about: "Share of one reply's input tokens that came from the cache.", labels: ["category"] },
  cost_session_usd: { unit: "usd", about: "Estimated cost of a voice session. partial: only what is known. uncertain: an assumed split of cached tokens.", labels: ["costStatus", "traffic"] },
  cost_session_per_minute_usd: { unit: "usd", about: "Estimated session cost per minute.", labels: ["traffic"] },
  cost_session_per_confirmed_usd: { unit: "usd", about: "Estimated session cost per question confirmed by voice. Sessions without one are not in it.", labels: ["traffic"] },
  // Transcription usage. The reply model's tokens are in Mastra's own metrics.
  transcription_tokens: { unit: "tokens", about: "Reported by the provider.", labels: ["kind"] },
} as const satisfies Record<string, { unit: string; about: string; labels: readonly string[] }>;

export type MetricName = keyof typeof METRICS;
export type Labels = Record<string, string | undefined>;
export const isMetric = (n: string): n is MetricName => Object.hasOwn(METRICS, n);
