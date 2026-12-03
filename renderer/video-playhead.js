'use strict';

/*
 * MEDIA-013. Smooth playhead tracking between the decoder's 200 ms state reports.
 *
 * The decoder only sends `time-pos` ~5 times per second, which makes the timeline thumb step
 * visibly on short clips. Between reports, `tick(nowMs)` advances the displayed position on
 * animation frames and softly steers any small drift back into sync without ever jerking the
 * playhead backward on normal jitter, pause, seek confirmation, end, or loop restart.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZnadaVideoPlayhead = factory();
}(typeof window === 'object' ? window : globalThis, function createVideoPlayheadModule() {
  const SEEK_HOLD_MS = 1500;
  const SEEK_CONFIRM_TOLERANCE = 0.35;
  const SNAP_THRESHOLD = 0.6;
  const MAX_EXTRAPOLATE_S = 0.35;
  const STALL_WINDOW_MS = 150;
  const STALL_EPSILON = 0.005;
  const CATCHUP_GAIN = 3;
  const BRAKE_GAIN = 4;
  const MAX_RATE = 1.8;
  const MAX_DT_S = 0.25;

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  /** Create a playhead tracker for one viewer video session. */
  function createPlayhead() {
    let position = 0;
    let duration = 0;
    let paused = false;
    let ended = false;
    let seeking = false;
    let seekHold = null;

    let reported = 0;
    let reportedAt = 0;
    let lastTickAt = 0;
    let hasReport = false;
    let stalled = false;

    function reset() {
      position = 0;
      duration = 0;
      paused = false;
      ended = false;
      seeking = false;
      seekHold = null;
      reported = 0;
      reportedAt = 0;
      lastTickAt = 0;
      hasReport = false;
      stalled = false;
    }

    function setSeeking(active, nowMs) {
      seeking = !!active;
      if (!seeking && Number.isFinite(nowMs)) lastTickAt = nowMs;
    }

    function seekTo(value, nowMs) {
      if (!(duration > 0)) return position;
      position = clamp(Number(value) || 0, 0, duration);
      seekHold = { value: position, until: nowMs + SEEK_HOLD_MS };
      lastTickAt = nowMs;
      stalled = false;
      return position;
    }

    // Re-anchor the clock when playback becomes visually live (first frame drawn) so prior
    // loading/buffering latency does not push the playhead forward on frame 1.
    function rebase(nowMs) {
      if (!Number.isFinite(nowMs)) return;
      if (hasReport) reportedAt = nowMs;
      lastTickAt = nowMs;
      stalled = false;
    }

    function report({ time, duration: nextDuration, paused: nextPaused, ended: nextEnded, nowMs }) {
      const prevDuration = duration;
      const prevReported = reported;
      const prevReportedAt = reportedAt;
      const prevHasReport = hasReport;
      const wasPaused = paused;
      const wasEnded = ended;

      duration = Math.max(0, Number(nextDuration) || 0);
      ended = !!nextEnded;
      paused = !!(nextPaused || ended);
      const nextReported = Math.min(duration, ended ? duration : Math.max(0, Number(time) || 0));

      let seekJustConfirmed = false;
      let seekExpired = false;
      if (seekHold) {
        if (Math.abs(nextReported - seekHold.value) < SEEK_CONFIRM_TOLERANCE) {
          seekHold = null;
          seekJustConfirmed = true;
        } else if (nowMs > seekHold.until) {
          seekHold = null;
          seekExpired = true;
        }
      }

      if (seeking || seekHold) return position;

      // Scale loop-wrap detection for ultra-short clips while ignoring sub-frame noise.
      const wrapThreshold = Math.max(0.04, Math.min(0.25, duration * 0.2));
      const loopedBack = prevHasReport && !seekJustConfirmed && !seekExpired
        && nextReported < prevReported - wrapThreshold;
      const durationChanged = prevHasReport && Math.abs(duration - prevDuration) > 0.5;

      if (seekExpired) {
        position = nextReported;
        stalled = false;
      } else if (seekJustConfirmed) {
        // Never jump backward when a seek lands slightly behind the requested mark.
        if (nextReported >= position) position = nextReported;
        stalled = false;
      } else if (!prevHasReport || durationChanged || (wasEnded && !ended) || loopedBack) {
        position = nextReported;
        stalled = false;
      } else if (ended) {
        position = duration;
        stalled = false;
      } else if (paused) {
        // On pause, keep a slightly ahead rAF position rather than jerking backward.
        if (nextReported > position || position - nextReported > SNAP_THRESHOLD) {
          position = nextReported;
        }
        stalled = false;
      } else if (wasPaused) {
        stalled = false;
        if (nextReported - position > SEEK_CONFIRM_TOLERANCE || position - nextReported > SNAP_THRESHOLD) {
          position = nextReported;
        }
      } else {
        // Control commands (volume/loop) reset the worker's report timer, producing back-to-back
        // reports within a few ms where time-pos has not ticked yet; only mark stalled after
        // a normal reporting window passes without progress.
        const sameBurst = (nowMs - prevReportedAt) < STALL_WINDOW_MS && nextReported <= prevReported + STALL_EPSILON;
        if (!sameBurst) stalled = nextReported <= prevReported + STALL_EPSILON;
        if (Math.abs(nextReported - position) > SNAP_THRESHOLD) {
          position = nextReported;
          stalled = false;
        }
      }

      const keepBurstClock = !paused && !ended && prevHasReport && !seekJustConfirmed && !seekExpired
        && !wasPaused && !wasEnded && !loopedBack && !durationChanged
        && (nowMs - prevReportedAt) < STALL_WINDOW_MS && nextReported <= prevReported + STALL_EPSILON;

      reported = nextReported;
      if (!keepBurstClock) reportedAt = nowMs;
      hasReport = true;
      lastTickAt = nowMs;
      position = clamp(position, 0, duration);
      return position;
    }

    function tick(nowMs) {
      if (paused || ended || seeking || seekHold || !(duration > 0) || !hasReport) {
        lastTickAt = nowMs;
        return position;
      }
      const prevTickAt = lastTickAt;
      const dt = clamp((nowMs - prevTickAt) / 1000, 0, MAX_DT_S);
      lastTickAt = nowMs;
      if (!(dt > 0) || stalled) return position;

      const prevSince = clamp((prevTickAt - reportedAt) / 1000, 0, MAX_EXTRAPOLATE_S);
      const nextSince = clamp((nowMs - reportedAt) / 1000, 0, MAX_EXTRAPOLATE_S);
      const targetStep = Math.max(0, nextSince - prevSince);
      const prevTarget = clamp(reported + prevSince, 0, duration);
      const err = prevTarget - position;
      const speed = err >= 0
        ? clamp(1 + err * CATCHUP_GAIN, 1, MAX_RATE)
        : clamp(1 + err * BRAKE_GAIN, 0, 1);
      const step = targetStep > 0 ? speed * targetStep : clamp(err, 0, MAX_RATE * dt);

      position = clamp(position + step, 0, duration);
      return position;
    }

    return {
      reset,
      setSeeking,
      seekTo,
      rebase,
      report,
      tick,
      getPosition: () => position,
      getDuration: () => duration,
      getSeekHold: () => (seekHold ? seekHold.value : null),
      isActive: () => !paused && !ended && !seeking && !seekHold && duration > 0 && hasReport,
    };
  }

  return { createPlayhead };
}));
