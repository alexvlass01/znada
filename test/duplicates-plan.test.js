'use strict';

// LIB-034. The decisions behind the identical-files window. The two safety rules come
// first: a group never loses its last copy, and a copy on the desktop never leaves.

const assert = require('assert');
const plan = require('../src/duplicates-plan');

let passed = 0;
function ok(name, fn) {
  try { fn(); passed += 1; } catch (err) { console.error('FAIL', name); throw err; }
}

const file = (p, extra = {}) => ({ path: p, ...extra });
const group = (files, size = 1000, rule = 'smart') => plan.buildGroups([{ size, files }], rule)[0];

ok('a group of one copy is not a group', () => {
  assert.deepStrictEqual(plan.buildGroups([{ size: 5, files: [file('C:\\a\\x.jpg')] }], 'smart'), []);
  assert.deepStrictEqual(plan.buildGroups([{ size: 5, files: [file('C:\\a\\x.jpg'), null, {}] }], 'smart'), []);
});

ok('the chosen copy stays and every other one leaves', () => {
  const g = group([file('C:\\a\\x.jpg'), file('C:\\b\\x.jpg'), file('C:\\c\\x.jpg')]);
  const p = plan.planGroup(g, 'c:\\b\\x.jpg');
  assert.deepStrictEqual(p.keep.map((f) => f.path), ['C:\\b\\x.jpg']);
  assert.deepStrictEqual(p.remove.map((f) => f.path), ['C:\\a\\x.jpg', 'C:\\c\\x.jpg']);
});

ok('a choice naming no copy of the group falls back to the suggestion, never to nothing', () => {
  const g = group([file('C:\\a\\x (2).jpg'), file('C:\\a\\x.jpg')]);
  const p = plan.planGroup(g, 'C:\\elsewhere\\x.jpg');
  assert.deepStrictEqual(p.keep.map((f) => f.path), ['C:\\a\\x.jpg']);
  assert.strictEqual(p.remove.length, 1);
});

ok('a copy on the desktop stays even when another copy is chosen', () => {
  const g = group([file('C:\\a\\x.jpg', { assigned: true }), file('C:\\b\\x.jpg'), file('C:\\c\\x.jpg')]);
  const p = plan.planGroup(g, 'C:\\c\\x.jpg');
  assert.deepStrictEqual(p.keep.map((f) => f.path).sort(), ['C:\\a\\x.jpg', 'C:\\c\\x.jpg']);
  assert.deepStrictEqual(p.remove.map((f) => f.path), ['C:\\b\\x.jpg']);
  assert.ok(plan.staysIn(g, 'C:\\c\\x.jpg', g.files[0]), 'the chip of the desktop copy says it stays');
  assert.ok(!plan.staysIn(g, 'C:\\c\\x.jpg', g.files[1]));
});

ok('nothing leaves when every other copy is on the desktop', () => {
  const g = group([file('C:\\a\\x.jpg', { assigned: true }), file('C:\\b\\x.jpg', { assigned: true })]);
  assert.strictEqual(plan.planGroup(g, 'C:\\a\\x.jpg'), null);
  assert.deepStrictEqual(plan.totals([g], {}, {}), { copies: 0, bytes: 0, plans: [] });
});

ok('no choice whatsoever can empty a group', () => {
  const g = group([file('C:\\a\\1.jpg'), file('C:\\a\\2.jpg'), file('C:\\a\\3.jpg')]);
  for (const choice of [undefined, '', 'nope', 'c:\\a\\1.jpg', 'C:\\A\\3.JPG']) {
    const p = plan.planGroup(g, choice);
    assert.ok(p.keep.length >= 1, `choice ${choice}`);
    assert.strictEqual(p.keep.length + p.remove.length, 3);
  }
});

ok('smart keeps what the user invested in, then their own file over Znada\'s copy', () => {
  const pick = (files) => plan.suggestKeep(files, 'smart').path;
  assert.strictEqual(pick([file('A\\x.jpg'), file('B\\x.jpg', { favorite: true })]), 'B\\x.jpg');
  assert.strictEqual(pick([file('A\\x.jpg', { tags: 3 }), file('B\\x.jpg', { assigned: true })]), 'B\\x.jpg');
  assert.strictEqual(pick([file('W\\wp-1.jpg', { own: true }), file('U\\x.jpg')]), 'U\\x.jpg');
  assert.strictEqual(pick([file('U\\x (2).jpg'), file('U\\x.jpg')]), 'U\\x.jpg');
  assert.strictEqual(pick([file('U\\x - Copy.jpg'), file('U\\y.jpg')]), 'U\\y.jpg');
  assert.strictEqual(pick([file('U\\a.jpg'), file('U\\b.jpg')]), 'U\\a.jpg', 'a tie keeps main\'s order');
});

ok('oldest and newest go by the date the copy entered the library', () => {
  const files = [file('A', { addedAt: 20 }), file('B', { addedAt: 10 }), file('C', { modifiedAt: 30 })];
  assert.strictEqual(plan.suggestKeep(files, 'oldest').path, 'B');
  assert.strictEqual(plan.suggestKeep(files, 'newest').path, 'C');
  assert.strictEqual(plan.suggestKeep([], 'newest'), null);
});

