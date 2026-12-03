'use strict';

// Before `electron .`: say out loud why Electron would exit with no window.
// 2026-11-27 the project folder got a Low integrity label (apparently from the Claude app
// sandbox); node_modules\electron\dist\electron.exe inherited it and Chromium died before
// any of our code ran - no window, no output, exit 0x80000003. Hours went into guessing.
// Read-only: this only runs icacls and one PowerShell probe; it never changes a label.
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');

// Well-known integrity-level SID for Low. Unlike account names, the SID itself is
// the same on every Windows and every locale.
const LOW_INTEGRITY_SID = 'S-1-16-4096';

// icacls never prints raw well-known SIDs: it resolves them to display names, and
// those names are LOCALIZED (English: "Mandatory Label\Low Mandatory Level";
// Russian: "Обязательная метка\Низкий обязательный уровень"). Matching the English
// words alone silently misses the label on every non-English Windows, and the raw
// SID is not a fallback because it never appears in icacls output. (Get-Acl).Sddl
// cannot rescue this either: the label lives in the SACL, which a non-admin cannot
// read, so its Sddl string has no S: segment at all. The locale-independent way is
// to ask THIS machine what it calls the Low SID (SecurityIdentifier.Translate) and
// match that exact machine-local name in the icacls output.
//
// On top of the locale there is an encoding trap (review finding on PR #426):
// icacls writes its pipe output in the OEM code page (CP866 on Russian Windows,
// CP437 on English ones) - never UTF-8. Decoding those bytes as UTF-8 turns the
// localized name into U+FFFD mojibake and the check silently misses the label, so
// text decoding is avoided altogether: icacls is spawned WITHOUT an `encoding`
// option and its raw stdout Buffer is searched directly. To know WHICH bytes to
// search for, the probe returns the machine-local name re-encoded into every code
// page icacls could be writing - the registry OEM page, the ANSI page, the console
// output page as the spawned process sees it, and UTF-8 for a `chcp 65001` console.
// Each encoding is handed over as one hex line: pure ASCII, so the probe's own
// answer cannot fall into the trap it exists to bridge - no console encoding is
// set or changed at all.
const PROBE_SCRIPT = [
  '$name = $null;',
  `try { $sid = New-Object System.Security.Principal.SecurityIdentifier('${LOW_INTEGRITY_SID}');`,
  '  $name = $sid.Translate([System.Security.Principal.NTAccount]).Value } catch {}',
  '$cps = @();',
  "try { $cps += [string][Microsoft.Win32.Registry]::GetValue(",
  "  'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', 'OEMCP', $null) } catch {}",
  "try { $cps += [string][Microsoft.Win32.Registry]::GetValue(",
  "  'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', 'ACP', $null) } catch {}",
  'try { $cps += [string][Console]::OutputEncoding.CodePage } catch {}',
  '$cps += \'65001\';',
  'if ($name) {',
  '  $seen = New-Object System.Collections.Generic.HashSet[int];',
  '  $out = @();',
  '  foreach ($cp in $cps) {',
  '    $cpNum = 0;',
  '    if (-not [int]::TryParse([string]$cp, [ref]$cpNum)) { continue }',
  '    if ($cpNum -le 0 -or -not $seen.Add($cpNum)) { continue }',
  '    try {',
  '      $enc = [System.Text.Encoding]::GetEncoding($cpNum);',
  '      $bytes = $enc.GetBytes($name);',
  // A page that cannot represent the name would collapse it to best-fit "?" noise -
  // which could also spell a DIFFERENT label - so only a faithful round trip counts.
  '      if ($enc.GetString($bytes) -cne $name) { continue }',
  "      $hex = [BitConverter]::ToString($bytes).Replace('-', '');",
  '      if ($hex) { $out += $hex }',
  '    } catch {}',
  '  }',
  '  $out -join [Environment]::NewLine',
  '}',
].join(' ');

