/**
 * What the person wants from the microphone. The only source for whether sound
 * may leave the browser: nothing else opens or closes it.
 */
export interface Microphone {
  paused: boolean;
  muted: boolean;
  /** Open only while the button is held. */
  hold: boolean;
  pressed: boolean;
  /** Just let go: open for a moment, so that the last sound is not cut off. */
  ending: boolean;
}
export const newMicrophone = (): Microphone => ({ paused: false, muted: false, hold: false, pressed: false, ending: false });
/** Pause wins over everything. */
export const microphoneOpen = (m: Microphone): boolean => !m.paused && (m.hold ? m.pressed || m.ending : !m.muted);
