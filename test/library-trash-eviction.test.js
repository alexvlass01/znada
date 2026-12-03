'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const H = require('./helpers/main-harness');
const { makeTempDir } = require('./helpers/temp-dir');
const { idFor } = require('../src/library');
const { copyFileName } = require('../src/photo-import');

function load(profile, options) {
  const main = H.loadMain(profile, options);
  main.__test.loadConfig();
  main.__test.setMonitorsCache([{ id: 'test-monitor' }]);
  return main;
}

function seedOwnCopies(profile, count, mediaFolder) {
  H.writeJson(path.join(profile, 'config.json'), { monitors: {}, mediaFolder });
  const main = load(profile);
  const { root, trash } = main.__test.managedRoot();
  fs.mkdirSync(root, { recursive: true });
  const records = Array.from({ length: count }, (_, index) => {
    const file = path.join(root, `own-${index}.png`);
    fs.writeFileSync(file, `synthetic photo ${index}`);
    return { id: idFor(file), path: file, type: 'image', addedAt: index + 1 };
  });
  H.unloadMain();
  records[0].favorite = true;
  records[0].tags = ['kept in trash'];
  H.writeJson(path.join(profile, 'config.library.json'), {
    version: 1,
    library: Object.fromEntries(records.map((record) => [record.id, record])),
    trash: [],
  });
  return { records, root, trash };
}

async function remove(main, items) {
  const result = await main.invoke('library-remove-many', items, { confirm: false });
  assert.equal(result.error, null);
  assert.equal(result.removed, items.length);
  return result;
}

function files(folder) {
  return fs.existsSync(folder) ? fs.readdirSync(folder).sort() : [];
}

function contents(folder, name) {
  return fs.readFileSync(path.join(folder, name), 'utf8');
}

async function exerciseEviction({ leaveActive }) {
  const profile = H.makeTempProfile('trash-eviction');
  const { records, root, trash } = seedOwnCopies(profile, leaveActive ? 502 : 501);
  let main = load(profile);
  const older = records.slice(0, 500);
  const evicted = older[0];
  const recent = records[500];
  const other = records[501];
  const evictedName = path.basename(evicted.path);

  assert.equal((await remove(main, older)).evicted, 0);
  assert.equal(main.__test.getConfig().libraryTrash.length, 500);
  assert.equal((await main.invoke('library-hidden-list')).images.length, 500);
  assert.ok(older.every((item) => fs.existsSync(item.path)), 'ordinary trash protects every own copy');
  assert.deepEqual(files(trash), []);
  await delay(20);

  if (leaveActive) fs.writeFileSync(path.join(trash, evictedName), 'earlier bytes with the same basename');
  const result = await remove(main, [recent]);
  assert.equal(result.evicted, 500, 'the whole older action is evicted');
  assert.deepEqual(Object.keys(result.config.library), other ? [other.id] : []);
  assert.deepEqual(result.config.libraryTrash.map((entry) => entry.item.path), [recent.path]);
  assert.deepEqual(main.calls.trashed, [], 'no physical-delete API was used');

  const sweptName = 'own-0 (2).png';
  if (leaveActive) {
    assert.ok(older.every((item) => !fs.existsSync(item.path)));
    assert.equal(files(trash).length, 501);
    assert.equal(contents(trash, evictedName), 'earlier bytes with the same basename');
    assert.equal(contents(trash, sweptName), 'synthetic photo 0');
  } else {
    main.__test.gcWallpapers();
    assert.ok(older.every((item) => fs.existsSync(item.path)), 'empty-pool sweep guard holds');
    assert.deepEqual(files(trash), []);
  }

  H.unloadMain();
  main = load(profile);
  assert.deepEqual((await main.invoke('library-hidden-list')).images.map((item) => item.path), [recent.path]);
  assert.equal((await main.invoke('library-restore', [evicted.path])).restored, 0,
    'the ordinary Trash no longer knows the evicted record after restart');
  assert.equal((await main.invoke('library-restore', [recent.path])).restored, 1,
    'the committed removal still restores from ordinary Trash');
  assert.equal(contents(root, path.basename(recent.path)), 'synthetic photo 500');
  assert.deepEqual(main.calls.trashed, []);

  if (!leaveActive) {
    main.__test.gcWallpapers();
    assert.ok(older.every((item) => !fs.existsSync(item.path)));
    assert.equal(files(trash).length, 500, 'once the pool is nonempty the next sweep finds the files');
    assert.equal(contents(trash, evictedName), 'synthetic photo 0');
    assert.equal((await main.invoke('library-restore', [evicted.path])).restored, 0);
  }
  H.unloadMain();
}

