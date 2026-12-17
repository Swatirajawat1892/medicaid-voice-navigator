// The life of one paid call, and what a run means in the end. Without a browser, so that it can be tested for free.

/**
 * Whether the voice server's timeline proves that the provider's call is over. The page shows "Start voice" again in any case,
 * also when hanging up failed, so the page proves nothing. `session`: snapshot of /state, or null.
 */
export const callEnded = (session) => {
  const last = (session?.timeline ?? []).filter((e) => ["call_hangup", "call_already_ended", "call_hangup_failed"].includes(e.kind)).at(-1);
  return last !== undefined && last.kind !== "call_hangup_failed";
};

/**
 * hangUp: ends the call. isOver: whether it really is. settle(over): gives back what was reserved, or keeps it if the end is not confirmed.
 * The call is ended once, whoever asks first; everybody who asks gets the same promise and can wait for it.
 */
export function createCall({ minutes, hangUp, isOver, settle, onStop = () => undefined, marginMs = 5_000 }) {
  let started = false, stopped = null, ending = null, timer = null;
  const end = () => {
    if (!started) return Promise.resolve(true);
    ending ??= (async () => {
      clearTimeout(timer);
      try {
        await hangUp();
      } catch {
        // Whether it is over is asked next.
      }
      let over = false;
      try {
        over = Boolean(await isOver());
      } catch {
        // Not known: not over.
      } finally {
        settle(over);
      }
      return over;
    })();
    return ending;
  };
  const halt = (why) => {
    if (stopped !== null || ending) return;
    stopped = why;
    onStop(why);
    void end();
  };
  return {
    start() {
      started = true;
      timer = setTimeout(() => halt(`time limit of ${minutes} minutes`), Math.max(0, minutes * 60_000 - marginMs));
    },
    halt, end,
    /** Why it had to stop, or null. */
    get stopped() { return stopped; },
  };
}

/**
 * Exit code and words for a run. results: [{ ok }]. done: scenarios that were finished (or, in a rehearsal, ready).
 * 2 is what every paid script returns when nothing was started; only a complete rehearsal gets it.
 */
export function outcome({ rehearse, wanted, done, results, crashed = null }) {
  const bad = results.filter((r) => !r.ok).length, complete = done === wanted && wanted > 0;
  if (crashed || bad > 0 || !complete) return { code: 1, text: `${rehearse ? "The rehearsal FAILED" : "FAILED"}: ${done} of ${wanted} scenarios, ${bad} failed checks${crashed ? `, ended by: ${crashed}` : ""}.` };
  if (rehearse) return { code: 2, text: `REHEARSAL: everything up to the call works for ${done} scenarios. Nothing was started at OpenAI.` };
  return results.length > 0 ? { code: 0, text: `PASSED: ${results.length} checks, ${done} calls.` } : { code: 1, text: "FAILED: nothing was checked." };
}
