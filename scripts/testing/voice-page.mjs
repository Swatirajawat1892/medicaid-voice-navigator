// How a script uses the voice part of /application. The only place that knows its test IDs, so wording and layout can change
// without breaking a live test. Starts nothing by itself. The free UI walkthrough uses every function here with a mocked provider.

/** page: a Playwright page. Only what can be seen is used: the same control can also exist in a view that is hidden. */
export function voicePage(page) {
  const seen = (id) => page.locator(`[data-testid="${id}"]:visible`).first();
  const lines = (role) => page.locator(`[data-testid="voice-line"]${role ? `[data-role="${role}"]` : ""}`);
  return {
    /** Also "Start voice again" and "Try voice again". */
    start: (o) => seen("voice-start").click(o),
    canStart: (o) => seen("voice-start").waitFor(o),
    end: (o) => seen("voice-end").click(o),
    canEnd: async () => (await seen("voice-end").count()) > 0,
    mute: (o) => seen("voice-mute").click(o),
    /** Pauses, or goes on. */
    pause: (o) => seen("voice-pause").click(o),
    interrupt: (o) => seen("voice-interrupt").click(o),
    repeatQuestion: (o) => seen("voice-repeat").click(o),
    /** Opens the current question for typing: on the form, if it can be seen. */
    answerOnScreen: (o) => seen("voice-type").click(o),
    /** Turns holding a button to talk on or off. */
    holdToTalk: (o) => seen("voice-hold-mode").click(o),
    talkButton: () => seen("voice-talk"),
    /** One of the states in src/components/voice/voice-state.ts. */
    state: () => page.locator('[data-testid="voice-panel"]').getAttribute("data-state").catch(() => null),
    /** The assistant can be heard now. Independent of the state, which changes as soon as the person speaks or presses. */
    audible: async () => (await page.locator('[data-testid="voice-panel"]').getAttribute("data-audible", { timeout: 1000 }).catch(() => null)) === "true",
    /** Voice was started somewhere else, so it ended here. */
    replaced: (o) => seen("voice-replaced").waitFor(o),
    /** role: "user" or "assistant". The transcript is folded, so this reads the text and not what can be seen. */
    said: (role) => lines(role).locator('[data-testid="voice-line-text"]').allTextContents(),
    lastSaid: async (role) => (await lines(role).locator('[data-testid="voice-line-text"]').allTextContents().catch(() => [])).at(-1) ?? "",
  };
}
