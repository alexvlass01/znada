'use strict';

// LIB-033. The Library's "Filters" buttons, run as the real renderer functions in a vm with a
// small fake page: the dot means "not your usual set", "Remember" writes the ticks through the
// settings channel and puts the dot out at once, and the row opens only while the ticks differ.
// Plain Node: `node test/library-kind-footer.test.js`.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const renderer = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
let passed = 0;
function check(name, fn) {
  return Promise.resolve(fn()).then(() => { console.log(`  ✓ ${name}`); passed++; });
}

// Brace-matched source of one renderer function, as the other renderer tests take it.
function functionSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing function ${name}`);
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}
function constSource(source, name) {
  const m = source.match(new RegExp(`^const ${name} = [^;]+;`, 'm'));
  assert.ok(m, `missing const ${name}`);
  return m[0];
}

// Values made inside the vm are compared by content: their arrays come from another realm.
const plain = (v) => JSON.parse(JSON.stringify(v));

function element(extra = {}) {
  const classes = new Set();
  return {
    hidden: false, dataset: {}, tabIndex: 0,
    classList: {
      add: (c) => classes.add(c), remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => { if (on === undefined ? !classes.has(c) : on) classes.add(c); else classes.delete(c); },
    },
    ...extra,
  };
}

function page(saved) {
  const inputs = ['photo', 'gif', 'video'].map((kind) => element({ dataset: { kind }, checked: true, disabled: false }));
  const buttons = [element(), element()];
  const nodes = {
    '#libFilterToggle': element(),
    '#libFilterPopover': element({ matches: () => false }),
    '#libFilterCount': element(),
    '#libKindFooter': element({ querySelectorAll: () => buttons }),
  };
  const sent = [];
  const ctx = {
    LIB: { filter: 'all', folderPath: null },
    KIND: { on: saved.slice(), saved: saved.slice() },
    config: { libraryKinds: saved.slice() },
    kindSaving: false,
    sent,
    $: (sel) => nodes[sel],
    document: { querySelectorAll: () => inputs },
    console: { warn() {} },
    setTimeout: (fn) => { fn(); return 0; },
    window: {
      LibraryKind: require('../renderer/library-kind'),
      api: { setConfig: async (patch) => { sent.push(patch); return { libraryKinds: patch.libraryKinds.slice() }; } },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(constSource(renderer, 'KIND_SAVED_HOLD_MS'), ctx);
  for (const name of ['kindFilterApplies', 'setKindActive', 'renderKindFooter', 'renderLibFilterButton']) {
    vm.runInContext(functionSource(renderer, name), ctx);
  }
  vm.runInContext('async ' + functionSource(renderer, 'rememberKinds'), ctx);
  return { ctx, nodes, inputs, buttons };
}

(async () => {
  console.log('\nLibrary filters: usual set (LIB-033)\n');

  await check('on the usual set: no dot, the row stays folded, its buttons are out of the tab order', () => {
    const { ctx, nodes, buttons } = page(['photo', 'gif', 'video']);
    ctx.renderLibFilterButton();
    assert.strictEqual(nodes['#libFilterCount'].hidden, true);
    assert.strictEqual(nodes['#libKindFooter'].classList.contains('open'), false);
    assert.ok(buttons.every((b) => b.tabIndex === -1));
  });

  await check('a usual set of photos only is not "changed": no dot while you are on it', () => {
    const { ctx, nodes } = page(['photo']);
    ctx.renderLibFilterButton();
    assert.strictEqual(nodes['#libFilterCount'].hidden, true);
  });

  await check('a tick away from the usual set lights the dot and opens the row, "Remember" wide', () => {
    const { ctx, nodes, buttons } = page(['photo', 'gif', 'video']);
    ctx.KIND.on = ['photo', 'gif'];
    ctx.renderLibFilterButton();
    assert.strictEqual(nodes['#libFilterCount'].hidden, false);
    assert.strictEqual(nodes['#libKindFooter'].classList.contains('open'), true);
    assert.strictEqual(nodes['#libKindFooter'].dataset.active, 'save');
    assert.ok(buttons.every((b) => b.tabIndex === 0));
  });

  for (const [name, assertChanged] of [
    ['lights the dot', (nodes) => assert.strictEqual(nodes['#libFilterCount'].hidden, false)],
    ['opens the Remember/Reset row', (nodes) => assert.strictEqual(nodes['#libKindFooter'].classList.contains('open'), true)],
  ]) {
    await check(`replacing Video with GIF while keeping Photo ${name}`, () => {
      const { ctx, nodes } = page(['photo', 'video']);
      ctx.KIND.on = ['photo', 'gif'];
      ctx.renderLibFilterButton();
      assertChanged(nodes);
    });
  }

  await check('"Remember" sends exactly the ticks, takes the stored answer as usual, and folds the row', async () => {
    const { ctx, nodes } = page(['photo', 'gif', 'video']);
    ctx.KIND.on = ['photo', 'video'];
    ctx.renderLibFilterButton();
    await ctx.rememberKinds();
    assert.deepStrictEqual(plain(ctx.sent), [{ libraryKinds: ['photo', 'video'] }]);
    assert.deepStrictEqual(plain(ctx.KIND.saved), ['photo', 'video']);
    assert.strictEqual(nodes['#libFilterCount'].hidden, true, 'the dot went out');
    assert.strictEqual(nodes['#libKindFooter'].classList.contains('open'), false, 'the row folded');
    assert.strictEqual(ctx.kindSaving, false);
  });

  await check('a refused "Remember" keeps the old usual set and leaves the row open', async () => {
    const { ctx, nodes } = page(['photo', 'gif', 'video']);
    ctx.window.api.setConfig = async () => { throw new Error('E_SETTINGS_REJECTED'); };
    ctx.KIND.on = ['video'];
    ctx.renderLibFilterButton();
    await ctx.rememberKinds();
    assert.deepStrictEqual(plain(ctx.KIND.saved), ['photo', 'gif', 'video']);
    assert.strictEqual(nodes['#libFilterCount'].hidden, false);
    assert.strictEqual(nodes['#libKindFooter'].classList.contains('open'), true);
    assert.strictEqual(ctx.kindSaving, false);
  });

  console.log(`\nLibrary filters usual set PASS: ${passed} checks`);
})().catch((err) => { console.error(err); process.exit(1); });
