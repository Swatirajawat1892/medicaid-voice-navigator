// A stand-in for OpenAI Realtime on this computer, for full rehearsals of the live check: call, hang-up, server connection and the
// browser's event channel, with a scripted model that follows its instructions. It proves that OUR programs work together and that
// faults are noticed. It is written from what was recorded, so it proves NOTHING about the real provider.
import http from "node:http";
import { WebSocketServer } from "ws";

/** What can go wrong on purpose. */
export const FAULTS = ["effort", "model", "hangup", "usage", "error", "reference", "failed", "traces", "mute"];
/** A mistake of the model, not of the provider: the first `correct_answer` has no value, as in the failed live call. The run must recover. */
export const MISTAKE = "arguments";
const tokens = (s) => Math.ceil(String(s).length * 0.2211) + 13;

export async function startFakeRealtime({ fault = null, model, effort, pauseMs = 60 } = {}) {
  let socket = null, toPage = () => undefined, n = 0, active = null, queue = [], chain = Promise.resolve(), asked = 0, hungUp = 0, calls = 0, mistaken = false, playing = null;
  const items = new Map(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const emit = (e, { page = true, server = true, changed } = {}) => { if (server && socket?.readyState === 1) socket.send(JSON.stringify(e)); if (page) toPage(JSON.stringify(changed ?? e)); };
  const session = () => ({ type: "realtime", model: fault === "model" ? "gpt-realtime-2.1" : model, ...(effort && fault !== "effort" ? { reasoning: { effort } } : {}) });
  const line = (i) => [...(i.split("\nNOW: ")[1] ?? "").matchAll(/"([^"]+)"/g)].at(-1)?.[1] ?? "All right.";
  const failure = (code, event_id) => emit({ type: "error", error: { type: "invalid_request_error", code, event_id } }, { page: false });

  async function respond(e) {
    const r = e.response ?? {}, refs = r.input?.map((x) => x.id), id = `resp_${++n}`;
    asked++;
    if ((fault === "error" && asked === 3) || (fault === "reference" && refs?.length)) return failure(fault === "error" ? "server_error" : "item_not_found", e.event_id);
    if (refs?.some((x) => !items.has(x))) return failure("item_not_found", e.event_id);
    active = id;
    emit({ type: "response.created", response: { id } });
    await sleep(pauseMs);
    const call = r.tool_choice !== "none" ? queue.shift() : undefined, output = [], text = line(r.instructions ?? "");
    if (call) {
      let args = typeof call[1] === "function" ? call[1](r.instructions ?? "") : call[1];
      if (fault === MISTAKE && call[0] === "correct_answer" && !mistaken) { mistaken = true; args = { question: args.question }; }
      const item = { id: `fc_${n}`, type: "function_call", name: call[0], call_id: `call_${n}`, arguments: JSON.stringify(args), status: "completed" };
      items.set(item.id, item);
      output.push(item);
    } else {
      emit({ type: "output_audio_buffer.started", response_id: id });
      const item = { id: `msg_${n}`, type: "message", role: "assistant", content: [{ type: "output_audio", transcript: text }] };
      items.set(item.id, item);
      output.push(item);
    }
    const input = tokens(r.instructions ?? ""), audio = (refs?.length ?? 0) * 10, out = call ? 30 : tokens(text);
    const usage = { total_tokens: input + audio + out, input_tokens: input + audio, output_tokens: out, input_token_details: { text_tokens: input, audio_tokens: audio, cached_tokens: 0, cached_tokens_details: { text_tokens: 0, audio_tokens: 0 } }, output_token_details: { text_tokens: call ? out : 10, audio_tokens: call ? 0 : out - 10 } };
    const done = { type: "response.done", response: { id, status: fault === "failed" && asked === 4 ? "failed" : "completed", output, usage } };
    emit(done, fault === "usage" && asked === 2 ? { changed: { ...done, response: { ...done.response, usage: { ...usage, output_tokens: out + 7, total_tokens: usage.total_tokens + 7 } } } } : {});
    active = null;
    if (!call) {
      // Audio takes time to play, about 150 ms a word here, so that the caller can speak into it. Like WebRTC, speech clears it.
      playing = id;
      await sleep(Math.max(pauseMs * 2, text.split(/\s+/).length * 150));
      if (playing === id) { playing = null; emit({ type: "output_audio_buffer.stopped", response_id: id }); }
    }
  }
  function fromServer(e) {
    if (e.type === "response.create") chain = chain.then(() => respond(e)).catch((x) => failure(`rehearsal_${x.name}`, e.event_id));
    else if (e.type === "conversation.item.create") { const item = { ...e.item, id: e.item.id ?? `auto_${++n}` }; items.set(item.id, item); emit({ type: "conversation.item.created", item, previous_item_id: null }); }
    else if (e.type === "conversation.item.delete") { items.delete(e.item_id); emit({ type: "conversation.item.deleted", item_id: e.item_id }); }
    else if (e.type === "output_audio_buffer.clear" && active) emit({ type: "output_audio_buffer.cleared", response_id: active });
  }
  const server = http.createServer((q, a) => {
    q.resume().on("end", () => {
      if (q.method === "POST" && q.url === "/v1/realtime/calls") { calls++; a.writeHead(201, { "content-type": "application/sdp", location: "/v1/realtime/calls/rtc_rehearsal" }).end("v=0\r\n"); }
      else if (q.method === "POST" && q.url.endsWith("/hangup")) { hungUp++; a.writeHead(fault === "hangup" ? 500 : 200).end(); socket?.close(); }
      else a.writeHead(404).end();
    });
  });
  new WebSocketServer({ server }).on("connection", (s) => { socket = s; s.on("message", (m) => fromServer(JSON.parse(String(m)))); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: server.address().port,
    get calls() { return calls; }, get hungUp() { return hungUp; },
    /** The browser's side of the event channel. */
    connect(send) { toPage = send; emit({ type: "session.created", session: session() }, { server: false }); },
    fromPage(e) { if (e.type === "session.update") emit({ type: "session.updated", session: session() }, { server: false }); },
    /** The caller speaks; `model`: the tool calls that a model without mistakes makes. */
    async says(text, calls = []) {
      if (fault === "mute") return;
      const item_id = `item_${++n}`, at = n * 1000;
      queue = [...calls];
      items.set(item_id, { id: item_id, type: "message", role: "user" });
      emit({ type: "input_audio_buffer.speech_started", audio_start_ms: at, item_id });
      if (playing) { emit({ type: "output_audio_buffer.cleared", response_id: playing }); playing = null; }
      await sleep(pauseMs);
      emit({ type: "input_audio_buffer.speech_stopped", audio_end_ms: at + 900, item_id });
      emit({ type: "input_audio_buffer.committed", item_id, previous_item_id: null });
      emit({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript: text, logprobs: text.split(/(?=\s)/).map((token) => ({ token, logprob: -0.05 })), usage: { type: "tokens", total_tokens: 20, input_tokens: 12, output_tokens: 8, input_token_details: { text_tokens: 0, audio_tokens: 12 } } });
    },
    stop: () => new Promise((r) => { socket?.terminate(); server.close(r); server.closeAllConnections(); }),
  };
}

/** Runs in the page instead of WebRTC. Only what use-voice-session.ts needs; no sound. */
export function fakePeerConnection() {
  window.RTCPeerConnection = class extends EventTarget {
    connectionState = "new";
    createDataChannel() {
      const channel = new EventTarget();
      Object.assign(channel, { readyState: "open", onmessage: null, close: () => undefined, send: (s) => { void window.__toProvider(s); } });
      window.__fromProvider = (data) => { const e = new MessageEvent("message", { data }); channel.onmessage?.(e); channel.dispatchEvent(e); };
      return channel;
    }
    addTrack() {}
    getSenders() { return []; }
    async createOffer() { return { type: "offer", sdp: "v=0\r\n" }; }
    async setLocalDescription() {}
    async setRemoteDescription() { this.connectionState = "connected"; this.onconnectionstatechange?.(new Event("connectionstatechange")); await window.__providerReady(); }
    close() { this.connectionState = "closed"; }
  };
}
