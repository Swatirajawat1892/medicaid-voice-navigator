import type { Locator, Page } from "playwright-core";

type Wait = { timeout?: number };
type Act = (o?: Wait) => Promise<void>;
export function voicePage(page: Page): {
  start: Act; canStart: Act; end: Act; mute: Act; pause: Act; interrupt: Act; repeatQuestion: Act; answerOnScreen: Act; holdToTalk: Act; replaced: Act;
  canEnd(): Promise<boolean>;
  talkButton(): Locator;
  state(): Promise<string | null>;
  audible(): Promise<boolean>;
  said(role?: "user" | "assistant"): Promise<string[]>;
  lastSaid(role?: "user" | "assistant"): Promise<string>;
};
