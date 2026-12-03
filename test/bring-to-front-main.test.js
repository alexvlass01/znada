'use strict';

// `node test/bring-to-front-main.test.js` — BUG-090 through the REAL main.js under the
// stubbed Electron. A window that something outside Znada put back on screen with a plain
// Win32 ShowWindow is visible to Windows, but Chromium was never told: the page stays
// "hidden" and draws no frames, a frozen picture. Only Electron's own show() wakes it, so
// opening Znada again (the tray, a second launch) must call show() even when the window
// already reports itself visible.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./helpers/main-harness');

const MAIN = path.join(H.ROOT, 'main.js');

let passed = 0;
const failures = [];
async function ok(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); passed++; }
  catch (err) { failures.push({ name, err }); console.log('  ✗ ' + name); }
}

async function launch(body) {
  const dir = H.makeTempProfile('bring-to-front');
  const real = { log: console.log, error: console.error, warn: console.warn };
  try {
    console.log = () => {}; console.error = () => {}; console.warn = () => {};
    const m = H.loadMain(dir, { argv: [MAIN] });
    await body(m);
  } finally {
    console.log = real.log; console.error = real.error; console.warn = real.warn;
    H.unloadMain();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

// The harness window says it is destroyed; this one is a live main window in a given state,
// and it records what Znada asked of it.
function liveWindow(win, state) {
  const asked = [];
  Object.assign(win, {
    isDestroyed: () => false,
    isMinimized: () => state.minimized,
    isVisible: () => state.visible,
    restore: () => { asked.push('restore'); state.minimized = false; },
    show: () => { asked.push('show'); state.visible = true; },
    focus: () => { asked.push('focus'); },
    setAlwaysOnTop: () => {},
    moveTop: () => {},
  });
  return asked;
}

(async () => {
  console.log('bring-to-front-main');

  await ok('a window Windows already calls visible is still shown through Electron (BUG-090)', () => launch((m) => {
    m.emitApp('second-instance', {}, [], H.ROOT, undefined);
    const win = m.calls.windows[0];
    assert.ok(win, 'second-instance did not open the window');
    const asked = liveWindow(win, { visible: true, minimized: false });
    m.emitApp('second-instance', {}, [], H.ROOT, undefined);
    assert.strictEqual(m.calls.windows.length, 1, 'a second window was created');
    assert.ok(asked.includes('show'), `show() was not called: ${asked.join(', ')}`);
    assert.ok(asked.indexOf('show') < asked.indexOf('focus'), `show() must come before focus(): ${asked.join(', ')}`);
  }));

  await ok('a window hidden in the tray is shown, a minimized one restored first', () => launch((m) => {
    m.emitApp('second-instance', {}, [], H.ROOT, undefined);
    const win = m.calls.windows[0];
    const hidden = liveWindow(win, { visible: false, minimized: false });
    m.emitApp('second-instance', {}, [], H.ROOT, undefined);
    assert.deepStrictEqual(hidden.slice(0, 2), ['show', 'focus']);
    const minimized = liveWindow(win, { visible: true, minimized: true });
    m.emitApp('second-instance', {}, [], H.ROOT, undefined);
    assert.deepStrictEqual(minimized.slice(0, 3), ['restore', 'show', 'focus']);
  }));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error(`\n✗ ${f.name}\n${f.err && f.err.stack || f.err}`);
  if (failures.length) process.exitCode = 1;
})();