// The probe's answer: one hex line per code page, ASCII only. Returns the candidate
// byte strings the icacls output can contain, empty when the probe could not run.
function lowIntegrityLabelBytes(run) {
  const result = run('powershell', ['-NoProfile', '-NonInteractive', '-Command', PROBE_SCRIPT], {
    encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  if (result.error || result.status !== 0) return [];
  const candidates = [];
  const seen = new Set();
  for (const line of String(result.stdout || '').split(/\r?\n/)) {
    const hex = line.trim().toLowerCase();
    if (!/^[0-9a-f]+$/.test(hex) || hex.length % 2 !== 0) continue;
    if (seen.has(hex)) continue;
    seen.add(hex);
    candidates.push(Buffer.from(hex, 'hex'));
  }
  return candidates;
}

const SID_BYTES = Buffer.from(LOW_INTEGRITY_SID, 'latin1');

// icaclsOutput is the raw stdout Buffer of `icacls <electron.exe>` (or, from older
// callers, an already-decoded string). lowNameBytes is what lowIntegrityLabelBytes
// returned: the machine-local name of S-1-16-4096 in each code page icacls could
// write. The SID form is kept for the rare case where some tool prints the label
// as a raw SID.
function hasLowIntegrityLabel(icaclsOutput, lowNameBytes) {
  const output = Buffer.isBuffer(icaclsOutput)
    ? icaclsOutput
    : Buffer.from(String(icaclsOutput ?? ''), 'utf8');
  if (output.includes(SID_BYTES)) return true;
  const candidates = lowNameBytes == null ? [] : (Array.isArray(lowNameBytes) ? lowNameBytes : [lowNameBytes]);
  // A pure-ASCII name is matched ignoring case, like the original text match did
  // (OEM pages map ASCII case-insensitively). Any other candidate is compared by
  // exact bytes: it is a faithful re-encoding (the probe drops pages that cannot
  // round-trip the name), and both icacls and the probe spell the name with the
  // same canonical casing, so byte equality is what "the same name" means here.
  for (const candidate of candidates) {
    if (candidate == null) continue;
    const bytes = Buffer.isBuffer(candidate) ? candidate : Buffer.from(String(candidate), 'utf8');
    if (bytes.length === 0) continue;
    if (bytes.every((b) => b < 0x80)) {
      if (output.toString('latin1').toLowerCase().includes(bytes.toString('latin1').toLowerCase())) return true;
    } else if (output.includes(bytes)) {
      return true;
    }
  }
  return false;
}

function electronExePath(base = root) {
  return path.join(base, 'node_modules', 'electron', 'dist', 'electron.exe');
}

function problemMessage(exe) {
  return [
    '[check-electron-launch] Electron will exit without a window: it has a Low integrity label.',
    `  File: ${exe}`,
    '  Cause: the project folder was given a Low integrity label (apparently by the Claude app sandbox).',
    '  Fix (owner): give the project folder the normal Medium label, then reinstall dependencies:',
    '    delete node_modules and run "npm.cmd ci" - new files inherit the folder label.',
  ].join('\n');
}

function check({ base = root, run = spawnSync } = {}) {
  if (process.platform !== 'win32') return { ok: true, skipped: 'not Windows' };
  const exe = electronExePath(base);
  if (!fs.existsSync(exe)) return { ok: true, skipped: 'Electron not installed' };
  // No `encoding` option on purpose (review finding on PR #426): stdout stays a raw
  // Buffer in whatever code page icacls wrote, instead of mojibake from a UTF-8 decode.
  const result = run('icacls', [exe], { windowsHide: true });
  if (result.error || result.status !== 0) return { ok: true, skipped: 'icacls unavailable' };
  const lowNameBytes = lowIntegrityLabelBytes(run);
  if (hasLowIntegrityLabel(result.stdout, lowNameBytes)) return { ok: false, message: problemMessage(exe) };
  return { ok: true };
}

if (require.main === module) {
  const result = check();
  if (!result.ok) {
    console.error(result.message);
    process.exitCode = 1;
  }
}

module.exports = { hasLowIntegrityLabel, lowIntegrityLabelBytes, electronExePath, problemMessage, check };
