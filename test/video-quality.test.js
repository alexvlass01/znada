'use strict';

// MEDIA-010: how the viewer names the open video and judges it for the screen it is watched on
// (renderer/video-quality.js).
const assert = require('node:assert');
const Q = require('../renderer/video-quality');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('  ok', name); }

check('the mark reads the short side, so a phone clip is 720p', () => {
  assert.strictEqual(Q.tier(1280, 720), '720p');
  assert.strictEqual(Q.tier(724, 1280), '720p');
  assert.strictEqual(Q.tier(1920, 1080), '1080p');
  assert.strictEqual(Q.tier(1356, 1920), '1440p');
  assert.strictEqual(Q.tier(3840, 2160), '4K');
  assert.strictEqual(Q.tier(320, 240), '240p');
  assert.strictEqual(Q.tier(1280, 632), '632p', 'far from any usual height: its own number');
  assert.strictEqual(Q.tier(560, 458), '480p', 'close to a usual height: its name');
  assert.strictEqual(Q.tier(4096, 2048), '4K');
  assert.strictEqual(Q.tier(0, 1080), '');
});

check('fit is how far a full-screen showing stretches the picture', () => {
  const fhd = { width: 1920, height: 1080 }, qhd = { width: 2560, height: 1440 };
  assert.strictEqual(Q.fit(1920, 1080, fhd), 'sharp');
  assert.strictEqual(Q.fit(3840, 2160, fhd), 'sharp', 'a larger picture is shrunk, never soft');
  assert.strictEqual(Q.fit(1920, 1080, qhd), 'soft');
  assert.strictEqual(Q.fit(1280, 720, fhd), 'soft');
  assert.strictEqual(Q.fit(1280, 720, qhd), 'blurry');
  assert.strictEqual(Q.fit(854, 480, fhd), 'blurry');
  // A tall clip fills a wide screen by its height: 1080x1920 on 1920x1080 is shrunk.
  assert.strictEqual(Q.fit(1080, 1920, fhd), 'sharp');
  assert.strictEqual(Q.fit(1920, 1080, null), '');
  assert.strictEqual(Q.fit(0, 0, fhd), '');
});

check('one grading rule for any enlargement', () => {
  assert.deepStrictEqual([0.5, 1, 1.1, 1.2, 1.6, 1.7].map(Q.grade), ['sharp', 'sharp', 'sharp', 'soft', 'soft', 'blurry']);
  assert.strictEqual(Q.grade(0), '');
});

check('the decoder outranks what the site said about the post', () => {
  assert.deepStrictEqual(Q.size({ width: 1920, height: 1080 }, { width: 640, height: 360 }), { width: 1920, height: 1080 });
  assert.deepStrictEqual(Q.size({}, { width: 640, height: 360 }), { width: 640, height: 360 }, 'before the decoder speaks');
  assert.deepStrictEqual(Q.size({ width: -5, height: 'x' }, {}), { width: 0, height: 0 });
});

check('the answer for the screen that holds the viewer', () => {
  const screen = { width: 1920, height: 1080 };
  assert.deepStrictEqual(Q.describe({ state: { width: 1280, height: 720 }, raw: {}, screen }), { ready: true, label: '720p', fit: 'soft' });
  assert.deepStrictEqual(Q.describe({ state: {}, raw: { width: 3840, height: 2160 }, screen }), { ready: true, label: '4K', fit: 'sharp' });
  assert.deepStrictEqual(Q.describe({ state: { width: 1920, height: 1080 }, raw: {}, screen: null }), { ready: true, label: '1080p', fit: '' },
    'no screen known: the number without a colour');
  assert.strictEqual(Q.describe({ state: {}, raw: {}, screen }).ready, false, 'nothing known yet: nothing shown');
});

console.log(`video-quality: ${passed} passed`);
