'use strict';

/*
 * MEDIA-011. Whether the open clip repeats. A short clip repeats on its own, the way Telegram,
 * X and Reddit play them: many videos from «Онлайн» last a few seconds, and stopping on the
 * last frame of a three-second loop reads as "broken", not as "finished".
 *
 * Three inputs, in this order of weight:
 *  - choice: what the person set for THIS clip from the switch while it was short
 *    (true/false), or null. It dies with the clip and is never stored;
 *  - the clip's length: shorter than SHORT_CLIP_SECONDS repeats by default;
 *  - saved: the person's own "Loop" switch (MEDIA-009), the rule for every longer clip.
 *
 * An unknown length (0, the decoder has not said yet) counts as long: until the decoder
 * reports, the window keeps the person's saved choice and does not guess.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZnadaVideoLoop = factory();
}(typeof window === 'object' ? window : globalThis, function () {
  // Half a minute: booru and Wallhaven-style clips are mostly a few seconds to ~20 s, while
  // a clip past half a minute is something one sits and watches, where pausing at the end
  // (the MEDIA-009 default) is the expected behaviour.
  const SHORT_CLIP_SECONDS = 30;

  function isShort(duration) {
    const seconds = Number(duration);
    return Number.isFinite(seconds) && seconds > 0 && seconds < SHORT_CLIP_SECONDS;
  }
  function shouldLoop({ duration, saved, choice = null }) {
    if (typeof choice === 'boolean') return choice;
    return isShort(duration) || saved === true;
  }
  return { SHORT_CLIP_SECONDS, isShort, shouldLoop };
}));
