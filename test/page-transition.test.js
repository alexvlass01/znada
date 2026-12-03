'use strict';

// DESIGN-010q. Smooth page transitions across Home / Library / Appearance / Settings
// (variant 5A). Verifies directional vectors, Settings motion, reduced-motion instant
// fallback, ghost DOM isolation (stripping ids and `.view`), rapid click cancellation,
// and integration hooks in renderer/index.html and renderer/renderer.js.
//
// Run: node test/page-transition.test.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const PageTransition = require('../renderer/page-transition');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').split('\r\n').join('\n');

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

ok('directionBetween follows the title-bar tab order and returns 0 for Settings', () => {
  assert.strictEqual(PageTransition.directionBetween('home', 'library'), 1);
  assert.strictEqual(PageTransition.directionBetween('library', 'design'), 1);
  assert.strictEqual(PageTransition.directionBetween('home', 'design'), 1);
  assert.strictEqual(PageTransition.directionBetween('design', 'library'), -1);
  assert.strictEqual(PageTransition.directionBetween('library', 'home'), -1);
  assert.strictEqual(PageTransition.directionBetween('home', 'prefs'), 0);
  assert.strictEqual(PageTransition.directionBetween('prefs', 'library'), 0);
});

ok('tab-to-tab specs slide in the direction of navigation (5A)', () => {
  const right = PageTransition.specFor('home', 'library');
  assert.strictEqual(right.outOpts.duration, 210);
  assert.strictEqual(right.inOpts.duration, 270);
  assert.ok(right.inFrames[0].transform.includes('translateX(46px)'));
  assert.ok(right.outFrames[2].transform.includes('translateX(-38px)'));

  const left = PageTransition.specFor('design', 'home');
  assert.ok(left.inFrames[0].transform.includes('translateX(-46px)'));
  assert.ok(left.outFrames[2].transform.includes('translateX(38px)'));
});

ok('Settings opens from above and closes upward with depth scale', () => {
  const open = PageTransition.specFor('home', 'prefs');
  assert.strictEqual(open.inOpts.duration, 270);
  assert.ok(open.inFrames[0].transform.includes('translateY(-22px)'));
  assert.ok(open.outFrames[2].transform.includes('scale(0.978)'));

  const close = PageTransition.specFor('prefs', 'home');
  assert.strictEqual(close.outOpts.duration, 190);
  assert.strictEqual(close.inOpts.duration, 260);
  assert.ok(close.outFrames[1].transform.includes('translateY(-18px)'));
  assert.ok(close.inFrames[0].transform.includes('scale(0.98)'));
});

function makeFakeElement(tagName, { id = '', classes = [], hidden = false, rect = null } = {}) {
  const classSet = new Set(classes);
  const attrs = new Map();
  if (id) attrs.set('id', id);
  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    hidden,
    style: {},
    children: [],
    parentNode: null,
    animations: [],
    muted: false,
    paused: false,
    pause() { this.paused = true; },
    classList: {
      contains: (c) => classSet.has(c),
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => attrs.get(k),
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
    },
    getBoundingClientRect: () => rect || { top: 44, left: 0, width: 1124, height: 688 },
    animate(frames, options) {
      const anim = {
        frames,
        options,
        cancelled: false,
        onfinish: null,
        oncancel: null,
        cancel() {
          this.cancelled = true;
          if (this.oncancel) this.oncancel();
        },
        finish() {
          if (this.onfinish) this.onfinish();
        },
      };
      this.animations.push(anim);
      return anim;
    },
    cloneNode(deep) {
      const copy = makeFakeElement(tagName, {
        id: attrs.get('id') || '',
        classes: [...classSet],
        hidden: this.hidden,
        rect,
      });
      if (deep) {
        this.children.forEach((c) => copy.appendChild(c.cloneNode(true)));
      }
      return copy;
    },
  };
  return el;
}

function makeFakeEnv({ reduced = false } = {}) {
  const body = makeFakeElement('body');
  const page = makeFakeElement('main', {
    classes: ['page'],
    rect: { top: 44, left: 0, width: 1124, height: 688 },
  });
  page.scrollTop = 120;
  page.clientHeight = 688;

  const home = makeFakeElement('section', {
    id: 'viewHome',
    classes: ['view'],
    hidden: false,
    rect: { top: 66, left: 26, width: 1062, height: 640 },
  });
  const nested = makeFakeElement('div', { id: 'homeMonitors' });
  nested.setAttribute('tabindex', '0');
  const video = makeFakeElement('video', { id: 'demoVid' });
  home.appendChild(nested);
  home.appendChild(video);

  const library = makeFakeElement('section', {
    id: 'viewLibrary',
    classes: ['view'],
    hidden: true,
    rect: { top: 66, left: 26, width: 1062, height: 640 },
  });
  const prefs = makeFakeElement('section', {
    id: 'viewPrefs',
    classes: ['view'],
    hidden: true,
    rect: { top: 66, left: 152, width: 820, height: 640 },
  });

  page.appendChild(home);
  page.appendChild(library);
  page.appendChild(prefs);
  body.appendChild(page);

  const viewsById = { viewHome: home, viewLibrary: library, viewPrefs: prefs };
  const env = {
    innerWidth: 1124,
    matchMedia: () => ({ matches: reduced }),
    document: {
      body,
      createElement: (tag) => makeFakeElement(tag),
      getElementById: (id) => viewsById[id] || null,
      querySelector: (sel) => (sel === '.page' ? page : null),
    },
  };
  return { env, body, page, home, library, prefs };
}

