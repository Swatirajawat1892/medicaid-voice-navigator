/**
 * Microphone level per detected speech segment (browser only; no audio is
 * stored or sent, only one number per segment). Used by the server's input
 * gate as a DISTANCE heuristic: a voice much quieter than the user's own
 * accepted turns is probably someone else in the room (TV, another person).
 * It is not speaker identification, and browser automatic gain control
 * reduces level differences.
 *
 * Timing: provider VAD events reach the browser ~100-300 ms after the audio;
 * the window is widened at the start and trimmed by the VAD silence window at
 * the end. Approximate by design.
 */
const FRAME_MS = 50;
const HISTORY_MS = 30_000;
const START_LEAD_MS = 500;

export class InputLevelMonitor {
  private readonly ctx: AudioContext;
  private readonly analyser: AnalyserNode;
  private readonly buf: Float32Array<ArrayBuffer>;
  private readonly frames: { t: number; db: number }[] = [];
  private readonly starts = new Map<string, number>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(stream: MediaStream) {
    this.ctx = new AudioContext();
    const source = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    source.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
    this.timer = setInterval(() => this.sample(), FRAME_MS);
  }

  private sample() {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const x of this.buf) sum += x * x;
    const rms = Math.sqrt(sum / this.buf.length);
    const now = performance.now();
    this.frames.push({ t: now, db: rms > 0 ? 20 * Math.log10(rms) : -120 });
    while (this.frames.length && now - this.frames[0]!.t > HISTORY_MS) this.frames.shift();
  }

  segmentStarted(itemId: string) {
    this.starts.set(itemId, performance.now() - START_LEAD_MS);
    if (this.starts.size > 50) this.starts.delete(this.starts.keys().next().value as string);
  }

  /** 90th-percentile frame level (dBFS) of the segment, or null if unknown. */
  segmentStopped(itemId: string, vadSilenceMs: number): number | null {
    const start = this.starts.get(itemId);
    this.starts.delete(itemId);
    if (start === undefined) return null;
    const end = Math.max(start + 200, performance.now() - vadSilenceMs + 200);
    const dbs = this.frames.filter((f) => f.t >= start && f.t <= end).map((f) => f.db).sort((a, b) => a - b);
    if (dbs.length < 3) return null;
    return Math.round(dbs[Math.floor(dbs.length * 0.9)]! * 10) / 10;
  }

  stop() {
    clearInterval(this.timer);
    void this.ctx.close().catch(() => undefined);
  }
}
