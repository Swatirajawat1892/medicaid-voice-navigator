/**
 * Measures ACTUAL browser playback of the remote assistant audio (WebAudio
 * analyser on the received WebRTC stream), as opposed to model/server audio
 * events. Reported measurements:
 * - first_audible_after_speech_stopped: from receipt of the provider's
 *   input_audio_buffer.speech_stopped event (data channel) to the first
 *   audible output sample. Note: server VAD emits speech_stopped only after
 *   its silence window, so true end-of-speech latency is larger by that window.
 * - interruption_to_silence: from receipt of speech_started while assistant
 *   audio was audible to the first sample below the audibility threshold.
 */
export type PlaybackMetricKind = "first_audible_after_speech_stopped" | "interruption_to_silence";

const AUDIBLE_RMS = 0.01;
const SILENCE_HOLD_MS = 150;
const SAMPLE_INTERVAL_MS = 10;

export class PlaybackMonitor {
  private readonly ctx: AudioContext;
  private readonly analyser: AnalyserNode;
  private readonly buffer: Float32Array<ArrayBuffer>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private audible = false;
  private belowSince: number | null = null;
  private pendingFirstAudio: number | null = null;
  private pendingInterrupt: number | null = null;

  constructor(
    stream: MediaStream,
    private readonly onMetric: (kind: PlaybackMetricKind, valueMs: number) => void,
    private readonly onAudibleChange: (audible: boolean) => void,
  ) {
    this.ctx = new AudioContext();
    const source = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.buffer = new Float32Array(this.analyser.fftSize);
    source.connect(this.analyser); // analysis only; the <audio> element plays it
    void this.ctx.resume();
    this.timer = setInterval(() => this.sample(), SAMPLE_INTERVAL_MS);
  }

  markSpeechStopped(): void {
    this.pendingFirstAudio = performance.now();
  }

  markUserSpeechStarted(): void {
    if (this.audible) this.pendingInterrupt = performance.now();
    this.pendingFirstAudio = null;
  }

  private sample(): void {
    this.analyser.getFloatTimeDomainData(this.buffer);
    let sum = 0;
    for (const v of this.buffer) sum += v * v;
    const rms = Math.sqrt(sum / this.buffer.length);
    const now = performance.now();

    if (rms >= AUDIBLE_RMS) {
      this.belowSince = null;
      if (!this.audible) {
        this.audible = true;
        this.onAudibleChange(true);
        if (this.pendingFirstAudio !== null) {
          this.onMetric("first_audible_after_speech_stopped", now - this.pendingFirstAudio);
          this.pendingFirstAudio = null;
        }
      }
      return;
    }
    if (!this.audible) return;
    if (this.belowSince === null) this.belowSince = now;
    if (now - this.belowSince >= SILENCE_HOLD_MS) {
      this.audible = false;
      this.onAudibleChange(false);
      if (this.pendingInterrupt !== null) {
        this.onMetric("interruption_to_silence", this.belowSince - this.pendingInterrupt);
        this.pendingInterrupt = null;
      }
      this.belowSince = null;
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    void this.ctx.close().catch(() => undefined);
  }
}
