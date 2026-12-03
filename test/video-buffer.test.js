'use strict';

const assert = require('assert');
const { createBuffer } = require('../renderer/video-buffer');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }

// Drive frames at 60 fps from `from` for `ms`, returning the shown shares.
function run(buffer, from, ms) {
  const shown = [];
  for (let at = from; at <= from + ms; at += 16) shown.push(buffer.tick(at));
  return shown;
}

check('a file without buffered (Library) is whole at once, without animation or loading', () => {
  const b = createBuffer();
  b.report({ duration: 30, nowMs: 0 });
  assert.equal(b.getShown(), 1);
  assert.equal(b.isActive(), false);
  assert.equal(b.isLoading(), false);
  assert.equal(b.isOnline(), false);
});

check('grows smoothly toward the report, never past it, and settles exactly', () => {
  const b = createBuffer();
  b.tick(0);
  b.report({ buffered: 0, duration: 20, nowMs: 0 });
  b.report({ buffered: 10, duration: 20, nowMs: 200 });
  assert.equal(b.isLoading(), true);
  assert.equal(b.isActive(), true);
  const shown = run(b, 16, 8000);
  for (let i = 1; i < shown.length; i++) assert.ok(shown[i] >= shown[i - 1], 'never moves backward on its own');
  assert.ok(shown.every(value => value <= 0.5), 'never shows more than is downloaded');
  assert.ok(shown[1] < 0.5, 'does not jump straight to the report');
  assert.equal(b.getShown(), 0.5, 'arrives exactly');
  assert.equal(b.isActive(), false);
});

check('the first frame moves only part of a burst (no visible jump)', () => {
  const b = createBuffer();
  b.tick(0);
  b.report({ buffered: 20, duration: 20, nowMs: 0 });
  const first = b.tick(16);
  assert.ok(first > 0 && first < 0.05, `first frame moved ${first}`);
});

check('a frame after a long rest starts from the report, not from the last drawn frame', () => {
  const b = createBuffer();
  b.tick(0);
  b.report({ buffered: 0, duration: 20, nowMs: 0 });
  b.report({ buffered: 20, duration: 20, nowMs: 10000 });
  assert.ok(b.tick(10016) < 0.05);
});

check('a drop after a seek outside the cache is shown at once', () => {
  const b = createBuffer();
  b.tick(0);
  b.report({ buffered: 18, duration: 20, nowMs: 0 });
  run(b, 16, 8000);
  b.report({ buffered: 4, duration: 20, nowMs: 8100 });
  assert.equal(b.getShown(), 0.2);
});

check('idle at the end means the whole file: full, and no longer loading at once', () => {
  const b = createBuffer();
  b.tick(0);
  b.report({ buffered: 10, duration: 20, nowMs: 0 });
  b.report({ buffered: 19.9, bufferIdle: true, duration: 20, nowMs: 200 });
  assert.equal(b.getTarget(), 1);
  assert.equal(b.isLoading(), false, 'the soft edge goes while the bar still travels to the end');
  run(b, 216, 8000);
  assert.equal(b.getShown(), 1);
});

check('idle with the last packet a little short of the length still counts as the whole file', () => {
  const b = createBuffer();
  b.report({ buffered: 24.5, bufferIdle: true, duration: 24.9, nowMs: 0 });
  assert.equal(b.getTarget(), 1, 'the bar reaches the very end');
  b.report({ buffered: 590, bufferIdle: true, duration: 600, nowMs: 200 });
  assert.equal(b.getTarget(), 1, 'a long clip allows a proportional gap');
});

check('an idle gap between reads, or a full cache, keeps the soft edge: the file is not whole yet', () => {
  const b = createBuffer();
  b.report({ buffered: 8, bufferIdle: true, duration: 20, nowMs: 0 });
  assert.equal(b.getTarget(), 0.4);
  assert.equal(b.isLoading(), true);
  b.report({ buffered: 9, bufferIdle: false, duration: 20, nowMs: 200 });
  b.report({ buffered: 9, bufferIdle: true, duration: 20, nowMs: 400 });
  assert.equal(b.isLoading(), true, 'does not blink off between bursts');
});

check('soft edge: full while growing or not whole, narrowing to nothing at the end of a whole file', () => {
  const b = createBuffer();
  b.tick(0);
  b.report({ buffered: 0, duration: 20, nowMs: 0 });
  b.report({ buffered: 20, bufferIdle: true, duration: 20, nowMs: 100 });
  assert.equal(b.isLoading(), false, 'a fast download is already whole');
  assert.equal(b.getFeather(), 1, 'yet the edge shows while the bar travels');
  const seen = [];
  for (let at = 116; at < 9000; at += 16) { b.tick(at); seen.push(b.getFeather()); }
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] <= seen[i - 1]);
  assert.equal(b.getFeather(), 0);
  const local = createBuffer();
  local.report({ duration: 20, nowMs: 0 });
  assert.equal(local.getFeather(), 0, 'a Library file has no edge');
});

check('unknown length shows nothing yet rather than a guess', () => {
  const b = createBuffer();
  b.report({ buffered: 5, duration: 0, nowMs: 0 });
  assert.equal(b.getTarget(), 0);
});

check('reset forgets the previous video', () => {
  const b = createBuffer();
  b.report({ buffered: 10, duration: 20, nowMs: 0 });
  b.reset();
  assert.equal(b.getShown(), 0);
  assert.equal(b.isOnline(), false);
  assert.equal(b.isActive(), false);
});

console.log(`PASS video-buffer: ${passed} checks`);
