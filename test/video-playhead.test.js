'use strict';

const assert = require('assert/strict');
const { createPlayhead } = require('../renderer/video-playhead');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ok ${name}`);
}

check('smooth frame-by-frame progress between 200 ms reports on a 3 s clip', () => {
  const p = createPlayhead();
  let t = 1000;
  p.report({ time: 0, duration: 3, paused: false, ended: false, nowMs: t });
  p.rebase(t);
  const positions = [p.getPosition()];
  for (let i = 0; i < 12; i++) {
    t += 16;
    positions.push(p.tick(t));
  }
  for (let i = 1; i < positions.length; i++) {
    assert.ok(positions[i] > positions[i - 1], `frame ${i} should advance monotonically`);
  }
  assert.ok(Math.abs(positions.at(-1) - 0.192) < 0.005, 'tracked ~192 ms across 12 frames');
  // Report arrives slightly behind rAF due to IPC latency: must never step backward.
  t = 1200;
  const before = p.tick(t);
  const afterReport = p.report({ time: 0.17, duration: 3, paused: false, ended: false, nowMs: t });
  assert.equal(afterReport, before, 'late report does not pull playhead backward');
  for (let i = 0; i < 12; i++) {
    t += 16;
    const next = p.tick(t);
    assert.ok(next >= before, 'smooth convergence never moves backward');
  }
});

check('soft catch-up when decoder advances ahead of playhead', () => {
  const p = createPlayhead();
  p.report({ time: 1.0, duration: 10, paused: false, ended: false, nowMs: 1000 });
  const atReport = p.report({ time: 1.35, duration: 10, paused: false, ended: false, nowMs: 1200 });
  assert.equal(atReport, 1.0, 'small lead does not snap abruptly');
  let pos = atReport;
  for (let ms = 16; ms <= 320; ms += 16) {
    pos = p.tick(1200 + ms);
  }
  assert.ok(pos > 1.32 && pos <= 1.7, `smoothly caught up toward 1.67, got ${pos}`);
});

check('buffering stall freezes advance without creeping or jumping backward', () => {
  const p = createPlayhead();
  p.report({ time: 2.0, duration: 10, paused: false, ended: false, nowMs: 1000 });
  for (let t = 1016; t <= 1200; t += 16) p.tick(t);
  const beforeStall = p.getPosition();
  assert.ok(beforeStall > 2.15);
  // 200 ms later, decoder is still at 2.0 (buffering).
  const onStall = p.report({ time: 2.0, duration: 10, paused: false, ended: false, nowMs: 1200 });
  assert.equal(onStall, beforeStall, 'stall does not jump backward');
  const afterWait = p.tick(1360);
  assert.equal(afterWait, beforeStall, 'stalled playhead waits instead of creeping away');
  // Decoder resumes: playhead holds gently until decoder passes it.
  p.report({ time: 2.05, duration: 10, paused: false, ended: false, nowMs: 1400 });
  const resumed = p.tick(1416);
  assert.ok(resumed >= beforeStall, 'resuming from stall never steps backward');
});

check('control command report bursts do not falsely trigger stall', () => {
  const p = createPlayhead();
  p.report({ time: 1.0, duration: 10, paused: false, ended: false, nowMs: 1000 });
  p.tick(1016);
  // Volume/loop control causes an immediate state report 24 ms later with unchanged time-pos.
  p.report({ time: 1.0, duration: 10, paused: false, ended: false, nowMs: 1024 });
  const next = p.tick(1040);
  assert.ok(next > 1.03 && next < 1.05, `expected ~1.04 after burst report, got ${next}`);
});

check('pause and unpause never jerk playhead backward', () => {
  const p = createPlayhead();
  p.report({ time: 1.0, duration: 5, paused: false, ended: false, nowMs: 1000 });
  let t = 1000;
  for (let i = 0; i < 9; i++) { t += 16; p.tick(t); } // ~1.144
  const atPause = p.getPosition();
  assert.ok(atPause > 1.13);
  const pausedPos = p.report({ time: 1.10, duration: 5, paused: true, ended: false, nowMs: 1150 });
  assert.equal(pausedPos, atPause, 'pause keeps rAF position instead of jerking backward');
  assert.equal(p.isActive(), false);
  assert.equal(p.tick(2000), atPause, 'paused playhead stays still');
  // Unpause later: still does not jump back to 1.10.
  const unpausedPos = p.report({ time: 1.10, duration: 5, paused: false, ended: false, nowMs: 3000 });
  assert.equal(unpausedPos, atPause, 'unpause does not jump backward');
  assert.ok(p.tick(3016) >= atPause);
});

check('seek holds target, ignores stale reports, and does not jerk back on confirmation', () => {
  const p = createPlayhead();
  p.report({ time: 2.0, duration: 60, paused: false, ended: false, nowMs: 1000 });
  p.seekTo(25.0, 1050);
  assert.equal(p.isActive(), false, 'rAF pauses while waiting for seek confirmation');
  assert.equal(p.report({ time: 2.2, duration: 60, paused: false, ended: false, nowMs: 1100 }), 25.0);
  // Decoder confirms slightly behind requested 25.0 (within 0.35 s tolerance).
  const confirmed = p.report({ time: 24.85, duration: 60, paused: false, ended: false, nowMs: 1150 });
  assert.equal(confirmed, 25.0, 'confirmation slightly behind target does not jump backward');
  assert.equal(p.isActive(), true);
  assert.ok(p.tick(1166) >= 25.0);

  // Unconfirmed seek expires after 1500 ms so timeline cannot freeze.
  p.seekTo(5.0, 2000);
  const expired = p.report({ time: 40.0, duration: 60, paused: false, ended: false, nowMs: 3600 });
  assert.equal(expired, 40.0);
});

check('end and loop restarts (both seamless and EOF rewind) behave cleanly', () => {
  const p = createPlayhead();
  p.report({ time: 2.8, duration: 3, paused: false, ended: false, nowMs: 1000 });
  for (let t = 1016; t <= 1250; t += 16) p.tick(t);
  assert.equal(p.getPosition(), 3, 'clamps cleanly at duration');
  // End report sets position to duration and stops.
  const atEnd = p.report({ time: 2.97, duration: 3, paused: false, ended: true, nowMs: 1260 });
  assert.equal(atEnd, 3);
  assert.equal(p.isActive(), false);
  // Looping restarts from EOF back to ~0.02.
  const restarted = p.report({ time: 0.02, duration: 3, paused: false, ended: false, nowMs: 1320 });
  assert.equal(restarted, 0.02);
  assert.ok(p.tick(1336) > 0.02);

  // Seamless native loop on a very short (0.4 s) clip without ended=true.
  p.reset();
  p.report({ time: 0.3, duration: 0.4, paused: false, ended: false, nowMs: 2000 });
  const wrapped = p.report({ time: 0.08, duration: 0.4, paused: false, ended: false, nowMs: 2200 });
  assert.equal(wrapped, 0.08, 'loop wrap resets cleanly even on sub-second clips');
});

check('rebase prevents initial loading delay from advancing playhead on frame 1', () => {
  const p = createPlayhead();
  p.report({ time: 0, duration: 4, paused: false, ended: false, nowMs: 1000 });
  // Suppose first frame arrives 500 ms later.
  p.rebase(1500);
  const firstTick = p.tick(1516);
  assert.ok(firstTick > 0 && firstTick < 0.03, `expected ~0.016 s on first frame, got ${firstTick}`);
});

console.log(`PASS video-playhead: ${passed} checks`);
