'use strict';

/*
 * MEDIA-010. The quality of the open video, as the owner chose it (2026-11-26): a dot on the
 * cog whose colour says how sharp the video will look full screen on the monitor that holds the
 * viewer (green sharp, orange softer, red blurry), and the cog's menu ending in a quiet row
 * "Quality  1080p ●". Facts and grading: renderer/video-quality.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.ZnadaViewerVideoQuality = factory;
}(typeof window === 'object' ? window : globalThis, function createVideoQualityView({ window, document, t, entry, model }) {
  const Model = model || window.ZnadaVideoQuality;
  // The window may be dragged to another monitor; the screen it is on is read now and then.
  const SCREEN_EVERY_MS = 2000;

  let host = null;          // { gear }
  let info = null, raw = {}, state = {}, badge = null, lastKey = '', timer = null;

  function element(tag, className, text) {
    const node = document.createElement(tag); node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  // The monitor that holds the viewer, in device pixels.
  function screen() {
    const ratio = window.devicePixelRatio || 1;
    return { width: Math.round((window.screen?.width || 0) * ratio), height: Math.round((window.screen?.height || 0) * ratio) };
  }

  function paint() {
    if (badge) { badge.remove(); badge = null; }
    if (!host || !info?.ready) return;
    badge = element('span', 'vq-badge'); badge.dataset.fit = info.fit || '';
    host.gear.append(badge);
  }
  function recompute() {
    if (!host) return;
    info = Model.describe({ state, raw, screen: screen() });
    const key = `${info.label}|${info.fit}`;
    if (key !== lastKey) { lastKey = key; paint(); }
  }

  // The cog's menu is built on every opening; the quality is its last row, a fact, not a button.
  function menu(box) {
    if (!info?.ready) return;
    const row = element('div', 'vq-row');
    row.setAttribute('role', 'menuitem'); row.setAttribute('aria-disabled', 'true');
    const value = element('span', 'vq-value', info.label);
    const dot = element('span', 'vq-dot'); dot.dataset.fit = info.fit || '';
    value.append(dot);
    row.append(element('span', 'vq-name', t('video.quality')), value);
    box.append(element('div', 'lib-popup-sep'), row);
  }

  return {
    attach(next) {
      host = next; info = null; lastKey = ''; state = {}; raw = entry()?.raw || {};
      recompute();
      window.clearInterval(timer); timer = window.setInterval(recompute, SCREEN_EVERY_MS);
    },
    detach() {
      if (badge) { badge.remove(); badge = null; }
      host = null; info = null; lastKey = '';
      window.clearInterval(timer); timer = null;
    },
    update(next) {
      if (!host) return;
      state = { ...state, ...next };
      recompute();
    },
    menu,
  };
}));
