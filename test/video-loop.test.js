'use strict';

const assert = require('assert/strict');
const { SHORT_CLIP_SECONDS, isShort, shouldLoop } = require('../renderer/video-loop');

assert.equal(SHORT_CLIP_SECONDS, 30);

// Short means a known, positive length under the threshold.
assert.equal(isShort(3), true);
assert.equal(isShort(29.9), true);
assert.equal(isShort(30), false, 'the threshold itself is already long');
assert.equal(isShort(600), false);
assert.equal(isShort(0), false, 'not reported yet is not short');
for (const odd of [undefined, null, NaN, -4, Infinity, 'x']) assert.equal(isShort(odd), false, `${odd} is not a length`);

// A short clip repeats whatever the saved switch says; a long one follows the switch.
assert.equal(shouldLoop({ duration: 5, saved: false }), true);
assert.equal(shouldLoop({ duration: 5, saved: true }), true);
assert.equal(shouldLoop({ duration: 120, saved: false }), false);
assert.equal(shouldLoop({ duration: 120, saved: true }), true);
// Until the decoder reports a length, only the saved switch counts.
assert.equal(shouldLoop({ duration: 0, saved: false }), false);
assert.equal(shouldLoop({ duration: 0, saved: true }), true);
// The person's choice for the clip outranks both.
assert.equal(shouldLoop({ duration: 5, saved: true, choice: false }), false);
assert.equal(shouldLoop({ duration: 5, saved: false, choice: false }), false);
assert.equal(shouldLoop({ duration: 5, saved: false, choice: true }), true);
assert.equal(shouldLoop({ duration: 5, saved: false, choice: null }), true, 'null is "not chosen"');
assert.equal(shouldLoop({ duration: 5, saved: false, choice: 'no' }), true, 'only a real boolean is a choice');

console.log('video-loop: ok');