async function exerciseArchivedRecovery() {
  const profile = H.makeTempProfile('trash-eviction-import');
  const anchor = makeTempDir('znada-trash-eviction-media-');
  const { records, root, trash } = seedOwnCopies(profile, 502, anchor);
  const target = records[0];
  const name = path.basename(target.path);
  let main = load(profile);
  assert.equal((await remove(main, records.slice(0, 500))).evicted, 0);
  await delay(20);
  fs.writeFileSync(path.join(trash, name), 'other bytes under the same filename');
  assert.equal((await remove(main, [records[500]])).evicted, 500);
  const chosen = path.join(trash, 'own-0 (2).png');
  const disconnected = `${anchor}-disconnected`;

  H.unloadMain();
  let selectedDuring = () => {};
  const dialogs = [];
  main = load(profile, { onOpenDialog: (dialog) => {
    dialogs.push(dialog);
    selectedDuring();
    return [chosen];
  } });
  fs.renameSync(anchor, disconnected);
  try {
    assert.equal(main.__test.managedRoot().state, 'unavailable');
    const unavailable = await main.invoke('library-add-images', true);
    assert.equal(unavailable.error, 'media_root_unavailable');
    assert.equal(unavailable.added, 0);
    assert.equal(dialogs.length, 0, 'no chooser opens without storage');
    assert.equal(fs.existsSync(anchor), false, 'no storage may be created on the disconnected path');
    assert.equal(contents(path.join(disconnected, path.basename(root), '.trash'), path.basename(chosen)), 'synthetic photo 0');
  } finally {
    fs.renameSync(disconnected, anchor);
  }

  selectedDuring = () => fs.renameSync(anchor, disconnected);
  try {
    assert.equal((await main.invoke('library-add-images', true)).error, 'media_root_unavailable');
    assert.equal(dialogs[0].defaultPath, root);
    assert.equal(fs.existsSync(anchor), false, 'selection is rechecked after the chooser closes');
  } finally {
    fs.renameSync(disconnected, anchor);
  }
  selectedDuring = () => {};

  // A conflicting name can fake the digest suffix and have the selected file's size.
  // Do not reuse it based on its name and size, or overwrite it during recovery.
  const original = fs.readFileSync(chosen);
  const hash = crypto.createHash('md5').update(original).digest('hex');
  const conflict = path.join(root, copyFileName(chosen, hash));
  const wrongBytes = Buffer.alloc(original.length, 7);
  fs.writeFileSync(conflict, wrongBytes);
  const refused = await main.invoke('library-add-images', true);
  assert.equal(refused.added, 0);
  assert.equal(refused.error, 'recovery_unavailable');
  assert.deepEqual(fs.readFileSync(conflict), wrongBytes);
  assert.deepEqual(fs.readFileSync(chosen), original);
  fs.renameSync(conflict, path.join(root, 'saved-conflict.png'));

  const imported = await main.invoke('library-add-images', true);
  assert.equal(imported.added, 1);
  const recovered = Object.values(imported.config.library).find((item) => item.id !== records[501].id);
  assert.ok(recovered);
  assert.equal(path.dirname(recovered.path), root);
  assert.equal(fs.readFileSync(recovered.path, 'utf8'), 'synthetic photo 0');
  assert.notEqual(recovered.id, target.id, 'this is a fresh import without the evicted record');
  assert.equal(recovered.favorite, false);
  assert.deepEqual(recovered.tags, []);
  assert.equal(contents(trash, name), 'other bytes under the same filename');
  assert.equal(fs.readFileSync(chosen, 'utf8'), 'synthetic photo 0', 'import only copies the selected file');
  assert.equal((await main.invoke('library-add-images', true)).added, 0, 'repeated selection adds nothing');
  assert.deepEqual(main.calls.trashed, []);

  H.unloadMain();
  main = load(profile);
  assert.equal(main.__test.getConfig().library[recovered.id].path, recovered.path);
  assert.equal(fs.readFileSync(recovered.path, 'utf8'), 'synthetic photo 0');
  H.unloadMain();
}

async function exerciseRecoveryPicker() {
  const profile = H.makeTempProfile('trash-recovery-picker');
  const { records, root } = seedOwnCopies(profile, 501);
  const evicted = records[0];
  const recent = records[500];
  let chosen = [];
  const dialogs = [];
  const options = { onOpenDialog: (dialog) => { dialogs.push(dialog); return chosen; } };
  let main = load(profile);
  assert.equal((await remove(main, records.slice(0, 500))).evicted, 0);
  await delay(20);
  assert.equal((await remove(main, [recent])).evicted, 500);
  H.unloadMain();

  main = load(profile, options);
  assert.equal((await main.invoke('library-add-images', true)).added, 0);
  assert.equal(dialogs[0].defaultPath, root);
  const external = H.writeImage(path.join(profile, 'outside.png'));
  chosen = [evicted.path, recent.path, external];
  const recovered = await main.invoke('library-add-images', true);
  assert.equal(recovered.added, 1, 'recover the selected evicted file only');
  assert.equal(recovered.config.library[evicted.id].path, evicted.path, 'keep the selected file in place');
  assert.deepEqual(recovered.config.libraryTrash.map((entry) => entry.item.id), [recent.id]);
  assert.equal(fs.readFileSync(evicted.path, 'utf8'), 'synthetic photo 0');
  assert.equal(root, path.dirname(evicted.path));
  assert.equal((await main.invoke('library-add-images', true)).added, 0, 'repeated selection adds nothing');
  H.unloadMain();

  main = load(profile);
  assert.equal(main.__test.getConfig().library[evicted.id].path, evicted.path);
  assert.equal((await main.invoke('library-restore', [recent.path])).restored, 1);
  assert.deepEqual(main.calls.trashed, []);
  H.unloadMain();
}

(async () => {
  await exerciseEviction({ leaveActive: false });
  console.log('  ok 501 copies in two actions: empty pool, restart and ordinary Trash restore');
  await exerciseEviction({ leaveActive: true });
  console.log('  ok 502 copies: nonempty pool, no-clobber sweep and restart');
  await exerciseArchivedRecovery();
  console.log('  ok archived recovery after restart, storage reconnect and name conflict');
  await exerciseRecoveryPicker();
  console.log('  ok explicit recovery from the empty pool preserves the regular trash');
})().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => H.unloadMain());
