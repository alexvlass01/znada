'use strict';

// LIB-029. The settings row "Library trash" shows how many records the trash holds
// and how much the still-existing files behind those records weigh. These tests pin
// the aggregation rules the row is built on:
//   - the count is the number of trash RECORDS (a folder record is one record);
//   - the weight is the sum of existing FILES behind image records, stat'd fresh —
//     a cached .size is not trusted, a gone file adds nothing and never throws;
//   - a folder record is not walked: removing a folder writes its descendants into
//     the trash as their own records (src/library-removal.js), so walking it would
//     count the same photos twice;
//   - one file in two path spellings weighs once (src/path-key.js identity);
//   - thousands of records run with bounded concurrency, never one big sync loop.
//
// Run: node test/library-trash-summary.test.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createTrashSummary, CONCURRENCY } = require('../src/library-trash-summary');
const { makeTempDir } = require('./helpers/temp-dir');

let passed = 0;
const ok = (n, c) => { assert.ok(c, n); console.log('  ✓ ' + n); passed++; };
const eq = (n, actual, expected) => { assert.deepStrictEqual(actual, expected, n); console.log('  ✓ ' + n); passed++; };

const entry = (p, extra = {}) => ({
  item: { id: `id-${p}`, type: 'image', path: p, ...extra },
  removedAt: 1700000000000,
  rev: 2,
});

(async () => {
  const root = makeTempDir('znada-trash-summary-');
  try {
    const fileA = path.join(root, 'a.jpg');
    const fileB = path.join(root, 'b.png');
    const folder = path.join(root, 'folder');
    const inside = path.join(folder, 'inside.jpg');
    fs.writeFileSync(fileA, Buffer.alloc(1000));
    fs.writeFileSync(fileB, Buffer.alloc(2500));
    fs.mkdirSync(folder);
    fs.writeFileSync(inside, Buffer.alloc(9000));

    const real = createTrashSummary({ stat: (p) => fs.promises.stat(p) });

    eq('empty trash', await real.summarize([]), { count: 0, bytes: 0 });
    eq('missing trash list', await real.summarize(undefined), { count: 0, bytes: 0 });
    eq('non-array trash', await real.summarize({ length: 2 }), { count: 0, bytes: 0 });

    eq('two existing files weigh their bytes',
      await real.summarize([entry(fileA), entry(fileB)]), { count: 2, bytes: 3500 });

    eq('a gone file stays a record but adds no bytes',
      await real.summarize([entry(fileA), entry(path.join(root, 'gone.jpg'))]),
      { count: 2, bytes: 1000 });

    eq('a folder record counts once and is not walked',
      await real.summarize([entry(folder, { type: 'folder' })]), { count: 1, bytes: 0 });

    eq('folder contents weigh through their own records',
      await real.summarize([entry(folder, { type: 'folder' }), entry(inside)]),
      { count: 2, bytes: 9000 });

    eq('an image record pointing at a directory adds no bytes',
      await real.summarize([entry(folder)]), { count: 1, bytes: 0 });

    // pathKey folds separators and case, so two spellings of one file are one weight.
    const altSpelling = fileA.replace(/\//g, '\\');
    eq('one file in two spellings weighs once but stays two records',
      await real.summarize([entry(fileA), entry(altSpelling)]), { count: 2, bytes: 1000 });
    eq('case-different spelling of one file weighs once',
      await real.summarize([entry(fileA), entry(fileA.toUpperCase())]), { count: 2, bytes: 1000 });

    eq('malformed entries are skipped without throwing',
      await real.summarize([null, undefined, {}, { item: null }, { item: { type: 'image' } },
        { item: { type: 'image', path: '' } }, { item: { type: 'image', path: 42 } }, 'junk']),
      { count: 0, bytes: 0 });

    // A cached .size on the record is not the answer: the file may be gone or replaced.
    eq('a stale cached size does not replace a fresh stat',
      await real.summarize([entry(fileA, { size: 999999 })]), { count: 1, bytes: 1000 });
    eq('a cached size does not resurrect a gone file',
      await real.summarize([entry(path.join(root, 'gone.jpg'), { size: 999999 })]),
      { count: 1, bytes: 0 });

    // Unreadable file: the stat error is swallowed per file, the rest still counts.
    const denied = createTrashSummary({
      stat: async (p) => {
        if (p === '/x/denied.jpg') { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; }
        return { isFile: () => true, size: 10 };
      },
    });
    eq('an unreadable file does not drop the whole count',
      await denied.summarize([entry('/x/denied.jpg'), entry('/x/ok.jpg')]), { count: 2, bytes: 10 });

    const weird = createTrashSummary({
      stat: async () => ({ isFile: () => true, size: NaN }),
    });
    eq('a non-finite stat size adds nothing',
      await weird.summarize([entry('/x/nan.jpg')]), { count: 1, bytes: 0 });
    const negative = createTrashSummary({
      stat: async () => ({ isFile: () => true, size: -5 }),
    });
    eq('a negative stat size adds nothing',
      await negative.summarize([entry('/x/neg.jpg')]), { count: 1, bytes: 0 });

    // Thousands of records: bounded concurrency, one stat per unique path, correct sum.
    const MANY = 3000;
    let active = 0;
    let maxActive = 0;
    let calls = 0;
    const many = createTrashSummary({
      stat: async () => {
        calls++;
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => { setTimeout(r, 1); });
        active--;
        return { isFile: () => true, size: 7 };
      },
    });
    const manyEntries = [];
    for (let i = 0; i < MANY; i++) manyEntries.push(entry(`/x/p${i}.jpg`));
    // Duplicate spellings must not cause a second stat of the same file.
    manyEntries.push(entry('/x/p0.jpg'.replace(/\//g, '\\')));
    const t0 = Date.now();
    const manyResult = await many.summarize(manyEntries);
    eq('3000 records count and weigh correctly', manyResult, { count: MANY + 1, bytes: MANY * 7 });
    ok('one stat per unique path', calls === MANY);
    ok(`concurrency bounded by ${CONCURRENCY} (saw ${maxActive})`, maxActive > 0 && maxActive <= CONCURRENCY);
    ok(`3000 records finish without a UI-scale delay (${Date.now() - t0} ms)`, Date.now() - t0 < 10000);

    console.log(`PASS library-trash-summary: ${passed} checks`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
