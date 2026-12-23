// While the assistant speaks, sounds from the microphone are held back until
// they are clearly speech (TASK-003D.2). The provider stops the assistant at
// the first sound its voice detection reports, whatever interrupt_response
// says, so a cough must not reach it at all.
//
// Runs in the browser's audio thread (AudioWorklet). Plain JavaScript without
// imports, so that the same file can be tested in Node. Nothing is recorded:
// the last few seconds are in memory only. This is not speaker recognition:
// a television or another person who talks long enough does get through.

const FRAME_MS = 10;
const WINDOW_MS = 30;
const KEEP_MS = 5000;
/** Counted back from now: how much clearly voiced sound opens the gate. */
const LOOK_BACK_MS = 1200;
// 280 ms (was 380): in the manual call of 2026-12-22 speech over the assistant was held up to 1.4 s and
// often never passed. Coughs, keys and doors are kept out by the voicing test, not by this length.
const VOICED_MS = 280;
/** Sent before the first voiced sound, so that no beginning is cut off. */
const LEAD_MS = 350;
/** Speech that begins this close to the end of the assistant's audio falls into "Is that right?" and is passed on afterwards. */
const CLOSING_MS = 1200;
const CLOSING_VOICED_MS = 60;
/** The provider needs 500 ms of silence to end a turn; after this much the gate returns to live sound. */
const SETTLED_MS = 800;
const MIN_LEVEL = 0.01;

