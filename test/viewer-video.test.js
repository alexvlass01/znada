'use strict';

const assert = require('assert/strict');
const create = require('../renderer/viewer-video');
const flush = () => new Promise(resolve => { setImmediate(resolve); });

// A DOM just big enough for the player, with a clock and timers the test drives itself:
// "the panel hides after a pause" and "a late report must not move the handle back" are
// statements about time, and real timers would make them slow and flaky.
function harness({ saved, savedLoop, quality = false, screen = { width: 1920, height: 1080 } } = {}) {
  const requests = [], first = [], errors = [], timers = new Map(), docEvents = {}, winEvents = {}, store = new Map();
  let clock = 1000, timerId = 0, onState, popup = null;
  if (saved) store.set('znada.viewer.videoSound', JSON.stringify(saved));
  if (savedLoop != null) store.set('znada.viewer.videoLoop', savedLoop);
  class Node {
    constructor(tag) {
      this.tag = tag; this.children = []; this.events = {}; this.attrs = {}; this.dataset = {}; this.hidden = false; this.className = '';
      const classes = this.classes = new Set(), vars = this.vars = {};
      this.classList = { add: (...names) => names.forEach(name => classes.add(name)), remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name),
        toggle: (name, on = !classes.has(name)) => { if (on) classes.add(name); else classes.delete(name); return on; } };
      this.style = { setProperty: (key, value) => { vars[key] = value; } };
    }
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
    prepend(child) { child.parent = this; this.children.unshift(child); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
    setAttribute(key, value) { this.attrs[key] = value; }
    addEventListener(key, callback) { this.events[key] = callback; }
    getBoundingClientRect() {
      // The cog ends short of the panel's right edge, as the fullscreen button sits past it.
      if (this.className.split(' ').includes('video-gear')) return { left: 442, width: 38, right: 480, top: 0 };
      return { left: 100, width: 414, right: 514, top: 0 }; // 400px of travel + the 14px handle
    }
    get offsetWidth() { return this.className === 'video-tip' ? 60 : 0; }
    getContext() { return { drawImage: frame => { if (frame.broken) throw new Error('lost'); this.drawn = frame; } }; }
    // Only what the player asks: "is this inside the panel / a text field".
    closest(selector) {
      for (let node = this; node; node = node.parent) {
        if (selector.split(',').some(part => node.className.split(' ').includes(part.trim().replace(/^\./, '')) || node.tag === part.trim())) return node;
      }
      return null;
    }
    find(name) {
      for (const child of this.children) { if (child.className.split(' ').includes(name)) return child; const deep = child.find(name); if (deep) return deep; }
      return null;
    }
  }
  const root = new Node('root'), stage = new Node('stage'), html = new Node('html');
  const document = { createElement: tag => new Node(tag), activeElement: null, documentElement: html,
    querySelector: key => key === '#viewerRoot' ? root : key === '#viewerStage' ? stage : key === '.lib-popup' ? popup : null,
    addEventListener: (key, callback) => { docEvents[key] = callback; } };
  const intervals = new Set(), rafs = new Map();
  let rafId = 0;
  const window = { addEventListener: (key, callback) => { winEvents[key] = callback; }, screen, devicePixelRatio: 1,
    setInterval: fn => { intervals.add(fn); return fn; }, clearInterval: fn => { intervals.delete(fn); },
    requestAnimationFrame: fn => { const id = ++rafId; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => { rafs.delete(id); },
    localStorage: { getItem: key => store.has(key) ? store.get(key) : null, setItem: (key, value) => { store.set(key, value); } } };
  const api = { videoCommand: request => { requests.push(request); return Promise.resolve({ ok: true }); }, onVideoState: cb => { onState = cb; } };
  // MEDIA-010: the real quality view and model, as viewer.js wires them.
  const view = quality ? require('../renderer/viewer-video-quality')({ window, document, t: key => key,
    entry: () => ({ raw: {} }), model: require('../renderer/video-quality') }) : null;
  const player = create({ window, document, api, t: key => key, quality: view, onFirstFrame: (width, height) => first.push([width, height]), onError: () => errors.push(1),
    now: () => clock, setTimer: (fn, ms) => { timers.set(++timerId, { fn, at: clock + ms }); return timerId; }, clearTimer: id => { timers.delete(id); } });
  function frame(generation, broken = false) {
    const f = { closes: 0, broken, close() { this.closes++; } };
    winEvents.message({ source: window, data: { type: 'znada-video-frame', info: { generation, width: 640, height: 360 }, frame: f } }); return f;
  }
  // Move the clock and run every timer that came due, in order.
  function advance(ms) {
    const end = clock + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); clock = due[1].at; due[1].fn();
    }
    clock = end;
  }
  // Step one animation frame (defaults to 16 ms) if scheduled.
  function stepFrame(ms = 16) {
    advance(ms);
    const pending = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of pending) fn(clock);
  }
  const parts = () => ({ controls: root.find('media-video-controls'), play: root.find('video-play'), seek: root.find('video-seek'), tip: root.find('video-tip'),
    time: root.find('video-time'), gear: root.find('video-gear'), mute: root.find('video-mute'), volume: root.find('video-volume'), sound: root.find('video-sound'),
    flash: root.find('video-flash'), guard: root.find('video-guard'), canvas: stage.children[0] });
  const key = (code, extra = {}) => { const event = { code, target: root, prevented: false, preventDefault() { this.prevented = true; }, ...extra }; return [player.key(event), event]; };
  return { intervals, rafs, stepFrame, player, document, root, stage, requests, first, errors, frame, advance, parts, key, store, docEvents,
    state: s => onState(s), last: () => requests.at(-1), sent: action => requests.filter(r => r.action === action),
    idle: () => root.classList.contains('video-idle'), setPopup: node => { popup = node; } };
}
const playing = (h, extra = {}) => h.state({ type: 'state', generation: 1, time: 10, duration: 60, paused: false, volume: 100, ...extra });

