import type { VoiceState } from "../voice-state";

/** How the sphere looks and moves in one state. All values are eased towards, so changes are never abrupt. */
export interface OrbScene {
  /** Speed of the orbits. 0: still. */
  flow: number;
  /** Slow breathing of the surface. */
  swell: number;
  /** Ripples along the lines, like a voice. */
  ripple: number;
  /** 0: orbits in every direction. 1: all in one turning ring. */
  align: number;
  /** 1: the two halves have moved apart. */
  part: number;
  /** 1: the lines are broken. */
  broken: number;
  size: number;
  light: number;
  /** Colors of the dim and the bright parts of a line. */
  from: string;
  to: string;
}
const scene = (from: string, to: string, o: Partial<OrbScene>): OrbScene => ({ flow: 0.5, swell: 0.12, ripple: 0, align: 0, part: 0, broken: 0, size: 1, light: 1, from, to, ...o });

const BLUE = ["#4f7fe6", "#c5e4ff"] as const;
const GREY = ["#66758f", "#aab7cc"] as const;

export const orbScenes: Record<VoiceState, OrbScene> = {
  ready: scene(...BLUE, { flow: 0.4, swell: 0.16 }),
  connecting: scene("#4f7fe6", "#a9c8ff", { flow: 1.5, align: 0.7, size: 0.92, light: 0.8 }),
  microphone: scene("#b98a4a", "#ffe3b3", { flow: 0.5, align: 0.35, size: 0.94 }),
  listening: scene(...BLUE, { flow: 0.6, ripple: 0.12 }),
  hearing: scene("#6a9cff", "#eaf5ff", { flow: 1.1, swell: 0.16, ripple: 1, size: 1.05, light: 1.2 }),
  processing: scene("#7f6ce4", "#dcd3ff", { flow: 2, swell: 0.05, align: 1, size: 0.94 }),
  speaking: scene("#35ab9b", "#cbfff1", { flow: 0.9, swell: 0.16, ripple: 0.6, size: 1.02, light: 1.1 }),
  confirming: scene("#c08d43", "#ffe8bf", { flow: 0.3, swell: 0.05, size: 0.94 }),
  interrupted: scene("#c9785a", "#ffd9c4", { flow: 0.35, part: 1, size: 0.94 }),
  paused: scene(...GREY, { flow: 0, swell: 0.06, size: 0.88, light: 0.5 }),
  muted: scene(...GREY, { flow: 0.14, swell: 0.06, size: 0.9, light: 0.5 }),
  reconnecting: scene("#b3665f", "#f5bdb5", { flow: 0.5, broken: 0.8, size: 0.96 }),
  disconnected: scene("#b3665f", "#f5bdb5", { flow: 0.1, broken: 1, size: 0.94, light: 0.9 }),
  ended: scene(...GREY, { flow: 0.1, size: 0.9, light: 0.55 }),
};