ok('names that mark a second copy', () => {
  for (const n of ['x (2).jpg', 'x - Copy.png', 'x - копия.jpg', 'x copy.jpg', 'x_copy 3.jpg', 'x - Copy (2).jpg']) {
    assert.ok(plan.isCopyName(n), n);
  }
  for (const n of ['x.jpg', 'copycat.jpg', '2024 (summer).jpg', 'x2.jpg']) assert.ok(!plan.isCopyName(n), n);
});

ok('labels show what tells the copies apart', () => {
  const far = plan.labelsOf(['C:\\Pics\\Trips\\x.jpg', 'C:\\Pics\\Phone\\Camera\\x.jpg']);
  assert.deepStrictEqual(far.map((l) => l.short), ['Trips', 'Phone\\Camera']);
  assert.strictEqual(far[1].dir, 'C:\\Pics\\Phone\\Camera');
  const near = plan.labelsOf(['C:\\Pics\\x.jpg', 'C:\\Pics\\x (2).jpg']);
  assert.deepStrictEqual(near.map((l) => l.short), ['x.jpg', 'x (2).jpg'], 'same folder: the file names');
  assert.deepStrictEqual(far.map((l) => l.where), ['Trips', 'Phone\\Camera'], 'a row names the differing part');
  assert.deepStrictEqual(near.map((l) => l.where), ['Pics', 'Pics'], 'same folder: the folder by name');
  const deep = plan.labelsOf(['D:\\a\\x.jpg', 'D:\\b\\' + 'very-long-folder-name\\'.repeat(3) + 'x.jpg']);
  assert.ok(deep[1].short.startsWith('…') && deep[1].short.length === 28);
  assert.deepStrictEqual(plan.labelsOf(['C:\\A\\x.jpg', 'c:\\a\\B\\x.jpg']).map((l) => l.short), ['A', 'B'],
    'folders compare without case, as Windows does');
});

ok('the group id survives a refresh in any order', () => {
  const a = group([file('C:\\b\\x.jpg'), file('C:\\a\\x.jpg')]);
  const b = group([file('C:\\A\\x.jpg'), file('C:\\b\\x.jpg')]);
  assert.strictEqual(a.id, b.id);
});

ok('totals count copies and bytes, skip unticked groups and follow choices', () => {
  const g1 = group([file('C:\\a\\1.jpg'), file('C:\\b\\1.jpg'), file('C:\\c\\1.jpg')], 100);
  const g2 = group([file('C:\\a\\2.jpg'), file('C:\\b\\2.jpg')], 50);
  const all = plan.totals([g1, g2], {}, {});
  assert.strictEqual(all.copies, 3);
  assert.strictEqual(all.bytes, 250);
  assert.deepStrictEqual(all.plans.map((p) => p.id), [g1.id, g2.id]);
  const some = plan.totals([g1, g2], { [g2.id]: 'c:\\b\\2.jpg' }, { [g1.id]: true });
  assert.strictEqual(some.copies, 1);
  assert.deepStrictEqual(some.plans[0].remove.map((f) => f.path), ['C:\\a\\2.jpg']);
});

ok('saved preferences are cleaned; deleting from disk needs the switch', () => {
  assert.deepStrictEqual(plan.normalizePrefs(null), { view: 'tiles', rule: 'smart', mode: 'library' });
  assert.deepStrictEqual(plan.normalizePrefs({ view: 'rows', rule: 'newest', mode: 'disk' }),
    { view: 'rows', rule: 'newest', mode: 'library' });
  assert.strictEqual(plan.normalizePrefs({ mode: 'disk' }, { diskAvailable: true }).mode, 'disk');
  assert.deepStrictEqual(plan.normalizePrefs({ view: 'grid', rule: 'random' }),
    { view: 'tiles', rule: 'smart', mode: 'library' });
});

ok('menu columns fill evenly', () => {
  const cols = (n, w) => plan.balanceColumns(n, w);
  assert.strictEqual(cols(3, 1200), 3);
  assert.strictEqual(cols(1, 1200), 1);
  assert.strictEqual(cols(5, 2000), 3, '5 = 3 + 2, never 4 + 1');
  assert.strictEqual(cols(8, 2000), 4);
  assert.strictEqual(cols(3, 600), 2, 'two fit, so 2 + 1');
  assert.strictEqual(cols(3, 100), 1);
  assert.strictEqual(cols(0, 0), 1);
});

// The window is wired by <script> tags: the plan and the window must be on the page before
// renderer.js asks for them, and the window's sheet must be linked.
ok('the page loads the plan and the window before renderer.js', () => {
  const fs = require('fs');
  const path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const at = (needle) => {
    const i = html.indexOf(needle);
    assert.ok(i >= 0, `${needle} is on the page`);
    return i;
  };
  const main = at('<script src="renderer.js"></script>');
  assert.ok(at('<script src="../src/duplicates-plan.js"></script>') < main);
  assert.ok(at('<script src="duplicates-window.js"></script>') < main);
  at('<link rel="stylesheet" href="duplicates-window.css" />');
});

// The identical files used to be a Library view (LIB-030). The window replaced it; a view
// left behind would be a second, older way to the same files with no "keep" rules.
ok('the old Library view of identical files is gone', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  assert.ok(!/filter\s*===?\s*'duplicates'|LIB\.filter\s*=\s*'duplicates'/.test(src));
  assert.ok(/function openDuplicatesView\(/.test(src), 'Settings and the notification still open it');
});

console.log(`duplicates-plan: ${passed} passed`);
