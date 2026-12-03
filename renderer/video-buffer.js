'use strict';

/*
 * MEDIA-012. The downloaded share of an online video, as the timeline shows it.
 *
 * The decoder reports, about five times a second, the last timestamp it has read ahead
 * (`buffered`), and a stream arrives in bursts. Painting that number directly makes the
 * light part jump in steps. Here the shown share follows it on animation frames along a
 * damped curve: each burst starts the growth quickly and lets it slow down softly, so the
 * bar fills rather than ticks. (The owner chose this motion among five on 2026-11-30.)
 *
 * The rules that are easy to break:
 *  - a file without `buffered` in its report is already whole on disk: the share is 1 at
 *    once, with no animation and no "loading" state;
 *  - the shown share never runs ahead of what the decoder has: it may lag, never lie;
 *  - a drop (a seek outside the cache) is shown at once, never animated backward;
 *  - the soft edge (getFeather) shows while the bar grows and while the file is not whole.
 *    Tying it to the download alone was tried and rejected: a stream is read in bursts with
 *    idle gaps (it blinked), and a fast download finished before the edge was ever seen.
 *    When the whole file is in, it narrows to nothing as the bar reaches the end, so the
 *    end never looks not downloaded.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZnadaVideoBuffer = factory();
}(typeof window === 'object' ? window : globalThis, function createVideoBufferModule() {
  const TAU_S = 0.7;          // time constant: quick start, long soft slowdown
  const MAX_DT_S = 0.1;       // a stalled frame never turns into one big leap
  const EPSILON = 0.0005;     // closer than this is "there"
  // An idle demuxer this close to the end has the whole file: its last timestamp is the last
  // packet read, which sits short of the reported length (seen in the app: about 0.1-0.4 s).
  const END_SLACK_S = 1;
  const END_SLACK_SHARE = 0.02;
  const FEATHER_FADE = 0.12;  // share of the bar over which the edge narrows at the very end

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  /** Create the downloaded-share tracker for one viewer video session. */
  function createBuffer() {
    let online = false, target = 0, shown = 0, loading = false, lastTickAt = null;

    function reset() {
      online = false; target = 0; shown = 0; loading = false; lastTickAt = null;
    }

    /** A decoder report. `buffered` is absent for a file that is already on disk. */
    function report({ buffered, bufferIdle, duration, nowMs }) {
      const dur = Number(duration) || 0;
      if (buffered === undefined || buffered === null) {
        online = false; target = shown = 1; loading = false;
        return;
      }
      online = true;
      const end = Math.max(0, Number(buffered) || 0);
      const whole = !!bufferIdle && dur > 0 && end >= dur - Math.max(END_SLACK_S, dur * END_SLACK_SHARE);
      const next = whole ? 1 : dur > 0 ? clamp(end / dur, 0, 1) : 0;
      // Resting until now: the next frame starts from this moment, not from the last one drawn.
      if (shown >= target && Number.isFinite(nowMs)) lastTickAt = nowMs;
      target = next;
      loading = target < 1;
      if (target < shown) shown = target;
    }

    /** Advance the shown share; returns it. */
    function tick(nowMs) {
      const dt = lastTickAt !== null && Number.isFinite(nowMs) ? clamp((nowMs - lastTickAt) / 1000, 0, MAX_DT_S) : 0;
      if (Number.isFinite(nowMs)) lastTickAt = nowMs;
      if (!online || shown >= target) { shown = Math.min(shown, target); return shown; }
      shown += (target - shown) * (1 - Math.exp(-dt / TAU_S));
      if (target - shown < EPSILON) shown = target;
      return shown;
    }

    return {
      reset,
      report,
      tick,
      getShown: () => shown,
      getTarget: () => target,
      isOnline: () => online,
      isLoading: () => loading,
      // 0..1: how much of the soft edge to show.
      getFeather: () => {
        if (!online) return 0;
        if (loading) return 1;
        return clamp((target - shown) / FEATHER_FADE, 0, 1);
      },
      isActive: () => online && shown < target,
    };
  }

  return { createBuffer };
}));
