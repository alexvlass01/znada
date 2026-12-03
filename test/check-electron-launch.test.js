'use strict';

// The pre-launch check must name a Low integrity label on electron.exe and stay quiet otherwise.
// Two review findings on PR #426 shape this file:
// 1. `icacls` writes OEM-encoded BYTES into a pipe (CP866 on Russian Windows, CP437 on
//    English ones) - never UTF-8. Decoding that output as text (what spawnSync's
//    `encoding: 'utf8'` did) turns the localized label into U+FFFD mojibake and the check
//    silently misses the label it exists to catch. So the check matches raw bytes, and the
//    fixtures below are real CP866 byte sequences, not strings.
// 2. The label name is LOCALIZED (English: "Mandatory Label\Low Mandatory Level"; Russian:
//    "Обязательная метка\Низкий обязательный уровень"), so the check asks the machine
//    (PowerShell `SecurityIdentifier.Translate`) what it calls S-1-16-4096 - answered as
//    ASCII hex of that name re-encoded into the OEM page - and matches those bytes.
const assert = require('assert');
const check = require('../scripts/check-electron-launch');

const EN_LOW = 'Mandatory Label\\Low Mandatory Level:(OI)(CI)(NW)';
const EN_NAME = 'Mandatory Label\\Low Mandatory Level';
const RU_NAME = 'Обязательная метка\\Низкий обязательный уровень';
const RU_LOW = 'Обязательная метка\\Низкий обязательный уровень:(OI)(CI)(NW)';
const EN_NAME_HEX = '4d616e6461746f7279204c6162656c5c4c6f77204d616e6461746f7279204c6576656c';

// Real CP866 byte sequences, as `icacls` writes them into a pipe on Russian Windows.
// Computed once with Python's cp866 codec from the output captured in review finding 1
// and kept as hex literals, so the test does not depend on any encoder at run time.
const RU_NAME_CP866 = Buffer.from(
  '8ea1efa7a0e2a5abecada0ef20aca5e2aaa05c8da8a7aaa8a920aea1efa7a0e2a5abecadeba920e3e0aea2a5adec', 'hex');
const RU_MEDIUM_NAME_CP866 = Buffer.from(
  '8ea1efa7a0e2a5abecada0ef20aca5e2aaa05c91e0a5a4ada8a920aea1efa7a0e2a5abecadeba920e3e0aea2a5adec', 'hex');
const RU_LOW_STDOUT_CP866 = Buffer.concat([
  Buffer.from('electron.exe ', 'latin1'),
  RU_NAME_CP866,
  Buffer.from(':(OI)(CI)(NW)', 'latin1'),
]);
const RU_MEDIUM_STDOUT_CP866 = Buffer.concat([
  Buffer.from('electron.exe BUILTIN\\Administrators:(I)(F)\r\n    ', 'latin1'),
  RU_MEDIUM_NAME_CP866,
  Buffer.from(':(I)(NW)', 'latin1'),
]);
// Fixture guard: the pieces above must reproduce the captured line byte for byte.
assert.strictEqual(RU_LOW_STDOUT_CP866.toString('hex'),
  '656c656374726f6e2e657865208ea1efa7a0e2a5abecada0ef20aca5e2aaa05c8da8a7aaa8a920aea1efa7a0e2a5abecadeba920e3e0aea2a5adec3a284f492928434929284e5729');

// Those same CP866 bytes decoded as UTF-8 are mojibake - exactly why the check must not
// decode the icacls output as text before matching.
assert.ok(RU_LOW_STDOUT_CP866.toString('utf8').includes('\uFFFD'));

// The probe: one hex line per code page it could encode the name in.
const probeRun = (hex) => () => ({ status: 0, stdout: hex });
assert.strictEqual(check.lowIntegrityLabelBytes(probeRun(EN_NAME_HEX)).length, 1);
assert.ok(check.lowIntegrityLabelBytes(probeRun(EN_NAME_HEX))[0].equals(Buffer.from(EN_NAME, 'latin1')));
// Several lines become several candidates; a duplicate encoding is dropped.
const ruUtf8Hex = Buffer.from(RU_NAME, 'utf8').toString('hex');
const ruCandidates = check.lowIntegrityLabelBytes(
  probeRun(`${RU_NAME_CP866.toString('hex')}\r\n${ruUtf8Hex}\r\n${ruUtf8Hex}`));
assert.strictEqual(ruCandidates.length, 2);
assert.ok(ruCandidates[0].equals(RU_NAME_CP866));
assert.ok(ruCandidates[1].equals(Buffer.from(RU_NAME, 'utf8')));
// Garbage lines are skipped, not fatal.
assert.strictEqual(
  check.lowIntegrityLabelBytes(probeRun(`not hex!\r\n${RU_NAME_CP866.toString('hex')}`)).length, 1);
// A failed probe leaves no candidates: the check then relies on the SID form alone.
assert.strictEqual(check.lowIntegrityLabelBytes(() => ({ status: 1, stdout: '' })).length, 0);
assert.strictEqual(check.lowIntegrityLabelBytes(() => ({ error: 'spawn failed' })).length, 0);

// Text inputs keep working for a caller that already holds decoded output.
assert.strictEqual(check.hasLowIntegrityLabel(`electron.exe ${EN_LOW}`, EN_NAME), true);
assert.strictEqual(check.hasLowIntegrityLabel(`electron.exe ${RU_LOW}`, RU_NAME), true);

