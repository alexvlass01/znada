'use strict';

// BUG-065. "Some GIFs stop loading at about the second second and stay half-loaded."
// Seen in the real viewer 2026-11-07 on Gelbooru: the still JPEG sample of a GIF went up
// within a second, the "loading full quality" note went away with it, and the picture
// stood still while the moving original was still on its way (22 s for 33.7 MB) — or,
// above the old 30 MB proxy cap, never came at all.
//
// This drives the REAL `renderCore` from renderer/viewer.js in a vm, with the sources and
// `present` stubbed, and records the note (`setHd`) over the whole sequence:
//   - a moving picture: the note stays on while only the still sample is up, and goes
//     away once the original is shown;
//   - a still photo: the note goes away with the sample, as before (no new noise);
//   - a moving picture whose sample is already cached: the note is on as well.
//
// BUG-082. The other half of the same story: when the moving original FAILS, the viewer
// went silent — the still sample stood there with no word and no retry, and on navigation
// a lingering previous frame hid a total failure while the "Loading image…" pill hung
// forever. The checks below drive the same REAL renderCore with failing sources, a stage
// that may hold the previous frame, a sample already cached by prefetch (the revisit
// case), and the real pill timers on a fake clock.
//
// Run: node test/viewer-gif-pending.test.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const viewerSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'viewer.js'), 'utf8')
  .split('\r\n').join('\n');
const motionBadge = require('../renderer/motion-badge.js');

