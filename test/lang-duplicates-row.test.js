'use strict';

// LIB-030. The language switch on the settings page: the "identical files" summary line
// keeps its old language until the next IPC push from main, because only
// renderLibraryChecksRow draws it. The BUG-055/BUG-056 harness pattern: run the real
// renderer functions with a stand-in DOM and verify the text follows the language.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'renderer', 'renderer.js'), 'utf8').split('\r\n').join('\n');

let passed = 0;
function ok(name, condition) {
  assert.ok(condition, name);
  console.log(`  ✓ ${name}`);
  passed++;
}

// Same brace-matched extractor as test/live-language-settings.test.js.
function functionSource(name) {
  const start = source.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(start >= 0, `missing function ${name}`);
  const bodyStart = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start + 1, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

function element() {
  const classes = new Set();
  return {
    children: [], textContent: '', title: '', className: '', hidden: false,
    classes,
    classList: { toggle(name, active) {
      if (active) classes.add(name);
      else classes.delete(name);
    } },
    addEventListener(name, listener) { this[name] = listener; },
    set innerHTML(_v) { this.children = []; },
    appendChild(child) { this.children.push(child); return child; },
    removeAttribute() {},
    get text() {
      return this.textContent + this.children.map((c) => c.text).join('');
    },
  };
}

const DICTS = {
  de: { 'libraryChecks.checking': 'Wird geprüft…', 'libraryChecks.copiesCount': 'Zusätzliche Kopien: 2',
    'libraryChecks.noneFound': 'Keine zusätzlichen Kopien' },
  uk: { 'libraryChecks.checking': 'Перевірка…', 'libraryChecks.copiesCount': 'Зайві копії: 2',
    'libraryChecks.noneFound': 'Зайвих копій немає' },
};
let lang = 'de';
const dom = {
  '#duplicatesRow': element(),
  '#duplicatesSummary': element(),
  '#btnOpenDuplicates': element(),
};
const summaryWithCopies = { enabled: true, running: false, checked: true, copies: 2, groups: 1, fresh: 0 };

const ctx = {
  $: (sel) => dom[sel] || null,
  t: (key) => DICTS[lang][key] || key,
  activePage: 'prefs', // the checks row lives on the settings page, as the trash row does
  libraryChecksSummary: summaryWithCopies, // the last answer from main — what a re-render reads
};
vm.createContext(ctx);
vm.runInContext([
  functionSource('renderLibraryChecksRow'),
  functionSource('refreshTexts'),
].join('\n'), ctx);

console.log('live language switch re-renders the identical-files row (LIB-030)');

// The refresh helpers that refreshTexts calls are vm stubs for this harness.
for (const name of ['applyI18n', 'applyThemeToUI', 'renderCloudAccount', 'buildMonitorMap', 'updateSingleWallRow',
  'renderPreviews', 'renderHome', 'updateShortcutButtons', 'renderUpdate', 'renderSmartPanel',
  'renderAboutVersion', 'renderEventLog', 'renderMediaFolderRow', 'renderTrashSummary',
  'closeLibPopup', 'syncSelectionUI']) {
  ctx[name] = () => {};
}
ctx.WhatsNewDialog = { close() {} };
ctx.currentTheme = 'light';

(async () => {
  ctx.renderLibraryChecksRow(ctx.libraryChecksSummary);
  ok('starts in the first language', dom['#duplicatesSummary'].textContent === 'Zusätzliche Kopien: 2');

  lang = 'uk';
  ctx.refreshTexts();
  ok('the identical-files row follows the new language',
    dom['#duplicatesSummary'].textContent === 'Зайві копії: 2');

  // renderLibraryChecksRow(null) would draw the permanent "checking…" placeholder (s = {}),
  // so the language refresh must not call it without a summary in hand.
  ctx.libraryChecksSummary = null;
  ctx.renderLibraryChecksRow = null; // any call now throws
  dom['#duplicatesSummary'].textContent = 'Zusätzliche Kopien: 2'; // back to the stale language
  lang = 'de';
  try {
    ctx.refreshTexts();
    ok('without a summary the row is left alone (no permanent "checking…")',
      dom['#duplicatesSummary'].textContent === 'Zusätzliche Kopien: 2');
  } finally {
    ctx.renderLibraryChecksRow = vm.runInContext(functionSource('renderLibraryChecksRow'), ctx);
  }

  // Off the settings page the row is not on screen; nothing may be drawn over it.
  ctx.libraryChecksSummary = summaryWithCopies;
  ctx.activePage = 'library';
  dom['#duplicatesSummary'].textContent = '';
  lang = 'uk';
  ctx.refreshTexts();
  ok('off the settings page the row is not re-drawn', dom['#duplicatesSummary'].textContent === '');

  console.log(`\n${passed} passed`);
})().catch((err) => { console.error(err); process.exit(1); });