ok('begin clones outgoing view safely (strips ids, .view class, pauses video) and commit animates', () => {
  const { env, body, page, home, library } = makeFakeEnv();
  const ctrl = PageTransition.createController(env);

  const snapshot = ctrl.begin('home', 'library');
  assert.ok(snapshot, 'snapshot is created');
  assert.strictEqual(body.children.length, 2, 'ghost host appended to body');
  assert.strictEqual(snapshot.host.getAttribute('aria-hidden'), 'true');
  assert.strictEqual(page.style.overflowX, 'clip');

  const clone = snapshot.box.children[0];
  assert.strictEqual(clone.hasAttribute('id'), false, 'clone id is stripped');
  assert.strictEqual(clone.classList.contains('view'), false, 'clone .view class is stripped');
  assert.strictEqual(clone.children[0].hasAttribute('id'), false, 'nested id is stripped');
  assert.strictEqual(clone.children[0].hasAttribute('tabindex'), false, 'tabindex is stripped');
  assert.strictEqual(clone.children[1].paused, true, 'cloned video is paused');
  assert.strictEqual(clone.children[1].muted, true, 'cloned video is muted');

  home.hidden = true;
  library.hidden = false;
  assert.strictEqual(ctrl.commit(snapshot, 'home', 'library'), true);
  assert.strictEqual(snapshot.box.animations.length, 1);
  assert.strictEqual(library.animations.length, 1);

  snapshot.box.animations[0].finish();
  library.animations[0].finish();
  assert.strictEqual(body.children.length, 1, 'ghost host removed after finish');
  assert.strictEqual(page.style.overflowX, '', 'overflowX restored after finish');
  assert.strictEqual(library.style.willChange, '', 'willChange cleared');
});

ok('rapid second switch cancels the previous transition cleanly without leaking ghosts', () => {
  const { env, body, home, library, prefs } = makeFakeEnv();
  const ctrl = PageTransition.createController(env);

  const snap1 = ctrl.begin('home', 'library');
  home.hidden = true;
  library.hidden = false;
  ctrl.commit(snap1, 'home', 'library');
  assert.strictEqual(body.children.length, 2);

  const snap2 = ctrl.begin('library', 'prefs');
  assert.strictEqual(snap1.box.animations[0].cancelled, true);
  assert.strictEqual(library.animations[0].cancelled, true);
  assert.strictEqual(body.children.length, 2, 'old ghost removed, new ghost mounted');

  library.hidden = true;
  prefs.hidden = false;
  ctrl.commit(snap2, 'library', 'prefs');
  snap2.box.animations[0].finish();
  prefs.animations[0].finish();
  assert.strictEqual(body.children.length, 1);
});

ok('prefers-reduced-motion skips animations and leaves DOM untouched', () => {
  const { env, body } = makeFakeEnv({ reduced: true });
  const ctrl = PageTransition.createController(env);
  assert.strictEqual(ctrl.begin('home', 'library'), null);
  assert.strictEqual(body.children.length, 1);
});

ok('ignores same-page, unknown, or already-hidden views', () => {
  const { env, home } = makeFakeEnv();
  const ctrl = PageTransition.createController(env);
  assert.strictEqual(ctrl.begin('home', 'home'), null);
  assert.strictEqual(ctrl.begin('welcome', 'home'), null);
  home.hidden = true;
  assert.strictEqual(ctrl.begin('home', 'library'), null);
});

ok('renderer/index.html loads page-transition.js before renderer.js and showPage calls it', () => {
  const html = read('renderer/index.html');
  const scriptPos = html.indexOf('<script src="page-transition.js"></script>');
  const rendererPos = html.indexOf('<script src="renderer.js"></script>');
  assert.ok(scriptPos > 0 && scriptPos < rendererPos, 'page-transition.js must load before renderer.js');

  const rendererJs = read('renderer/renderer.js');
  const showStart = rendererJs.indexOf('function showPage(name)');
  const showEnd = rendererJs.indexOf('function renderMediaFolderRow', showStart);
  const block = rendererJs.slice(showStart, showEnd);
  const beginIdx = block.indexOf('window.PageTransition.begin');
  const layoutIdx = block.indexOf('scheduleAllLibraryLayouts()');
  const scrollIdx = block.indexOf('page.scrollTop = pageScroll[name]');
  const commitIdx = block.indexOf('window.PageTransition.commit');
  assert.ok(beginIdx > 0 && beginIdx < layoutIdx, 'begin runs before view hidden/layout changes');
  assert.ok(scrollIdx < commitIdx, 'commit runs only after scrollTop and layout settle');
});

console.log(`page-transition: ${passed} passed`);
