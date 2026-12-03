'use strict';

// LIB-029. The settings row itself, as the renderer builds it: the real
// renderTrashSummary/formatFileSize/trashSignature extracted from renderer.js and
// run in a vm with the REAL plural machinery (renderer/plural.js) and the REAL
// en/ru catalogues. Pins the owner-chosen shape "47 файлов · 1,2 ГБ" / "47 files ·
// 1.2 GB", the counting placeholder, the honest failure text, the plural forms
// (I18N-003) and the revision guard that keeps a stale answer off the row.
//
// Run: node test/trash-summary-row.test.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const rendererPath = path.join(__dirname, '..', 'renderer', 'renderer.js');
const src = fs.readFileSync(rendererPath, 'utf8');

function extract(name) {
  const re = new RegExp(`(async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`);
  const m = src.match(re);
  if (!m) throw new Error(`renderer function not found: ${name}`);
  return m[0];
}
const revisionDecl = src.match(/let trashSummaryRevision = 0;/);
if (!revisionDecl) throw new Error('trashSummaryRevision declaration not found');

const code = [
  revisionDecl[0],
  extract('t'),
  extract('detailsLocale'),
  extract('formatFileSize'),
  extract('trashSignature'),
  extract('renderTrashSummary'),
].join('\n');

const plural = require('../renderer/plural');
const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'locales', 'en.json'), 'utf8'));
const ru = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'locales', 'ru.json'), 'utf8'));

let passed = 0;
const ok = (n, c) => { assert.ok(c, n); console.log('  ✓ ' + n); passed++; };
const eq = (n, actual, expected) => { assert.strictEqual(actual, expected, n); console.log('  ✓ ' + n); passed++; };

function makeCtx(lang, dict, apiImpl) {
  const el = { textContent: '—' };
  const calls = { count: 0 };
  const ctx = {
    ZnadaPlural: plural,
    I18N: { dict, fallback: en },
    document: { documentElement: { lang } },
    $: (sel) => (sel === '#trashSummary' ? el : null),
    window: { api: { libraryTrashSummary: () => { calls.count++; return apiImpl(); } } },
    setTimeout, clearTimeout,
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return { ctx, el, calls };
}
const resolved = (value) => () => Promise.resolve(value);
const GIB = 1024 * 1024 * 1024;

(async () => {
  // The owner's example, byte for byte (ROADMAP LIB-029).
  const ruRow = makeCtx('ru', ru, resolved({ count: 47, bytes: Math.round(1.2 * GIB) }));
  await ruRow.ctx.renderTrashSummary();
  eq('ru: owner example "47 файлов · 1,2 ГБ"', ruRow.el.textContent, '47 файлов · 1,2 ГБ');

  const enRow = makeCtx('en', en, resolved({ count: 47, bytes: Math.round(1.2 * GIB) }));
  await enRow.ctx.renderTrashSummary();
  eq('en: owner example "47 files · 1.2 GB"', enRow.el.textContent, '47 files · 1.2 GB');

  // Plural forms through the real CLDR machinery.
  const ruForms = [[1, '1 файл'], [2, '2 файла'], [21, '21 файл'], [47, '47 файлов'], [111, '111 файлов'], [0, '0 файлов']];
  for (const [n, text] of ruForms) {
    const row = makeCtx('ru', ru, resolved({ count: n, bytes: 0 }));
    await row.ctx.renderTrashSummary();
    eq(`ru plural ${n}`, row.el.textContent, `${text} · 0 Б`);
  }
  const enOne = makeCtx('en', en, resolved({ count: 1, bytes: 0 }));
  await enOne.ctx.renderTrashSummary();
  eq('en singular', enOne.el.textContent, '1 file · 0 B');

  // While main is counting, the row says so instead of showing a stale number.
  let release;
  const pending = makeCtx('ru', ru, () => new Promise((r) => { release = r; }));
  const pendingRun = pending.ctx.renderTrashSummary();
  eq('ru: counting placeholder while the answer is on its way', pending.el.textContent, 'Считаю…');
  release({ count: 3, bytes: 1024 });
  await pendingRun;
  eq('ru: placeholder replaced by the answer', pending.el.textContent, '3 файла · 1 КБ');

  const pendingEn = makeCtx('en', en, () => new Promise(() => {}));
  pendingEn.ctx.renderTrashSummary();
  eq('en: counting placeholder', pendingEn.el.textContent, 'Counting…');

  // Honest failure, not zeros.
  const failed = makeCtx('ru', ru, () => Promise.reject(new Error('ipc gone')));
  await failed.ctx.renderTrashSummary();
  eq('ru: honest failure text', failed.el.textContent, 'Не удалось посчитать');
  const failedEn = makeCtx('en', en, () => Promise.reject(new Error('ipc gone')));
  await failedEn.ctx.renderTrashSummary();
  eq('en: honest failure text', failedEn.el.textContent, 'Could not count');
  const badPayload = makeCtx('ru', ru, resolved(null));
  await badPayload.ctx.renderTrashSummary();
  eq('a missing payload is a failure, not "0 файлов"', badPayload.el.textContent, 'Не удалось посчитать');

  // Revision guard: a slow older answer must not overwrite a newer one.
  let slowRelease;
  const guarded = makeCtx('ru', ru, () => new Promise((r) => { slowRelease = r; }));
  const slowRun = guarded.ctx.renderTrashSummary();
  // Second render with an immediate answer while the first is still in flight.
  guarded.ctx.window.api.libraryTrashSummary = resolved({ count: 2, bytes: 0 });
  await guarded.ctx.renderTrashSummary();
  eq('newer answer lands first', guarded.el.textContent, '2 файла · 0 Б');
  slowRelease({ count: 999, bytes: GIB });
  await slowRun;
  eq('stale slower answer does not overwrite the row', guarded.el.textContent, '2 файла · 0 Б');

  // No row on screen: nothing is asked of main.
  const absent = makeCtx('ru', ru, resolved({ count: 1, bytes: 1 }));
  absent.ctx.$ = () => null;
  await absent.ctx.renderTrashSummary();
  ok('missing row element skips the IPC call', absent.calls.count === 0);

  // trashSignature: the O(1) change detector behind the config-changed refresh.
  const sigCtx = makeCtx('ru', ru, resolved({ count: 0, bytes: 0 }));
  const sig = (trash) => sigCtx.ctx.trashSignature(trash);
  const mk = (id, rev) => ({ item: { id, type: 'image', path: `/x/${id}.jpg` }, rev, removedAt: 1700000000000 + rev });
  const base = [mk('a', 1), mk('b', 2), mk('c', 3)];
  ok('unchanged trash compares equal', sig(base) === sig([mk('a', 1), mk('b', 2), mk('c', 3)]));
  ok('append changes the signature', sig(base) !== sig([...base, mk('d', 4)]));
  ok('restore of the last entry changes the signature', sig(base) !== sig(base.slice(0, 2)));
  ok('restore of a middle entry changes the signature', sig(base) !== sig([base[0], base[2]]));
  // Eviction at the cap: length stays, the newest group replaces the tail.
  const full = [];
  for (let i = 0; i < 500; i++) full.push(mk(`f${i}`, i + 1));
  const evicted = [...full.slice(3), mk('n1', 600), mk('n2', 601), mk('n3', 602)];
  ok('same-length eviction still changes the signature', full.length === evicted.length && sig(full) !== sig(evicted));
  ok('empty and missing trash compare equal', sig([]) === sig(undefined));

  console.log(`PASS trash-summary-row: ${passed} checks`);
})().catch((err) => { console.error(err); process.exit(1); });
