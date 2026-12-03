'use strict';

/*
 * MEDIA-010. How good the open video is for the screen it is watched on.
 *
 * No site Znada reads offers a smaller copy of a video (measured 2026-11-26: Danbooru keeps
 * only the original mp4/webm, 790 Gelbooru video posts had no video sample, Wallhaven has no
 * video). So there is nothing to switch: the viewer always plays the original. What helps the
 * person is the familiar number ("1080p") and, by colour, whether it will look sharp full screen
 * on the monitor that holds the viewer.
 *
 * The picture size comes from the decoder and, until it has spoken, from what the site said
 * about the post. Nothing here reads the network or the disk.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZnadaVideoQuality = factory();
}(typeof window === 'object' ? window : globalThis, function () {
  // The usual names of a picture height, read from the SHORT side: a phone clip of 720x1280
  // is "720p" to anyone who has met the word, not "1280p".
  const TIERS = [[2160, '4K'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, '480p'], [360, '360p']];
  // How far a full-screen showing may stretch the picture before it stops looking sharp.
  // 1080p on 1080p is 1.0; 1080p on 1440p is 1.33 (softer); 720p on 1440p is 2.0 (blurry).
  const SHARP_UP_TO = 1.1, SOFT_UP_TO = 1.6;

  const positive = value => Number.isFinite(Number(value)) && Number(value) > 0;

  // A side close to a usual height (within 8%) takes its name; any other says its own number,
  // so a 1280x632 clip is "632p", not a "480p" that undersells it.
  function tier(width, height) {
    if (!positive(width) || !positive(height)) return '';
    const side = Math.min(Number(width), Number(height));
    let best = null;
    for (const [height, label] of TIERS) {
      const off = Math.abs(side - height) / height;
      if (off <= 0.08 && (!best || off < best.off)) best = { label, off };
    }
    return best ? best.label : `${Math.round(side)}p`;
  }

  // Fitted to the screen as the viewer shows it full screen, how many times larger is the
  // picture drawn than it is? Below 1 it is shrunk, which always looks sharp.
  function stretch(width, height, screen) {
    if (!positive(width) || !positive(height) || !screen || !positive(screen.width) || !positive(screen.height)) return 0;
    return Math.min(screen.width / width, screen.height / height);
  }
  function grade(scale) {
    if (!positive(scale)) return '';
    return scale <= SHARP_UP_TO ? 'sharp' : scale <= SOFT_UP_TO ? 'soft' : 'blurry';
  }
  function fit(width, height, screen) { return grade(stretch(width, height, screen)); }

  // The decoder's size wins: the site's numbers describe the post, the decoder's the bytes it got.
  function size(state = {}, raw = {}) {
    const pick = (a, b) => (positive(a) ? Number(a) : positive(b) ? Number(b) : 0);
    return { width: pick(state.width, raw.width), height: pick(state.height, raw.height) };
  }

  // `screen` is the monitor that holds the viewer, in device pixels.
  function describe({ state, raw, screen } = {}) {
    const { width, height } = size(state, raw);
    const label = tier(width, height);
    return { ready: !!label, label, fit: fit(width, height, screen) };
  }

  return { tier, stretch, grade, fit, size, describe };
}));
