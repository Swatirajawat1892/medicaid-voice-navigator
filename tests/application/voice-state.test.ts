import { describe, expect, it } from "vitest";
import { captionReducer, initialCaptionState } from "@/components/voice/caption-model";
import { orbScenes } from "@/components/voice/orb/orb-scenes";
import { deriveVoiceState, type VoiceSignals, type VoiceState, voiceStateText } from "@/components/voice/voice-state";

/** The state on screen comes from provider events, playback and the server's decisions. Provider events are invented. */
const quiet: VoiceSignals = { phase: "connected", error: null, muted: false, paused: false, userSpeaking: false, modelAudioStreaming: false, playbackAudible: false, holdToTalk: false, talking: false, captions: initialCaptionState, turns: {}, snapshot: null };
const after = (...events: ({ type: string; [k: string]: unknown } | "audible" | "silent")[]) => events.reduce((s, e) => captionReducer(s, typeof e === "string" ? { type: "audible", audible: e === "audible" } : { type: "server_event", event: e }), initialCaptionState);
const says = { type: "response.output_audio_transcript.done", item_id: "a1", response_id: "r1", transcript: "What is your first name?" };
const spoken = [says, "audible", { type: "output_audio_buffer.stopped", response_id: "r1" }, "silent"] as const;
const heard = { type: "input_audio_buffer.committed", item_id: "u1" };
const of = (o: Partial<VoiceSignals>) => deriveVoiceState({ ...quiet, ...o });
const confirming = { session: { status: "connected", endReason: null }, inputTurns: [], conversation: { kind: "confirm", readBack: "delivered" } } as unknown as VoiceSignals["snapshot"];

describe("voice state", () => {
  it.each<[VoiceState, Partial<VoiceSignals>]>([
    ["ready", { phase: "idle" }], ["microphone", { phase: "requesting_mic" }], ["connecting", { phase: "connecting" }], ["ended", { phase: "ended" }], ["ended", { phase: "ending" }],
    ["disconnected", { phase: "error", error: "WEBRTC_FAILED" }], ["reconnecting", { error: "WEBRTC_DISCONNECTED" }],
    ["processing", {}], // connected, and the assistant has not said anything yet
    ["processing", { captions: after(says) }], // generated, not heard yet
    ["speaking", { captions: after(says, "audible"), playbackAudible: true }],
    ["listening", { captions: after(...spoken) }],
    ["hearing", { captions: after(...spoken), userSpeaking: true }],
    ["processing", { captions: after(...spoken, heard) }],
    ["confirming", { captions: after(...spoken), snapshot: confirming }],
    ["interrupted", { captions: after(says, "audible", { type: "output_audio_buffer.cleared" }, "silent") }],
    ["hearing", { captions: after(says, "audible", { type: "output_audio_buffer.cleared" }), userSpeaking: true }], // barge-in
    ["muted", { captions: after(...spoken), muted: true }],
    ["speaking", { captions: after(says, "audible"), muted: true, playbackAudible: true }],
    ["paused", { captions: after(...spoken), paused: true, userSpeaking: true }],
  ])("%s", (state, signals) => expect(of(signals)).toBe(state));
  it("noise that was ignored does not look like an answer being worked on", () => {
    const captions = after(...spoken, heard);
    expect(of({ captions, turns: { u1: { decision: "rejected" } as never } })).toBe("listening");
    expect(of({ captions, turns: { u1: { decision: "accepted" } as never } })).toBe("processing");
  });
  it("is waiting for a yes only after the read-back was heard", () => {
    const needed = { ...confirming, conversation: { kind: "confirm", readBack: "needed" } } as VoiceSignals["snapshot"];
    expect(of({ captions: after(...spoken), snapshot: needed })).toBe("listening");
  });
  it("every state has words and its own look", () => {
    const states = Object.keys(voiceStateText) as VoiceState[];
    expect(Object.keys(orbScenes).sort()).toEqual([...states].sort());
    for (const s of states) expect(voiceStateText[s].label).not.toBe("");
    expect(new Set(["connecting", "listening", "speaking", "processing", "confirming", "interrupted", "paused", "disconnected"].map((s) => JSON.stringify(orbScenes[s as VoiceState]))).size).toBe(8);
  });
});