function viewerFn(name) {
  const m = viewerSrc.match(new RegExp(`(async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} must remain an explicit function in viewer.js`);
  return m[0];
}

let passed = 0;
const failures = [];

function makeViewer({ entry, cachedSample = false }) {
  const log = [];
  let releaseFull;
  const fullArrived = new Promise((done) => { releaseFull = done; });
  const shown = [];
  const ctx = {
    VIDEO: null,
    window: { MotionBadge: motionBadge },
    VIEWER: { token: 0, index: 0, items: [entry] },
    STAGE: { front: { getAttribute: () => shown[shown.length - 1] || '' } },
    IMG_CACHE: new Map(cachedSample ? [[0, { sample: 'sample-src' }]] : []),
    renderFirstFrameEnd: null,
    renderFullEnd: null,
    currentEntry: () => entry,
    diagSpan: () => () => {},
    $: () => null,
    t: (k) => k,
    renderActions: () => {},
    stageHasImage: () => shown.length > 0,
    resetZoom: () => {},
    setStageAlt: () => {},
    setHd: (on) => log.push(['hd', !!on]),
    scheduleLoadingPill: () => {},
    clearLoadingTimer: () => {},
    clearStage: () => {},
    setLoadError: () => log.push(['error']),
    prefetchNeighbors: () => {},
    retargetPrefetch: () => {},
    updateBackgroundFromSrc: () => {},
    cacheTier: () => {},
    previewSource: async () => 'thumb-src',
    sampleSource: async () => 'sample-src',
    fullSource: async () => { await fullArrived; return 'full-src'; },
    present: async (src) => { shown.push(src); log.push(['show', src]); return true; },
  };
  vm.createContext(ctx);
  vm.runInContext(`${viewerFn('isVideoEntry')}\n${viewerFn('sampleIsStillStandIn')}\n${viewerFn('renderCore')}\nthis.renderCore = renderCore;`, ctx);
  return { log, run: () => ctx.renderCore(), releaseFull };
}

const tick = () => new Promise((done) => { setImmediate(done); });

// What the note was right after `src` went up.
function noteAfter(log, src) {
  const at = log.findIndex(([kind, value]) => kind === 'show' && value === src);
  assert.ok(at >= 0, `${src} was never shown: ${JSON.stringify(log)}`);
  let note = null;
  for (let i = 0; i < log.length; i++) {
    if (log[i][0] === 'hd') note = log[i][1];
    if (i > at && log[i][0] === 'show') break;
  }
  return note;
}

const GIF = { kind: 'internet', title: 'gif', raw: { provider: 'gelbooru', format: 'gif', animated: true } };
const PHOTO = { kind: 'internet', title: 'photo', raw: { provider: 'gelbooru', format: 'jpg', animated: false } };
const LOCAL_GIF = { kind: 'library', title: 'local gif', path: 'C:\\pics\\anim.gif' };

// BUG-082. Same real renderCore, but the sources can fail, the front layer may still hold
// the PREVIOUS frame, and the pill timers are the real ones on a fake clock. `present`
// keeps the real side effects on success (clear the pill, hide the state line).
// `cachedSample` starts IMG_CACHE with the still sample, as prefetch leaves it for a
// revisited photo: the sample is shown from cache (shown=true, no thumbnail tier).
function makeLoadFailureViewer({ entry, failFull = false, failSample = false, failAll = false, lingeringSrc = '', cachedSample = false }) {
  const log = [];
  const state = { failFull, failSample, failAll };
  const local = entry.kind === 'library' || entry.kind === 'path';
  let stageSrc = lingeringSrc;
  const timers = new Map();
  let nextTimerId = 1;
  const ctx = {
    VIDEO: null,
    window: { MotionBadge: motionBadge },
    VIEWER: { token: 0, index: 0, items: [entry] },
    STAGE: { front: { getAttribute: () => stageSrc }, back: {} },
    IMG_CACHE: new Map(cachedSample ? [[0, { sample: 'sample-src' }]] : []),
    LOADING_PILL_DELAY: 350,
    renderFirstFrameEnd: null,
    renderFullEnd: null,
    currentEntry: () => entry,
    diagSpan: () => () => {},
    $: () => null,
    t: (k) => k,
    renderActions: () => {},
    resetZoom: () => {},
    setStageAlt: () => {},
    setHd: (on) => log.push(['hd', !!on]),
    setState: (message, hidden) => log.push(['state', message || '', !!hidden]),
    clearStage: () => { stageSrc = ''; log.push(['clearStage']); },
    setLoadError: (message, onRetry) => log.push(['error', message, onRetry]),
    prefetchNeighbors: () => {},
    retargetPrefetch: () => {},
    updateBackgroundFromSrc: () => {},
    cacheTier: () => {},
    dropCachedTier: () => {},
    setTimeout: (fn, ms) => { const id = nextTimerId++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    previewSource: async () => (local ? 'file-src' : 'thumb-src'),
    sampleSource: async () => (local ? '' : 'sample-src'),
    fullSource: async () => (local ? 'file-src' : 'full-src'),
    present: async (src) => {
      const fails = state.failAll
        || (state.failFull && src === 'full-src')
        || (state.failSample && src === 'sample-src');
      if (fails) { log.push(['fail', src]); return false; }
      stageSrc = src;
      log.push(['show', src]);
      ctx.clearLoadingTimer();
      ctx.setState('', true);
      return true;
    },
  };
  vm.createContext(ctx);
  vm.runInContext(
    'let loadingTimer = null;\n'
    + `${viewerFn('isVideoEntry')}\n${viewerFn('sampleIsStillStandIn')}\n`
    + `${viewerFn('stageHasImage')}\n${viewerFn('clearLoadingTimer')}\n${viewerFn('scheduleLoadingPill')}\n`
    + `${viewerFn('renderCore')}\nthis.renderCore = renderCore;`, ctx);
  ctx.render = () => ctx.renderCore();
  return {
    log, state,
    run: () => ctx.renderCore(),
    pendingTimers: () => timers.size,
    fireTimers: () => { const due = [...timers.values()]; timers.clear(); for (const timer of due) timer.fn(); },
  };
}

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (err) {
    failures.push({ name, err });
    console.log('  ✗ ' + name + '\n    ' + (err && err.message));
  }
}

(async () => {
  await check('moving picture: the note stays while only the still sample is up', async () => {
    const v = makeViewer({ entry: GIF });
    const done = v.run();
    for (let i = 0; i < 20; i++) await tick();
    assert.strictEqual(noteAfter(v.log, 'sample-src'), true,
      'the original is still loading, and the still sample must not read as the whole picture');
    const last = v.log.filter(([k]) => k === 'hd').pop();
    assert.deepStrictEqual(last, ['hd', true], 'nothing may hide the note before the original');
    v.releaseFull();
    await done;
    assert.strictEqual(noteAfter(v.log, 'full-src'), false, 'the note goes once the original is up');
  });

  await check('still photo: the note goes with the sample, as before', async () => {
    const v = makeViewer({ entry: PHOTO });
    const done = v.run();
    for (let i = 0; i < 20; i++) await tick();
    assert.strictEqual(noteAfter(v.log, 'sample-src'), false);
    v.releaseFull();
    await done;
  });

  await check('moving picture with a cached sample: the note is on too', async () => {
    const v = makeViewer({ entry: GIF, cachedSample: true });
    const done = v.run();
    for (let i = 0; i < 20; i++) await tick();
    assert.strictEqual(noteAfter(v.log, 'sample-src'), true);
    v.releaseFull();
    await done;
    assert.strictEqual(noteAfter(v.log, 'full-src'), false);
  });

  /* ------------------------------------------ BUG-082: a failed load is named ---- */

  await check('BUG-082: a failed GIF original is named, not left as a mute still frame', async () => {
    const v = makeLoadFailureViewer({ entry: GIF, failFull: true });
    await v.run();
    const errors = v.log.filter(([k]) => k === 'error');
    assert.strictEqual(errors.length, 1,
      'the still stand-in is up and the original failed: the viewer must say so');
    assert.strictEqual(errors[0][1], 'viewer.animationLoadFailed');
    assert.strictEqual(typeof errors[0][2], 'function', 'the message must offer a retry');
    assert.ok(v.log.some(([k, s]) => k === 'show' && s === 'sample-src'),
      'the still frame stays on screen');
    assert.ok(!v.log.some(([k]) => k === 'clearStage'),
      'a shown still frame is not an empty stage: do not clear it');
    assert.deepStrictEqual(v.log.filter(([k]) => k === 'hd').pop(), ['hd', false],
      'the loading note goes once the outcome is known');
  });

  await check('BUG-082: a cached sample with a failed original is named too', async () => {
    const v = makeLoadFailureViewer({ entry: GIF, cachedSample: true, failFull: true });
    await v.run();
    const errors = v.log.filter(([k]) => k === 'error');
    assert.strictEqual(errors.length, 1,
      'the cached still stand-in is up and the original failed: the viewer must say so');
    assert.strictEqual(errors[0][1], 'viewer.animationLoadFailed');
    assert.strictEqual(typeof errors[0][2], 'function', 'the message must offer a retry');
    assert.ok(v.log.some(([k, s]) => k === 'show' && s === 'sample-src'),
      'the cached still frame stays on screen');
    assert.ok(!v.log.some(([k]) => k === 'clearStage'),
      'a shown still frame is not an empty stage: do not clear it');
  });

  await check('BUG-082: retry loads the original and ends the failure', async () => {
    const v = makeLoadFailureViewer({ entry: GIF, failFull: true });
    await v.run();
    const error = v.log.find(([k]) => k === 'error');
    assert.ok(error, 'the first failed load must offer a retry');
    v.state.failFull = false;
    error[2]();
    for (let i = 0; i < 20; i++) await tick();
    assert.ok(v.log.some(([k, s]) => k === 'show' && s === 'full-src'),
      'retry must try the original again');
    assert.strictEqual(v.log.filter(([k]) => k === 'error').length, 1,
      'a successful retry must not leave a second error behind');
    assert.strictEqual(v.pendingTimers(), 0, 'no loading pill may outlive the successful retry');
  });

  await check('BUG-082 case 3: the previous frame must not hide a total failure', async () => {
    const v = makeLoadFailureViewer({ entry: GIF, failAll: true, lingeringSrc: 'prev-src' });
    await v.run();
    const errors = v.log.filter(([k]) => k === 'error');
    assert.strictEqual(errors.length, 1,
      'every tier of the new frame failed: the lingering old frame must not mask it');
    assert.strictEqual(errors[0][1], 'viewer.loadError');
    assert.strictEqual(typeof errors[0][2], 'function', 'the message must offer a retry');
    assert.ok(v.log.some(([k]) => k === 'clearStage'),
      'the previous frame belongs to another photo and is cleared');
    assert.strictEqual(v.pendingTimers(), 0, 'the pending loading pill is cancelled');
    v.fireTimers();
    const lastState = v.log.filter(([k]) => k === 'state').pop();
    assert.ok(!lastState || lastState[1] !== 'viewer.loading',
      'the "Loading image…" pill must not hang forever over the error');
  });

  await check('BUG-082 case 3: same for a local GIF on navigation', async () => {
    const v = makeLoadFailureViewer({ entry: LOCAL_GIF, failAll: true, lingeringSrc: 'prev-src' });
    await v.run();
    const errors = v.log.filter(([k]) => k === 'error');
    assert.strictEqual(errors.length, 1, 'a local GIF whose load failed is named too');
    assert.strictEqual(errors[0][1], 'viewer.loadError');
    assert.strictEqual(typeof errors[0][2], 'function');
    assert.strictEqual(v.pendingTimers(), 0);
  });

  await check('BUG-082: a local file whose preview is the original is not a failure', async () => {
    const v = makeLoadFailureViewer({ entry: LOCAL_GIF });
    await v.run();
    assert.strictEqual(v.log.filter(([k, s]) => k === 'show' && s === 'file-src').length, 1,
      'preview==full is shown once, not loaded twice');
    assert.strictEqual(v.log.filter(([k]) => k === 'error').length, 0,
      'nothing failed: the original is already on screen');
  });

  await check('BUG-082: a still photo whose full fails keeps the old silent behaviour', async () => {
    const v = makeLoadFailureViewer({ entry: PHOTO, failFull: true });
    await v.run();
    assert.ok(v.log.some(([k, s]) => k === 'show' && s === 'sample-src'));
    assert.strictEqual(v.log.filter(([k]) => k === 'error').length, 0,
      'the sample already looks like the photo: no new noise for still pictures');
  });

  await check('BUG-082: first open with every tier failed keeps the existing error path', async () => {
    const v = makeLoadFailureViewer({ entry: GIF, failAll: true });
    await v.run();
    const errors = v.log.filter(([k]) => k === 'error');
    assert.strictEqual(errors.length, 1);
    assert.strictEqual(errors[0][1], 'viewer.loadError');
    assert.strictEqual(typeof errors[0][2], 'function');
    assert.ok(v.log.some(([k]) => k === 'clearStage'));
  });

  await check('BUG-082: only the thumbnail up, sample and original failed -> named too', async () => {
    const v = makeLoadFailureViewer({ entry: GIF, failSample: true, failFull: true });
    await v.run();
    const errors = v.log.filter(([k]) => k === 'error');
    assert.strictEqual(errors.length, 1,
      'a moving picture stuck on its thumbnail is the same failed original');
    assert.strictEqual(errors[0][1], 'viewer.animationLoadFailed');
    assert.ok(v.log.some(([k, s]) => k === 'show' && s === 'thumb-src'));
  });

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
})().catch((err) => { console.error(err); process.exitCode = 1; });
