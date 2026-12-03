'use strict';

// `node test/capture-window.test.js` — BUG-090 on the real Windows window manager.
// `scripts/capture-window.ps1 -Show` used to reveal a window hidden in the tray with a plain
// ShowWindow. For an Electron window that freezes the page on its last picture (it looks hung),
// and without a process id the title search also found the owner's INSTALLED Znada. The script
// now refuses both, and a hidden window stays hidden.
//
// A throwaway hidden WinForms window stands in for a Znada hidden in the tray: what matters is
// what the script does to a hidden top-level window, not whose it is.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { makeTempDir } = require('./helpers/temp-dir');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'capture-window.ps1');

let passed = 0;
const failures = [];
async function ok(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); passed++; }
  catch (err) { failures.push({ name, err }); console.log('  ✗ ' + name); }
}

function powershell(args, input) {
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 60000, input,
  });
}

function capture(extra, outDir) {
  return powershell(['-File', SCRIPT, '-OutputPath', path.join(outDir, 'frame.png'), ...extra]);
}

function isVisible(handle) {
  const r = powershell(['-Command', `Add-Type -Namespace B090 -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);'; [B090.U]::IsWindowVisible([IntPtr]${handle})`]);
  return r.stdout.trim() === 'True';
}

// Opens a hidden top-level window with a unique title; resolves { handle, pid, close }.
function hiddenWindow(title) {
  const code = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$f = New-Object System.Windows.Forms.Form',
    `$f.Text = '${title}'`,
    '$h = $f.Handle',
    '"$h $PID"',
    '[Console]::In.ReadLine() | Out-Null',
    '$f.Dispose()',
  ].join('; ');
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', code], { windowsHide: true });
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('hidden window did not start')), 30000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/(\d+) (\d+)/);
      if (!m) return;
      clearTimeout(timer);
      resolve({
        handle: m[1], pid: m[2],
        close: () => new Promise((done) => { child.on('exit', done); child.stdin.end('\n'); }),
      });
    });
    child.on('error', reject);
  });
}

(async () => {
  console.log('capture-window');
  if (process.platform !== 'win32') { console.log('  SKIP (Windows only)'); return; }
  if (!fs.existsSync(SCRIPT)) { console.log('  SKIP (private script absent from this checkout)'); return; }

  const outDir = makeTempDir('znada-capture-window-');
  const title = `Znada BUG-090 test ${crypto.randomBytes(4).toString('hex')}`;
  const win = await hiddenWindow(title);
  try {
    assert.strictEqual(isVisible(win.handle), false, 'the stand-in window should start hidden');

    await ok('-Show without -ProcessId or -WindowHandle is refused before any window is touched', () => {
      const r = capture(['-WindowTitle', title, '-Show'], outDir);
      assert.notStrictEqual(r.status, 0, r.stdout);
      assert.match(r.stderr + r.stdout, /-Show needs -ProcessId/);
      assert.strictEqual(isVisible(win.handle), false, 'the window was revealed');
    });

    await ok('-Show with -ProcessId refuses a window hidden in the tray and leaves it hidden', () => {
      const r = capture(['-WindowTitle', title, '-ProcessId', win.pid, '-Show'], outDir);
      assert.notStrictEqual(r.status, 0, r.stdout);
      assert.match(r.stderr + r.stdout, /hidden in the tray/);
      assert.strictEqual(isVisible(win.handle), false, 'the window was revealed');
    });

    await ok('-Show with -WindowHandle refuses it the same way', () => {
      const r = capture(['-WindowHandle', win.handle, '-Show'], outDir);
      assert.notStrictEqual(r.status, 0, r.stdout);
      assert.match(r.stderr + r.stdout, /hidden in the tray/);
      assert.strictEqual(isVisible(win.handle), false, 'the window was revealed');
    });

    assert.strictEqual(fs.existsSync(path.join(outDir, 'frame.png')), false, 'a frame was written');
  } finally {
    await win.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error(`\n✗ ${f.name}\n${f.err && f.err.stack || f.err}`);
  if (failures.length) process.exitCode = 1;
})().catch((err) => { console.error(err); process.exitCode = 1; });