(async () => {
  // --- the original contract: open, frames, clock, end, stale, error, close -------------------
  {
    const h = harness(); h.player.show(4, 1); await flush();
    assert.deepEqual(h.requests[0], { action: 'open', index: 4, generation: 1 });
    assert.equal(h.requests.length, 1, 'full volume is the decoder default: nothing more to ask');
    assert.equal(h.frame(1).closes, 1); assert.deepEqual(h.first, [[640, 360]]);
    assert.equal(h.frame(1).closes, 1); assert.equal(h.first.length, 1);
    const p = h.parts();
    assert.ok(h.root.classList.contains('has-video')); assert.ok(p.guard && p.flash, 'guard strip and centre feedback exist');
    // Until the decoder reports, nothing in the panel can be pressed; its first report unlocks it.
    assert.deepEqual([p.play.disabled, p.mute.disabled, p.volume.disabled, p.seek.disabled, p.gear.disabled], [true, true, true, true, true]);
    assert.equal(h.player.looping(), false, 'looping starts off');
    assert.deepEqual(h.root.find('video-row').children.map(node => node.className.split(' ').pop()),
      ['video-play', 'video-sound', 'video-time', 'video-gear'], 'looping is behind the settings cog, not a button of its own');
    h.state({ type: 'state', generation: 1, time: 3725, duration: 3725 * 2, paused: true, volume: 100 });
    assert.equal(p.time.textContent, '1:02:05 / 2:04:10', 'an hour and more is h:mm:ss');
    h.state({ type: 'state', generation: 1, time: 3.4, duration: 60, paused: true, volume: 100 });
    assert.deepEqual([p.play.disabled, p.mute.disabled, p.volume.disabled, p.seek.disabled, p.gear.disabled], [false, false, false, false, false]);
    assert.equal(p.play.attrs['data-state'], 'paused'); assert.equal(p.play.title, 'video.play'); assert.equal(p.time.textContent, '0:03 / 1:00');
    assert.equal(p.seek.vars['--p'], (3.4 / 60).toFixed(4), 'the fill follows the position');
    p.play.events.click(); await flush(); assert.equal(h.last().action, 'pause');
    h.state({ type: 'state', generation: 1, time: 50, duration: 60, paused: false, volume: 30 });
    assert.equal(p.play.attrs['data-state'], 'playing'); assert.equal(p.seek.value, '50');
    assert.equal(p.volume.value, '30'); assert.equal(p.mute.attrs['data-level'], 'low');
    p.mute.events.click(); await flush(); assert.deepEqual(h.last(), { action: 'volume', generation: 1, value: 0 });
    assert.equal(p.mute.attrs['data-level'], 'off'); assert.equal(p.mute.title, 'video.unmute');
    h.state({ type: 'state', generation: 1, time: 59.967, duration: 60, ended: true, volume: 0 });
    assert.equal(p.time.textContent, '1:00 / 1:00'); assert.equal(p.play.attrs['data-state'], 'ended', 'the end offers a replay');
    assert.equal(p.seek.value, '60'); assert.equal(h.sent('open').length, 1, 'end never auto-advances');
    p.mute.events.click(); await flush(); assert.equal(h.last().value, 30, 'unmute returns to the level before the mute');
    h.player.zoom({ x: 12, y: 5, scale: 2 }); assert.match(p.canvas.style.transform, /scale\(2\)/);
    h.player.stop(1); h.player.show(5, 2); await flush();
    assert.deepEqual(h.last(), { action: 'volume', generation: 2, value: 30 }, 'the level carries over to the next video');
    assert.equal(h.frame(1).closes, 1, 'late old frames must close without showing');
    assert.equal(h.first.length, 1); h.frame(2); assert.equal(h.first.length, 2);
    h.state({ type: 'error', generation: 1 }); assert.equal(h.errors.length, 0);
    h.state({ type: 'error', generation: 2 }); assert.equal(h.errors.length, 1);
    assert.equal(h.frame(2).closes, 1); assert.equal(h.parts().canvas.hidden, true);
    assert.equal(h.parts().controls.hidden, true); assert.ok(!h.root.classList.contains('has-video'), 'a failed video leaves the photo look');
    await h.player.external(); assert.deepEqual(h.last(), { action: 'external', generation: 2 });
    h.player.stop(2); h.player.show(0, 3); const broken = h.frame(3, true);
    assert.equal(broken.closes, 1); assert.equal(h.errors.length, 2);
    assert.equal(h.last().action, 'abort', 'canvas failure must stop sound/decoding');
    h.player.stop(4); assert.equal(h.stage.children.length, 0); assert.equal(h.root.children.length, 0);
    assert.ok(!h.root.classList.contains('has-video') && !h.idle());
    assert.deepEqual(h.last(), { action: 'stop', generation: 4 });
  }

  // --- seeking: live while dragging, never faster than the decoder, never jumping back ---------
  {
    const h = harness(); h.player.show(0, 1); await flush(); h.frame(1); playing(h);
    const p = h.parts();
    p.seek.events.pointerdown();
    p.seek.value = '20'; p.seek.events.input(); await flush();
    assert.deepEqual(h.last(), { action: 'seek', generation: 1, value: 20 }, 'the first move seeks at once');
    assert.ok(p.tip.classes.has('on')); assert.equal(p.tip.textContent, '0:20');
    assert.equal(p.tip.style.left, `${7 + (20 / 60) * 400}px`, 'the label sits over the handle');
    h.advance(30); p.seek.value = '25'; p.seek.events.input();
    h.advance(30); p.seek.value = '30'; p.seek.events.input(); await flush();
    assert.equal(h.sent('seek').length, 1, 'moves inside the gap wait');
    playing(h, { time: 10.4 });
    assert.equal(p.seek.value, '30', 'a report must not pull the handle from under the pointer');
    h.advance(120); await flush();
    assert.equal(h.sent('seek').length, 2); assert.equal(h.last().value, 30, 'the waiting move goes out with the LATEST position');
    p.seek.value = '42.5'; p.seek.events.input(); p.seek.events.pointerup(); p.seek.events.change(); await flush();
    assert.equal(h.last().value, 42.5, 'release always sends the final position');
    assert.ok(!p.tip.classes.has('on'));
    const seeks = h.sent('seek').length; h.advance(500); await flush();
    assert.equal(h.sent('seek').length, seeks, 'no stray seek after release');
    playing(h, { time: 20.2 });
    assert.equal(p.seek.value, '42.5', 'a report older than the seek is ignored'); assert.equal(p.time.textContent, '0:42 / 1:00');
    playing(h, { time: 42.6 });
    assert.equal(p.seek.value, '42.6', 'the decoder caught up: its position is the truth again');
    // A decoder that never confirms must not freeze the timeline.
    p.seek.value = '5'; p.seek.events.input(); p.seek.events.change();
    h.advance(1600); playing(h, { time: 33 });
    assert.equal(p.seek.value, '33');
    // Pointer over the timeline: time under the pointer, without seeking.
    const before = h.requests.length;
    p.seek.events.pointermove({ clientX: 100 + 7 + 100 });
    assert.equal(p.tip.textContent, '0:15'); assert.equal(p.seek.vars['--h'], '0.2500'); assert.equal(h.requests.length, before);
    p.seek.events.pointerleave(); assert.ok(!p.tip.classes.has('on')); assert.equal(p.seek.vars['--h'], '0');
    // At the ends the label stops at the window edge instead of running off it.
    p.seek.events.pointermove({ clientX: 100 + 414 }); assert.equal(p.tip.textContent, '1:00'); assert.equal(p.tip.style.left, `${414 - 18}px`);
    p.seek.events.pointermove({ clientX: 100 }); assert.equal(p.tip.textContent, '0:00'); assert.equal(p.tip.style.left, '18px');
    p.seek.events.pointerleave();
    // A focused timeline steps by seconds and keeps the key from the viewer (no file change).
    const pressed = { key: 'ArrowRight', stops: 0, prevented: 0, preventDefault() { this.prevented++; }, stopPropagation() { this.stops++; } };
    p.seek.events.keydown(pressed); await flush();
    assert.equal(h.last().value, 38); assert.deepEqual([pressed.prevented, pressed.stops], [1, 1]);
    const tab = { key: 'Tab', preventDefault() { throw new Error('Tab must stay free'); }, stopPropagation() {} };
    p.seek.events.keydown(tab);
  }

  // --- keyboard and presses on the picture ------------------------------------------------------
  {
    const h = harness(); h.player.show(0, 1); await flush();
    assert.equal(h.key('Space')[0], false, 'no keys before the first frame');
    h.frame(1); playing(h);
    const p = h.parts();
    const [handled, event] = h.key('Space'); await flush();
    assert.ok(handled && event.prevented); assert.equal(h.last().action, 'pause');
    assert.equal(p.flash.attrs['data-icon'], 'pause'); assert.ok(p.flash.classes.has('on'), 'the frame answers a key press');
    assert.equal(h.key('KeyK')[0], true);
    assert.equal(h.key('ArrowLeft')[0], false, 'plain arrows stay with the viewer: previous/next file');
    assert.equal(h.key('ArrowRight')[0], false);
    h.key('ArrowRight', { shiftKey: true }); await flush(); assert.deepEqual(h.last(), { action: 'seek', generation: 1, value: 15 });
    h.key('ArrowRight', { shiftKey: true }); await flush(); assert.equal(h.last().value, 20, 'repeated steps add up before the decoder answers');
    h.key('KeyJ'); await flush(); assert.equal(h.last().value, 10);
    h.key('KeyL'); h.key('KeyL'); await flush(); assert.equal(h.last().value, 30);
    h.key('Digit5'); await flush(); assert.equal(h.last().value, 30); h.key('Digit9'); await flush(); assert.equal(h.last().value, 54);
    h.key('KeyL'); await flush(); assert.equal(h.last().value, 60, 'never past the end');
    h.key('Home'); await flush(); assert.equal(h.last().value, 0);
    h.key('ArrowDown'); await flush(); assert.deepEqual(h.last(), { action: 'volume', generation: 1, value: 95 });
    h.key('ArrowUp'); h.key('ArrowUp'); await flush(); assert.equal(h.last().value, 100, 'never above full');
    h.key('KeyM'); await flush(); assert.equal(h.last().value, 0); h.key('KeyM'); await flush(); assert.equal(h.last().value, 100);
    const count = h.requests.length;
    assert.equal(h.key('KeyM', { ctrlKey: true })[0], false); assert.equal(h.key('Space', { target: p.play })[0], false, 'a focused button presses itself');
    assert.equal(h.key('Digit5', { target: p.seek })[0], false); assert.equal(h.key('KeyX')[0], false);
    h.setPopup(h.root); assert.equal(h.key('Space')[0], false, 'an open menu owns the keyboard'); h.setPopup(null);
    assert.equal(h.requests.length, count);
    // The picture is play/pause; anything else is the viewer's business (close / fit).
    assert.equal(h.player.click(h.root), false); assert.equal(h.player.click(p.guard), false); assert.equal(h.player.owns(p.canvas), true);
    assert.equal(h.requests.length, count);
    playing(h, { paused: true });
    assert.equal(h.player.click(p.canvas), true); await flush();
    assert.equal(h.last().action, 'pause'); assert.equal(p.flash.attrs['data-icon'], 'play', 'the feedback shows what the press did');
    h.state({ type: 'error', generation: 1 }); assert.equal(h.player.click(p.canvas), false); assert.equal(h.key('Space')[0], false);
  }

  // --- the panel leaves only while the video plays and nobody uses it ---------------------------
  {
    const h = harness(); h.player.show(0, 1); await flush();
    const p = h.parts(), move = (x, target = h.root) => h.docEvents.pointermove({ type: 'pointermove', clientX: x, clientY: 5, target });
    h.advance(10000); assert.ok(!h.idle(), 'nothing hides while the video is still opening');
    h.frame(1); playing(h);
    h.advance(2500); assert.ok(!h.idle()); h.advance(200); assert.ok(h.idle(), 'playing and untouched: the panel leaves');
    move(40); assert.ok(!h.idle(), 'a movement brings it back');
    h.advance(2700); assert.ok(h.idle());
    move(40); assert.ok(h.idle(), 'the same point again is not a movement (Chromium repeats it after layout)');
    move(41, p.play); h.advance(9000); assert.ok(!h.idle(), 'the pointer rests on the panel: it stays');
    move(42); h.advance(2700); assert.ok(h.idle());
    playing(h, { paused: true }); assert.ok(!h.idle(), 'pause shows the panel');
    h.advance(60000); assert.ok(!h.idle(), 'and it stays while paused');
    playing(h); h.advance(2700); assert.ok(h.idle(), 'playing again hides it again');
    h.docEvents.keydown({}); assert.ok(!h.idle(), 'a key press shows it');
    h.setPopup(h.root); h.advance(9000); assert.ok(!h.idle(), 'an open menu keeps everything visible'); h.setPopup(null);
    h.document.activeElement = p.volume; h.advance(9000); assert.ok(!h.idle(), 'keyboard focus in the panel keeps it visible');
    h.document.activeElement = null; h.advance(2700); assert.ok(h.idle());
    move(43); p.seek.events.pointerdown(); move(44); h.advance(9000); assert.ok(!h.idle(), 'never while the timeline is being dragged');
    p.seek.events.pointerup(); h.advance(2700); assert.ok(h.idle());
    h.player.stop(1); assert.ok(!h.idle(), 'a photo after the video must not inherit a hidden panel');
    h.advance(60000); assert.ok(!h.idle());
  }

  // --- the sound level is remembered, and asked for before the first sound -----------------------
  {
    const h = harness(); h.player.show(0, 1); await flush(); h.frame(1); playing(h);
    const p = h.parts();
    p.volume.value = '35'; p.volume.events.input(); await flush();
    assert.deepEqual(h.last(), { action: 'volume', generation: 1, value: 35 }); assert.equal(p.volume.vars['--p'], '0.35');
    playing(h, { volume: 100 });
    assert.equal(p.volume.value, '35', 'a report older than the request must not move the level back');
    playing(h, { volume: 35 }); playing(h, { volume: 60 });
    assert.equal(p.volume.value, '60', 'once confirmed, the decoder is the truth again');
    let wheel = 0; p.sound.events.wheel({ deltaY: -100, preventDefault() { wheel++; } }); await flush();
    assert.equal(h.last().value, 65); assert.equal(wheel, 1, 'the wheel over the sound control changes the level, not the zoom');
    p.mute.events.click();
    assert.deepEqual(JSON.parse(h.store.get('znada.viewer.videoSound')), { level: 65, muted: true });
  }
  {
    const h = harness({ saved: { level: 40, muted: false } }); h.player.show(0, 1); await flush();
    assert.deepEqual(h.last(), { action: 'volume', generation: 1, value: 40 }, 'asked right after open, before the first sound');
    const p = h.parts(); assert.equal(p.volume.value, '40');
    h.frame(1); playing(h, { volume: 100 });
    assert.equal(p.volume.value, '40'); assert.equal(h.sent('volume').length, 1, 'no second request inside the retry window');
    h.advance(500); playing(h, { volume: 100 }); await flush();
    assert.equal(h.sent('volume').length, 2, 'a request the decoder was not ready to hear is repeated');
    playing(h, { volume: 40 }); h.advance(500); playing(h, { volume: 40 });
    assert.equal(h.sent('volume').length, 2, 'and not repeated once it landed');
    h.player.stop(1); h.player.show(1, 2); await flush();
    assert.deepEqual(h.last(), { action: 'volume', generation: 2, value: 40 }, 'the next video in the same viewer keeps the level');
  }
  {
    const h = harness({ saved: { level: 70, muted: true } }); h.player.show(0, 1); await flush();
    assert.equal(h.last().value, 0); assert.equal(h.parts().mute.attrs['data-level'], 'off');
    h.parts().mute.events.click(); await flush(); assert.equal(h.last().value, 70);
  }
  {
    const h = harness({ saved: { level: 'loud' } }); h.player.show(0, 1); await flush();
    assert.equal(h.requests.length, 1, 'unreadable storage means the default: with sound, full level');
  }

  // --- looping is off until the person asks, then it follows them across clips ----------------
  {
    const h = harness(); h.player.show(0, 1); await flush(); h.frame(1); playing(h);
    const p = h.parts();
    assert.equal(h.sent('loop').length, 0, 'the decoder already starts without looping');
    const before = h.requests.length;
    h.state({ type: 'state', generation: 1, time: 59.9, duration: 60, ended: true, volume: 100, loop: false });
    assert.equal(h.requests.length, before, 'an ending clip does not restart while looping is off');
    assert.equal(p.play.attrs['data-state'], 'ended');
    h.player.toggleLoop(); await flush();
    assert.deepEqual(h.last(), { action: 'loop', generation: 1, value: true });
    assert.equal(h.player.looping(), true); assert.equal(h.store.get('znada.viewer.videoLoop'), '1');
    playing(h, { loop: false }); assert.equal(h.sent('loop').length, 1, 'no second request inside the retry window');
    h.advance(500); playing(h, { loop: false }); await flush();
    assert.equal(h.sent('loop').length, 2, 'a request the decoder was not ready to hear is repeated');
    playing(h, { loop: true, time: 1, paused: false, ended: false });
    h.advance(500); playing(h, { loop: true });
    assert.equal(h.sent('loop').length, 2, 'and not repeated once it landed');
    assert.equal(h.player.looping(), true, 'a later report does not turn looping off');
    h.player.toggleLoop(); await flush();
    assert.deepEqual(h.last(), { action: 'loop', generation: 1, value: false });
    assert.equal(h.store.get('znada.viewer.videoLoop'), '0'); assert.equal(h.player.looping(), false);
  }
  {
    const h = harness({ savedLoop: '1' }); h.player.show(0, 1); await flush();
    assert.deepEqual(h.last(), { action: 'loop', generation: 1, value: true }, 'asked right after open');
    assert.equal(h.player.looping(), true);
    h.player.stop(1); h.player.show(3, 2); await flush();
    assert.deepEqual(h.last(), { action: 'loop', generation: 2, value: true }, 'the next clip in the same viewer keeps looping');
    h.state({ type: 'state', generation: 2, time: 60, duration: 60, ended: true, paused: true, volume: 100, loop: true });
    assert.equal(h.sent('open').length, 2, 'looping never advances to another file');
    assert.equal(h.sent('seek').length, 0, 'the decoder repeats the file; the window does not seek');
  }
  {
    const h = harness({ savedLoop: 'yes' }); h.player.show(0, 1); await flush();
    assert.equal(h.sent('loop').length, 0, 'only an explicit on is remembered');
    assert.equal(h.player.looping(), false);
  }
  {
    // The cog opens a menu with one switch; flipping it keeps the menu open; Escape closes
    // the menu and not the viewer; stopping the clip takes the menu away too.
    const h = harness(); h.player.show(0, 1); await flush(); h.frame(1); playing(h);
    const p = h.parts();
    p.gear.events.click();
    const menu = h.root.find('video-settings'), item = h.root.find('video-setting');
    assert.ok(menu && item, 'the cog opens its menu'); assert.equal(p.gear.attrs['aria-expanded'], 'true');
    assert.equal(item.attrs['aria-checked'], 'false');
    item.events.click(); await flush();
    assert.deepEqual(h.last(), { action: 'loop', generation: 1, value: true });
    assert.equal(item.attrs['aria-checked'], 'true'); assert.ok(h.root.find('video-settings'), 'still open after the switch');
    h.setPopup(menu);
    const [handled, event] = h.key('Escape', { key: 'Escape' });
    assert.ok(handled && event.prevented, 'Escape is taken by the menu'); assert.equal(h.root.find('video-settings'), null);
    assert.equal(p.gear.attrs['aria-expanded'], 'false');
    h.setPopup(null); p.gear.events.click(); assert.ok(h.root.find('video-settings'));
    p.gear.events.click(); assert.equal(h.root.find('video-settings'), null, 'a second press on the cog closes it');
    p.gear.events.click(); h.player.stop(1); assert.equal(h.root.find('video-settings'), null, 'closing the clip closes the menu');
  }
  {
    // Flipped from the menu with no clip open: remembered, nothing sent to a decoder.
    const h = harness(); h.player.toggleLoop(); await flush();
    assert.equal(h.requests.length, 0, 'no decoder, no request');
    assert.equal(h.store.get('znada.viewer.videoLoop'), '1');
    h.player.show(0, 1); await flush();
    assert.deepEqual(h.last(), { action: 'loop', generation: 1, value: true }, 'the next clip opens looping');
  }

  // --- MEDIA-011: a short clip repeats on its own; the saved switch is left alone ------------
  {
    const h = harness(); h.player.show(0, 1); await flush(); h.frame(1);
    assert.equal(h.sent('loop').length, 0, 'length unknown at open: the saved choice (off) holds');
    const short = (extra = {}) => h.state({ type: 'state', generation: 1, time: 1, duration: 6, paused: false, volume: 100, loop: false, ...extra });
    short();
    assert.deepEqual(h.last(), { action: 'loop', generation: 1, value: true }, 'a reported short length asks the decoder to repeat');
    assert.equal(h.player.looping(), true, 'the switch shows what the clip does');
    assert.equal(h.store.has('znada.viewer.videoLoop'), false, 'auto-repeat does not write the saved switch');
    short(); assert.equal(h.sent('loop').length, 1, 'no second request inside the retry window');
    short({ loop: true }); h.advance(500); short({ loop: true });
    assert.equal(h.sent('loop').length, 1, 'nothing more once the decoder repeats');

    const p = h.parts(); p.gear.events.click();
    const item = h.root.find('video-setting');
    assert.equal(item.attrs['aria-checked'], 'true');
    assert.equal(item.find('video-setting-label'), null, 'no two-line label stack');
    assert.equal(item.find('video-setting-hint'), null, 'no extra inline hint text');
    assert.equal(item.title, 'video.repeatShort', 'short-clip rule lives in the tooltip');
    item.events.click(); await flush();
    assert.deepEqual(h.last(), { action: 'loop', generation: 1, value: false }, 'the person can stop this clip repeating');
    assert.equal(item.attrs['aria-checked'], 'false');
    assert.equal(item.title, 'video.repeatThisClip');
    assert.equal(h.store.has('znada.viewer.videoLoop'), false, 'and that choice is for this clip only');
    short({ loop: false }); assert.equal(h.sent('loop').length, 2, 'a later report does not turn it back on');
    assert.equal(h.player.looping(), false);

    // The next clip starts fresh: long follows the saved (off) switch, the tooltip goes away.
    h.player.stop(1); h.player.show(1, 2); await flush(); h.frame(2);
    h.state({ type: 'state', generation: 2, time: 1, duration: 90, paused: false, volume: 100, loop: false });
    assert.equal(h.sent('loop').length, 2, 'a long clip after it does not loop');
    h.parts().gear.events.click();
    assert.equal(h.root.find('video-setting').title || '', '', 'no short-clip tooltip on a long clip');
    h.root.find('video-setting').events.click(); await flush();
    assert.equal(h.store.get('znada.viewer.videoLoop'), '1', 'on a long clip the switch is the saved one again');
    // ...and the clip after that, short, opens repeating with a fresh per-clip state.
    h.player.stop(2); h.player.show(2, 3); await flush();
    assert.deepEqual(h.last(), { action: 'loop', generation: 3, value: true });
    h.state({ type: 'state', generation: 3, time: 1, duration: 4, paused: false, volume: 100, loop: true });
    h.player.toggleLoop(); await flush();
    assert.deepEqual(h.last(), { action: 'loop', generation: 3, value: false });
    assert.equal(h.store.get('znada.viewer.videoLoop'), '1', 'turning a short clip off keeps the saved on');
  }
  {
    // A clip so short that it reports its length only when already at the end still repeats:
    // the decoder rewinds a clip paused at its end when looping comes on.
    const h = harness(); h.player.show(0, 1); await flush(); h.frame(1);
    h.state({ type: 'state', generation: 1, time: 2, duration: 2, ended: true, paused: true, volume: 100, loop: false });
    assert.deepEqual(h.last(), { action: 'loop', generation: 1, value: true });
    assert.equal(h.sent('seek').length, 0, 'the window does not seek; the decoder rewinds');
  }
  // --- MEDIA-010: the quality on the cog and as the menu's last row ------------------------------
  {
    const h = harness({ quality: true, screen: { width: 1920, height: 1080 } }); h.player.show(1, 1); await flush();
    const p = h.parts();
    assert.equal(p.gear.find('vq-badge'), null, 'nothing is said before the size is known');
    p.gear.events.click(); assert.equal(h.root.find('vq-row'), null, 'and the menu has no quality row yet'); p.gear.events.click();
    playing(h, { width: 1280, height: 720 });
    const badge = p.gear.find('vq-badge');
    assert.ok(badge, 'the dot sits on the cog'); assert.equal(badge.dataset.fit, 'soft', '720p on a 1080p screen is softer');
    p.gear.events.click();
    const menu = h.root.find('video-settings'), row = h.root.find('vq-row');
    assert.ok(row, 'the menu ends in the quality row');
    assert.equal(menu.children.at(-1), row, 'the row is the last one, under a separator');
    assert.equal(menu.children.at(-2).className, 'lib-popup-sep');
    assert.equal(row.find('vq-value').textContent, '720p');
    assert.equal(row.find('vq-dot').dataset.fit, 'soft');
    assert.equal(row.attrs['aria-disabled'], 'true', 'a fact, not a button');
    assert.equal(menu.style.left, '514px', "the right edge on the panel's, not the cog's");
    p.gear.events.click();
    playing(h, { width: 1920, height: 1080 });
    assert.equal(p.gear.find('vq-badge').dataset.fit, 'sharp', "the decoder's size updates the dot");
    assert.equal(p.gear.children.filter(n => n.className === 'vq-badge').length, 1, 'one dot, never a second');
    assert.equal(h.intervals.size, 1, 'the screen is re-read while the clip is open');
    h.player.stop(1);
    assert.equal(h.intervals.size, 0, 'and no longer once it is closed');
  }

  // --- MEDIA-013: smooth playhead between 200 ms reports -------------------------------------
  {
    const h = harness(); h.player.show(0, 1); await flush(); h.frame(1);
    const p = h.parts();
    h.state({ type: 'state', generation: 1, time: 0, duration: 3, paused: false, volume: 100, loop: true });
    assert.equal(h.rafs.size, 1, 'rAF starts while playing');
    const seen = [Number(p.seek.value)];
    for (let i = 0; i < 12; i++) {
      h.stepFrame(16);
      seen.push(Number(p.seek.value));
    }
    for (let i = 1; i < seen.length; i++) {
      assert.ok(seen[i] > seen[i - 1], `playhead advances on frame ${i}`);
    }
    assert.ok(Math.abs(seen.at(-1) - 0.192) < 0.005);
    assert.equal(p.seek.vars['--p'], (seen.at(-1) / 3).toFixed(4));
    // A slightly late 200 ms report or a pause never jerks the playhead backward.
    const beforePause = Number(p.seek.value);
    h.state({ type: 'state', generation: 1, time: 0.17, duration: 3, paused: true, volume: 100, loop: true });
    assert.equal(Number(p.seek.value), beforePause, 'pause does not pull the handle backward');
    assert.equal(h.rafs.size, 0, 'rAF stops while paused');
    // Unpause, reach end, loop restart, and stop cleanly cancel rAF.
    h.state({ type: 'state', generation: 1, time: 0.17, duration: 3, paused: false, volume: 100, loop: true });
    assert.equal(h.rafs.size, 1);
    h.state({ type: 'state', generation: 1, time: 2.97, duration: 3, ended: true, volume: 100, loop: true });
    assert.equal(p.seek.value, '3');
    assert.equal(h.rafs.size, 0, 'rAF stops at the end');
    h.state({ type: 'state', generation: 1, time: 0.04, duration: 3, paused: false, ended: false, volume: 100, loop: true });
    assert.equal(p.seek.value, '0.04', 'loop restart resumes cleanly from the new start');
    assert.equal(h.rafs.size, 1);
    h.player.stop(1);
    assert.equal(h.rafs.size, 0, 'stop cancels pending rAF');
  }

  // --- MEDIA-012: the downloaded part of an online video grows; a Library file is full ------
  {
    const h = harness(); h.player.show(0, 1); await flush(); h.frame(1);
    const layer = h.root.find('video-buffer');
    const feather = () => parseFloat(layer.vars['--feather']);
    const report = extra => h.state({ type: 'state', generation: 1, time: 0, duration: 20, paused: true, volume: 100, ...extra });
    report({ buffered: 0, bufferIdle: false });
    report({ buffered: 10, bufferIdle: false });
    assert.equal(feather(), 64, 'the soft edge shows while downloading');
    report({ buffered: 10, bufferIdle: true });
    assert.equal(feather(), 64, 'an idle gap between reads does not switch the soft edge off');
    assert.equal(h.rafs.size, 1, 'a paused video still animates the growing part');
    const seen = [Number(layer.vars['--b'])];
    for (let i = 0; i < 20; i++) { h.stepFrame(16); seen.push(Number(layer.vars['--b'])); }
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1], `grows on frame ${i}`);
    assert.ok(seen.at(-1) > seen[0] && seen.at(-1) < 0.5, 'glides toward the report instead of jumping to it');
    for (let i = 0; i < 600 && h.rafs.size; i++) h.stepFrame(16);
    assert.equal(layer.vars['--b'], '0.5000', 'settles exactly on what is downloaded');
    assert.equal(h.rafs.size, 0, 'nothing animates once settled');
    report({ buffered: 20, bufferIdle: true });
    h.stepFrame(16);
    assert.equal(feather(), 64, 'a whole file that arrived at once still shows the edge while the bar travels');
    const widths = [];
    for (let i = 0; i < 600 && h.rafs.size; i++) { h.stepFrame(16); widths.push(feather()); }
    for (let i = 1; i < widths.length; i++) assert.ok(widths[i] <= widths[i - 1], 'the edge only narrows on the way to the end');
    assert.equal(layer.vars['--b'], '1.0000');
    assert.equal(feather(), 0, 'and is gone at the end, so it never looks unfinished');
    h.player.stop(1);
  }
  {
    const h = harness(); h.player.show(0, 1); await flush(); h.frame(1);
    h.state({ type: 'state', generation: 1, time: 0, duration: 20, paused: true, volume: 100 });
    assert.equal(h.root.find('video-buffer').vars['--b'], '1.0000', 'a file on disk is full at once');
    assert.equal(parseFloat(h.root.find('video-buffer').vars['--feather']), 0, 'without a soft edge');
    assert.equal(h.rafs.size, 0, 'and does not animate');
    h.player.stop(1);
  }
  console.log('PASS viewer-video: controls, clock/end, frames, stale/error/close, zoom, seek, keys, idle panel, sound memory, loop, short-clip loop, smooth playhead, downloaded part');
})().catch(error => { console.error(error); process.exitCode = 1; });