class SpeechGate {
  constructor(rate) {
    this.rate = rate;
    this.size = Math.ceil((KEEP_MS / 1000) * rate);
    this.ring = new Float32Array(this.size);
    this.written = 0;
    this.read = 0;
    this.frame = Math.round((FRAME_MS / 1000) * rate);
    this.window = Math.round((WINDOW_MS / 1000) * rate);
    this.analysed = 0;
    this.floor = 0.003;
    /** Per frame: [position, voiced, loud]. */
    this.frames = [];
    this.speaking = false;
    this.open = true;
    this.forced = false;
    this.heldSince = null;
    this.events = [];
    this.quiet = 0;
    this.noticed = false;
  }
  at(i) {
    return this.ring[i % this.size];
  }
  /** Voiced speech repeats itself 75 to 400 times a second; coughs, keys and doors mostly do not. */
  analyse(end) {
    const n = this.window;
    if (end < n) return { voiced: false, loud: false };
    const step = Math.max(1, Math.floor(this.rate / 8000));
    const x = [];
    for (let i = end - n; i < end; i += step) x.push(this.at(i));
    let energy = 0;
    for (const v of x) energy += v * v;
    const level = Math.sqrt(energy / x.length);
    const loud = level > Math.max(MIN_LEVEL, this.floor * 3);
    if (!loud) {
      this.floor = Math.min(0.02, 0.98 * this.floor + 0.02 * level);
      return { voiced: false, loud };
    }
    const rate = this.rate / step;
    let best = 0;
    for (let lag = Math.floor(rate / 400); lag <= Math.ceil(rate / 75) && lag < x.length - 20; lag++) {
      let sum = 0, a = 0, b = 0;
      for (let i = lag; i < x.length; i++) { sum += x[i] * x[i - lag]; a += x[i] * x[i]; b += x[i - lag] * x[i - lag]; }
      const c = sum / (Math.sqrt(a * b) + 1e-9);
      if (c > best) best = c;
    }
    return { voiced: best > 0.72, loud };
  }
  voicedMs(lookBackMs) {
    const from = this.written - (lookBackMs / 1000) * this.rate;
    return this.frames.filter((f) => f.voiced && f.at >= from).length * FRAME_MS;
  }
  /** Where the sound that is going on began. */
  onset(lookBackMs) {
    const from = this.written - (lookBackMs / 1000) * this.rate;
    const first = this.frames.find((f) => f.voiced && f.at >= from);
    return Math.max(0, this.written - this.size + this.frame, (first ? first.at : this.written) - Math.round((LEAD_MS / 1000) * this.rate));
  }
  setSpeaking(on) {
    if (on === this.speaking) return;
    this.speaking = on;
    if (on) {
      // Somebody who is already talking is not cut off.
      if (this.read === this.written && !this.talking()) this.close();
      return;
    }
    if (this.open) return;
    const answered = this.voicedMs(CLOSING_MS) >= CLOSING_VOICED_MS;
    this.release(answered ? this.onset(CLOSING_MS) : this.written, answered ? "closing_words" : null);
  }
  /** The talk button: everything passes. */
  setForced(on) {
    this.forced = on;
    if (on && !this.open) this.release(this.written, null);
  }
  talking() {
    return this.voicedMs(300) >= 60;
  }
  close() {
    this.open = false;
    this.heldSince = null;
    this.noticed = false;
  }
  release(from, reason) {
    if (this.heldSince !== null && reason === null) this.events.push({ kind: "sound_held", ms: Math.round(((this.written - this.heldSince) / this.rate) * 1000) });
    this.open = true;
    this.read = from;
    this.quiet = 0;
    this.heldSince = null;
    if (reason) this.events.push({ kind: "speech_passed", reason, ms: this.voicedMs(LOOK_BACK_MS), sinceOnsetMs: Math.max(0, Math.round(((this.written - from) / this.rate) * 1000) - LEAD_MS) });
  }
  /** Takes one block from the microphone and fills one block for the connection. */
  process(input, output) {
    for (let i = 0; i < output.length; i++) this.ring[(this.written + i) % this.size] = input ? input[i] : 0;
    const live = this.read === this.written;
    this.written += output.length;
    while (this.analysed + this.frame <= this.written) {
      this.analysed += this.frame;
      this.frames.push({ at: this.analysed, ...this.analyse(this.analysed) });
      if (this.frames.length > KEEP_MS / FRAME_MS) this.frames.shift();
      const last = this.frames.at(-1);
      if (!this.open) {
        if (last.loud && this.heldSince === null) this.heldSince = this.analysed;
        if (!this.noticed && this.voicedMs(300) >= 60) {
          // Perhaps somebody speaks: the page turns the assistant down until it is clear.
          this.noticed = true;
          this.events.push({ kind: "perhaps_speech" });
        }
        // A sound that came and went: forgotten.
        if (this.heldSince !== null && !this.frames.slice(-60).some((f) => f.loud)) {
          this.events.push({ kind: "sound_held", ms: Math.round(((this.analysed - this.heldSince) / this.rate) * 1000) - 600 });
          this.heldSince = null;
          this.noticed = false;
        }
        if (this.forced || this.voicedMs(LOOK_BACK_MS) >= VOICED_MS) this.release(this.onset(LOOK_BACK_MS), "sustained_speech");
      }
    }
    if (!this.open) {
      output.fill(0);
      this.read = this.written;
      return;
    }
    if (live && this.read === this.written - output.length) {
      for (let i = 0; i < output.length; i++) output[i] = input ? input[i] : 0;
      this.read = this.written;
    } else {
      for (let i = 0; i < output.length; i++) output[i] = this.read + i < this.written ? this.at(this.read + i) : 0;
      this.read += output.length;
      let sum = 0;
      for (const v of output) sum += v * v;
      this.quiet = Math.sqrt(sum / output.length) < Math.max(MIN_LEVEL, this.floor * 3) ? this.quiet + output.length : 0;
      // The held words and the pause after them are through: back to live sound.
      if ((this.quiet / this.rate) * 1000 >= SETTLED_MS) this.read = this.written;
    }
    if (this.speaking && !this.forced && this.read === this.written && !this.talking()) this.close();
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor("speech-gate", class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.gate = new SpeechGate(sampleRate);
      this.port.onmessage = ({ data }) => {
        if ("speaking" in data) this.gate.setSpeaking(data.speaking);
        if ("forced" in data) this.gate.setForced(data.forced);
      };
    }
    process(inputs, outputs) {
      const out = outputs[0][0];
      if (!out) return true;
      this.gate.process(inputs[0] && inputs[0][0], out);
      while (this.gate.events.length) this.port.postMessage(this.gate.events.shift());
      return true;
    }
  });
}
if (typeof module !== "undefined") module.exports = { SpeechGate };
