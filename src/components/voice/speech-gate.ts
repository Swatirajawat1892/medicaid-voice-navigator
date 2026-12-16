/** Page side of public/speech-gate.js: puts the filter between the microphone and the connection. */
export type GateEvent = { kind: "perhaps_speech" } | { kind: "sound_held"; ms: number } | { kind: "speech_passed"; reason: "sustained_speech" | "closing_words"; ms: number; sinceOnsetMs: number };

export interface MicGate {
  track: MediaStreamTrack;
  setSpeaking(on: boolean): void;
  setForced(on: boolean): void;
  close(): void;
}

/** Null if this browser can't run it: then the microphone is connected directly, as before. */
export async function createMicGate(mic: MediaStream, onEvent: (e: GateEvent) => void): Promise<MicGate | null> {
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext();
    await ctx.audioWorklet.addModule("/speech-gate.js");
    const node = new AudioWorkletNode(ctx, "speech-gate", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    const out = ctx.createMediaStreamDestination();
    ctx.createMediaStreamSource(mic).connect(node).connect(out);
    node.port.onmessage = (e: MessageEvent<GateEvent>) => onEvent(e.data);
    await ctx.resume();
    const open = ctx;
    return {
      track: out.stream.getAudioTracks()[0]!,
      setSpeaking: (speaking) => node.port.postMessage({ speaking }),
      setForced: (forced) => node.port.postMessage({ forced }),
      close: () => void open.close().catch(() => undefined),
    };
  } catch {
    void ctx?.close().catch(() => undefined);
    return null;
  }
}