// OEM bytes on an English console (CP437: plain ASCII for these characters).
assert.strictEqual(
  check.hasLowIntegrityLabel(Buffer.from(`electron.exe ${EN_LOW}`, 'latin1'), Buffer.from(EN_NAME, 'latin1')),
  true);
// An ASCII name stays case-insensitive, the behavior of the original text match.
assert.strictEqual(
  check.hasLowIntegrityLabel(Buffer.from(`electron.exe ${EN_LOW}`, 'latin1'), Buffer.from(EN_NAME.toLowerCase(), 'latin1')),
  true);

// The regression case of review finding 1: raw CP866 bytes of a Russian icacls answer
// must be caught through the machine-local name in the same OEM page.
assert.strictEqual(check.hasLowIntegrityLabel(RU_LOW_STDOUT_CP866, RU_NAME_CP866), true);
// The probe offers several encodings (OEM + UTF-8 for a `chcp 65001` console); any match fires.
assert.strictEqual(
  check.hasLowIntegrityLabel(RU_LOW_STDOUT_CP866, [Buffer.from(RU_NAME, 'utf8'), RU_NAME_CP866]), true);
assert.strictEqual(
  check.hasLowIntegrityLabel(Buffer.from(`electron.exe ${RU_LOW}`, 'utf8'),
    [RU_NAME_CP866, Buffer.from(RU_NAME, 'utf8')]),
  true);

// A Medium label in the same CP866 bytes must stay quiet (no false positive through
// the shared Cyrillic prefix of the two names).
assert.strictEqual(check.hasLowIntegrityLabel(RU_MEDIUM_STDOUT_CP866, RU_NAME_CP866), false);

// Raw SID form (rare, kept as a fallback) fires in byte output too.
assert.strictEqual(
  check.hasLowIntegrityLabel(Buffer.from('electron.exe Mandatory Label\\S-1-16-4096:(I)(NW)', 'latin1'), null),
  true);

// Fail-open, as before: without candidates only the SID form can fire.
assert.strictEqual(check.hasLowIntegrityLabel(RU_LOW_STDOUT_CP866, null), false);
assert.strictEqual(check.hasLowIntegrityLabel(RU_LOW_STDOUT_CP866, []), false);
assert.strictEqual(check.hasLowIntegrityLabel(Buffer.alloc(0), RU_NAME_CP866), false);

// A localized label line must not accidentally match when the machine name is a
// substring of another level (defensive: the ASCII match is case-insensitive).
assert.strictEqual(
  check.hasLowIntegrityLabel('Mandatory Label\\Untrusted Mandatory Level:(NW)', EN_NAME),
  false,
);

if (process.platform === 'win32') {
  const fs = require('fs');
  const path = require('path');
  const base = require('./helpers/temp-dir').makeTempDir('znada-electron-label-');
  assert.strictEqual(check.check({ base }).skipped, 'Electron not installed');
  const exe = check.electronExePath(base);
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, '');

  // Fake run() with the real shapes: icacls answers raw OEM/ASCII BYTES (a Buffer,
  // as spawnSync returns without an encoding option) and PowerShell answers the
  // probe's hex. Both parameters are used on purpose: icacls must be asked about
  // the electron.exe path and the probe must ask about the Low SID.
  let icaclsOptions = null;
  const run = (cmd, args, opts) => {
    if (cmd === 'icacls') {
      assert.strictEqual(args[0], exe, 'icacls must be asked about electron.exe');
      icaclsOptions = opts;
      return { status: 0, stdout: Buffer.from(`electron.exe ${EN_LOW}`, 'latin1') };
    }
    assert.ok(args.join(' ').includes('S-1-16-4096'), 'the probe must ask about the Low SID');
    return { status: 0, stdout: EN_NAME_HEX };
  };
  const low = check.check({ base, run });
  assert.strictEqual(low.ok, false);
  assert.ok(low.message.includes(exe));
  assert.ok(low.message.includes('npm.cmd ci'));
  // The root of review finding 1: icacls output must stay raw bytes. Any `encoding`
  // option would decode the OEM page into mojibake and silently miss the label.
  assert.strictEqual(icaclsOptions.encoding, undefined, 'icacls must be spawned without an encoding option');

  // Localized icacls answer in CP866 bytes + localized probe answer as OEM hex:
  // the real-world ru case from review finding 1.
  const runRu = (cmd, args) => {
    if (cmd === 'icacls') {
      assert.strictEqual(args[0], exe);
      return { status: 0, stdout: RU_LOW_STDOUT_CP866 };
    }
    assert.ok(args.join(' ').includes('S-1-16-4096'));
    return { status: 0, stdout: RU_NAME_CP866.toString('hex') };
  };
  const lowRu = check.check({ base, run: runRu });
  assert.strictEqual(lowRu.ok, false);

  // Medium label in CP866: stays quiet.
  const runMedium = (cmd, args) => {
    if (cmd === 'icacls') {
      assert.strictEqual(args[0], exe);
      return { status: 0, stdout: RU_MEDIUM_STDOUT_CP866 };
    }
    return { status: 0, stdout: RU_NAME_CP866.toString('hex') };
  };
  assert.strictEqual(check.check({ base, run: runMedium }).ok, true);

  // icacls failure: fail-open (dev gate must not block on a broken probe).
  assert.strictEqual(check.check({ base, run: () => ({ status: 5, stdout: Buffer.alloc(0) }) }).ok, true);
}

console.log('check-electron-launch: OK');
