'use strict';

// LIB-034. The identical-files window: a window over the app, opened from Settings or from
// the "identical files found" notification. The look is the owner's prototype v9
// (2026-12-03), and so are the words.
//
//   Menu    — one card per kind of check. Only exact copies are real in this release;
//             the rest are quiet "soon" cards (LIB-002). The gear holds which copy stays,
//             and — while the app's delete switch is on — remove vs delete from disk.
//   Copies  — every group as a whole picture in justified rows (or a list), the summary
//             card first. A choice changes the group in place: the list never jumps.
//
// What stays and what leaves is decided by src/duplicates-plan.js; this file only draws
// it. Removing goes through the host (renderer.js), which uses the app's one removal path
// with its Undo. Nothing here touches a file.
(function initDuplicatesWindow(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DuplicatesWindow = api;
}(typeof window !== 'undefined' ? window : globalThis, function duplicatesWindowFactory() {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICON = Object.freeze({
    close: 'M8 6.9 4.6 3.5 3.5 4.6 6.9 8l-3.4 3.4 1.1 1.1L8 9.1l3.4 3.4 1.1-1.1L9.1 8l3.4-3.4-1.1-1.1z',
    check: 'M6.4 12.1 2.6 8.3l1.1-1.1 2.7 2.7 5.9-5.9 1.1 1.1z',
    back: 'M9.8 3.4 5.2 8l4.6 4.6 1-1L7.3 8l3.5-3.6z',
    gear: 'M11.5 2a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM9.05 3a2.5 2.5 0 0 1 4.9 0H16v1h-2.05a2.5 2.5 0 0 1-4.9 0H0V3h9.05zM4.5 7a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM2.05 8a2.5 2.5 0 0 1 4.9 0H16v1H6.95a2.5 2.5 0 0 1-4.9 0H0V8h2.05zm9.5 4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm-2.45 1a2.5 2.5 0 0 1 4.9 0H16v1h-2.05a2.5 2.5 0 0 1-4.9 0H0v-1h9.05z',
    tiles: 'M1 2h6v5H1zm8 0h6v5H9zM1 9h6v5H1zm8 0h6v5H9z',
    rows: 'M1 2h4v3H1zm6 0h8v3H7zM1 6.5h4v3H1zm6 0h8v3H7zM1 11h4v3H1zm6 0h8v3H7z',
    similar: 'M1 4h9v8H1zm1.2 1.2v5.6h6.6V5.2zM6 1h9v8h-2V7.8h.8V2.2H7.2V3H6z',
    worse: 'M1 3h14v10H1zm1.2 1.2v6.1l3.3-3.3 2.6 2.6 2-2 3.7 3.7V4.2zM11 5.2a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6z',
  });
  // Literal keys, so the i18n check can see every string this window uses.
  const SOON_TEXT = Object.freeze({
    similar: ['duplicatesWindow.soonSimilarTitle', 'duplicatesWindow.soonSimilarWhat'],
    worse: ['duplicatesWindow.soonWorseTitle', 'duplicatesWindow.soonWorseWhat'],
  });
  const RULE_TEXT = Object.freeze({
    smart: ['duplicatesWindow.ruleSmart', 'duplicatesWindow.ruleSmartHint'],
    oldest: ['duplicatesWindow.ruleOldest', 'duplicatesWindow.ruleOldestHint'],
    newest: ['duplicatesWindow.ruleNewest', 'duplicatesWindow.ruleNewestHint'],
  });
  const MODE_TEXT = Object.freeze({
    library: ['duplicatesWindow.modeLibrary', 'duplicatesWindow.modeLibraryHint'],
    disk: ['duplicatesWindow.modeDisk', 'duplicatesWindow.modeDiskHint'],
  });
  // Tile and list sizes of the thumbnails asked for, in device-independent pixels.
  const THUMB = Object.freeze({ stack: [160, 120], tile: [900, 700], row: [700, 500] });

  /**
   * @param {object} deps
   * @param {Document} deps.document
   * @param {object} deps.plan          src/duplicates-plan.js
   * @param {(key: string, params?: object) => string} deps.t
   * @param {(bytes: number) => string} deps.formatSize
   * @param {(ms: number) => string} deps.formatDate
   * @param {(path: string, w: number, h: number) => Promise<string>} deps.thumb
   * @param {(aspects: number[], width: number, options: object) => {width: number, height: number}[]} deps.layout
   *        renderer/justified-layout.js — the Library's own justified rows
   * @param {() => object} deps.loadPrefs
   * @param {(prefs: object) => void} deps.savePrefs
   * @param {() => boolean} deps.diskAvailable
   * @param {(files: object[], mode: string) => Promise<unknown>} deps.removeCopies
   * @param {() => void} [deps.onClose]
   */
  function create(deps) {
    const { document: doc, plan, t } = deps;
    const st = {
      open: false,
      screen: 'hub',
      prefs: plan.normalizePrefs(null),
      groups: [],
      checks: null,
      choice: Object.create(null),
      skip: Object.create(null),
      busy: false,
      scrollExact: 0,
    };
    // Main's answer as it came; st.groups is it built under the current rule.
    let rawGroups = [];
    let backdrop = null;
    let dialog = null;
    let previousFocus = null;
    let lazy = null;
    let observers = [];
    // Things on screen that must follow the totals without a redraw.
    let live = [];

    // ------------------------------------------------------------ small dom helpers
    function el(tag, cls, text) {
      const node = doc.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      return node;
    }
    function button(cls, text, onClick, title) {
      const b = el('button', cls, text);
      b.type = 'button';
      if (title) b.title = title;
      if (onClick) b.addEventListener('click', onClick);
      return b;
    }
    function icon(d, size = 16) {
      const svg = doc.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('aria-hidden', 'true');
      const path = doc.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'currentColor');
      path.setAttribute('fill-rule', 'evenodd');
      svg.appendChild(path);
      return svg;
    }
    function iconButton(cls, d, label, onClick) {
      const b = button(cls, '', onClick, label);
      b.setAttribute('aria-label', label);
      b.appendChild(icon(d));
      return b;
    }
    function watch(node, fn) {
      if (typeof ResizeObserver !== 'function') return;
      const ro = new ResizeObserver(fn);
      ro.observe(node);
      observers.push(ro);
    }
    function disconnectAll() {
      for (const o of observers) o.disconnect();
      observers = [];
      if (lazy) { lazy.disconnect(); lazy = null; }
      live = [];
    }

    // Thumbnails load when they come near the screen; a library can hold hundreds of groups.
    function lazyIn(rootEl) {
      if (typeof IntersectionObserver !== 'function') return;
      lazy = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          lazy.unobserve(e.target);
          const load = e.target.__dupwLoad;
          e.target.__dupwLoad = null;
          if (load) load();
        }
      }, { root: rootEl, rootMargin: '700px 0px' });
    }
    function picture(path, size, onAspect, isLazy) {
      const img = el('img', 'dupw-img');
      img.alt = '';
      img.draggable = false;
      img.decoding = 'async';
      img.addEventListener('load', () => {
        img.classList.add('is-ready');
        if (onAspect && img.naturalWidth && img.naturalHeight) onAspect(img.naturalWidth / img.naturalHeight);
      });
      const load = () => Promise.resolve(deps.thumb(path, size[0], size[1]))
        .then((url) => { if (url && img.isConnected) img.src = url; })
        .catch(() => {});
      if (isLazy && lazy) { img.__dupwLoad = load; lazy.observe(img); } else load();
      return img;
    }
    function clampAspect(a, lo = 0.4, hi = 3.2) {
      const n = Number(a);
      return n > 0 ? Math.min(Math.max(n, lo), hi) : 1.5;
    }

    // ------------------------------------------------------------ state helpers
    const diskOn = () => st.prefs.mode === 'disk';
    const sum = () => plan.totals(st.groups, st.choice, st.skip);
    const chosen = (g) => st.choice[g.id] || g.suggested;
    function searching() {
      const c = st.checks;
      return !!(c && c.enabled !== false && !c.checked);
    }
    function sizeText(bytes) {
      const n = Number(bytes) || 0;
      return n ? deps.formatSize(n) : '';
    }
    function setPrefs(next) {
      st.prefs = plan.normalizePrefs({ ...st.prefs, ...next }, { diskAvailable: deps.diskAvailable() });
      try { deps.savePrefs({ ...st.prefs }); } catch { /* a convenience, never a failure */ }
    }

    // ------------------------------------------------------------ shared chrome
    function closeButton() {
      return iconButton('dupw-icon-btn', ICON.close, t('duplicatesWindow.close'), () => close());
    }
    function backButton() {
      const b = button('dupw-back', '', () => go('hub'));
      b.dataset.dupwBack = '1';
      b.appendChild(icon(ICON.back, 14));
      b.appendChild(el('span', '', t('duplicatesWindow.back')));
      return b;
    }

    // The gear: which copy stays, and — only while deleting is possible — what happens to
    // the extra copies. The popover lives outside the redraw so a click never jumps the list.
    function gear() {
      const wrap = el('div', 'dupw-gear');
      const label = t('duplicatesWindow.settings');
      const toggle = iconButton('dupw-icon-btn', ICON.gear, label, (e) => {
        e.stopPropagation();
        if (wrap.querySelector('.dupw-menu')) closeGear(); else openGear(wrap, toggle);
      });
      toggle.setAttribute('aria-haspopup', 'true');
      toggle.setAttribute('aria-expanded', 'false');
      wrap.appendChild(toggle);
      return wrap;
    }
    function closeGear() {
      if (!dialog) return;
      const menu = dialog.querySelector('.dupw-menu');
      if (!menu) return false;
      const toggle = menu.parentElement && menu.parentElement.querySelector('[aria-haspopup]');
      menu.remove();
      if (toggle) { toggle.setAttribute('aria-expanded', 'false'); toggle.classList.remove('is-on'); toggle.focus({ preventScroll: true }); }
      return true;
    }
    function openGear(wrap, toggle) {
      const menu = el('div', 'dupw-menu');
      menu.setAttribute('role', 'menu');
      menu.addEventListener('click', (e) => e.stopPropagation());
      const option = (on, [titleKey, hintKey], pick, warn) => {
        const row = button('dupw-menu-row' + (on ? ' is-on' : ''), '', pick);
        row.setAttribute('role', 'menuitemradio');
        row.setAttribute('aria-checked', String(on));
        const text = el('span', 'dupw-menu-text');
        text.appendChild(el('span', 'dupw-menu-title', t(titleKey)));
        text.appendChild(el('span', 'dupw-menu-hint' + (warn ? ' is-warn' : ''), t(hintKey)));
        row.appendChild(text);
        if (on) row.appendChild(icon(ICON.check, 14));
        menu.appendChild(row);
        return row;
      };
      if (deps.diskAvailable()) {
        menu.appendChild(el('div', 'dupw-menu-label', t('duplicatesWindow.modeSection')));
        for (const mode of plan.MODES) {
          option(st.prefs.mode === mode, MODE_TEXT[mode], () => { rememberScroll(); setPrefs({ mode }); closeGear(); redraw(); }, mode === 'disk');
        }
        menu.appendChild(el('div', 'dupw-menu-sep'));
      }
      menu.appendChild(el('div', 'dupw-menu-label', t('duplicatesWindow.ruleSection')));
      let first = null;
      for (const rule of plan.RULES) {
        const row = option(st.prefs.rule === rule, RULE_TEXT[rule], () => {
          // A new rule is a new suggestion everywhere: the choices made under the old one go.
          rememberScroll();
          setPrefs({ rule });
          st.choice = Object.create(null);
          st.groups = plan.buildGroups(rawGroups, st.prefs.rule);
          closeGear();
          redraw();
        });
        if (!first || st.prefs.rule === rule) first = row;
      }
      menu.appendChild(el('div', 'dupw-menu-note', t('duplicatesWindow.ruleNote')));
      wrap.appendChild(menu);
      toggle.setAttribute('aria-expanded', 'true');
      toggle.classList.add('is-on');
      if (first) first.focus({ preventScroll: true });
    }

    // ------------------------------------------------------------ navigation
    function go(screen) {
      rememberScroll();
      st.screen = screen;
      redraw();
    }
    function rememberScroll() {
      const sc = dialog && dialog.querySelector('.dupw-scroll');
      if (sc && st.screen === 'exact') st.scrollExact = sc.scrollTop;
    }
    // One step back: the open settings, then the copies screen, then the window itself.
    function back() {
      if (closeGear()) return;
      if (st.screen !== 'hub') { go('hub'); return; }
      close();
    }

    async function removeNow() {
      if (st.busy) return;
      const totals = sum();
      const files = totals.plans.flatMap((p) => p.remove);
      if (!files.length) return;
      st.busy = true;
      paintLive();
      try { await deps.removeCopies(files, st.prefs.mode); }
      finally {
        st.busy = false;
        paintLive();
      }
    }
    function primaryButton() {
      const b = button('dupw-btn dupw-btn-primary', '', () => removeNow());
      const paint = () => {
        const { copies } = sum();
        b.textContent = t(diskOn() ? 'duplicatesWindow.deleteN' : 'duplicatesWindow.removeN', { n: copies });
        b.classList.toggle('is-danger', diskOn());
        b.disabled = st.busy || !copies;
      };
      paint();
      live.push(paint);
      return b;
    }
    function paintLive() { for (const fn of live) fn(); }

    // ------------------------------------------------------------ menu screen
    function stack(paths) {
      const box = el('div', 'dupw-stack');
      const n = Math.max(paths.length ? Math.min(paths.length, 4) : 4, 1);
      for (let i = 0; i < n; i += 1) {
        const cell = el('span', 'dupw-stack-pic' + (paths[i] ? '' : ' is-empty'));
        cell.style.setProperty('--i', String(i));
        if (paths[i]) cell.appendChild(picture(paths[i], THUMB.stack, null, false));
        box.appendChild(cell);
      }
      return box;
    }
    function card(opt) {
      const node = el('section', 'dupw-card' + (opt.searching ? ' is-searching' : ''));
      if (opt.paths) node.appendChild(stack(opt.paths));
      const text = el('div', 'dupw-card-text');
      text.appendChild(el('div', 'dupw-eyebrow', opt.eyebrow));
      text.appendChild(typeof opt.title === 'string' ? el('h3', 'dupw-card-title', opt.title) : opt.title);
      text.appendChild(el('div', 'dupw-card-what', opt.what));
      if (opt.sub) text.appendChild(opt.sub);
      node.appendChild(text);
      if (opt.actions && opt.actions.length) {
        const acts = el('div', 'dupw-card-acts');
        for (const a of opt.actions) acts.appendChild(a);
        node.appendChild(acts);
      }
      if (opt.searching) {
        const line = el('div', 'dupw-progress');
        line.appendChild(el('span', 'dupw-progress-bar'));
        node.appendChild(line);
      }
      return node;
    }
    function freeLine() {
      const node = el('div', 'dupw-card-sub');
      const paint = () => {
        const { bytes } = sum();
        node.hidden = !(diskOn() && bytes);
        node.textContent = node.hidden ? '' : t('duplicatesWindow.willFree', { size: sizeText(bytes) });
      };
      paint();
      live.push(paint);
      return node;
    }
    function exactCard() {
      const covers = st.groups.slice(0, 4).map((g) => g.files[0].path);
      const look = button('dupw-btn dupw-btn-link', t('duplicatesWindow.look'), () => go('exact'));
      if (searching()) {
        const { copies } = sum();
        return card({
          eyebrow: t('duplicatesWindow.exactEyebrow'),
          title: t('duplicatesWindow.searching'),
          what: copies ? t('duplicatesWindow.foundSoFar', { n: copies }) : t('duplicatesWindow.searchingWhat'),
          paths: covers,
          searching: true,
          actions: copies ? [look] : [],
        });
      }
      if (!st.groups.length) {
        const node = el('section', 'dupw-card is-none');
        const tick = el('span', 'dupw-none-icon');
        tick.appendChild(icon(ICON.check, 22));
        node.appendChild(tick);
        const text = el('div', 'dupw-card-text');
        text.appendChild(el('div', 'dupw-eyebrow', t('duplicatesWindow.exactEyebrow')));
        text.appendChild(el('h3', 'dupw-card-title', t('duplicatesWindow.noneTitle')));
        text.appendChild(el('div', 'dupw-card-what', t('duplicatesWindow.noneWhat')));
        node.appendChild(text);
        return node;
      }
      const title = el('h3', 'dupw-card-title');
      const node = card({
        eyebrow: t('duplicatesWindow.exactEyebrow'),
        title,
        what: t('duplicatesWindow.exactWhat'),
        sub: freeLine(),
        paths: covers,
        actions: [primaryButton(), look],
      });
      const paint = () => { title.textContent = t('duplicatesWindow.extraCopies', { n: sum().copies }); };
      paint();
      live.push(paint);
      return node;
    }
    // A check the app cannot do yet: the same card, quiet, without pictures or a button.
    function soonCard(kind) {
      const node = el('section', 'dupw-card is-soon');
      const top = el('div', 'dupw-soon-top');
      const ic = el('span', 'dupw-soon-icon');
      ic.appendChild(icon(ICON[kind] || ICON.worse, 22));
      top.appendChild(ic);
      top.appendChild(el('span', 'dupw-soon-badge', t('duplicatesWindow.soonBadge')));
      node.appendChild(top);
      const [titleKey, whatKey] = SOON_TEXT[kind];
      const text = el('div', 'dupw-card-text');
      text.appendChild(el('h3', 'dupw-card-title', t(titleKey)));
      text.appendChild(el('div', 'dupw-card-what', t(whatKey)));
      node.appendChild(text);
      return node;
    }
    function renderHub(rootEl) {
      const head = el('div', 'dupw-head');
      const title = el('h2', 'dupw-title', t('libraryChecks.duplicatesTitle'));
      title.id = 'dupwTitle';
      head.appendChild(title);
      head.appendChild(el('div', 'dupw-grow'));
      head.appendChild(gear());
      head.appendChild(closeButton());
      rootEl.appendChild(head);
      const hub = el('div', 'dupw-hub');
      const grid = el('div', 'dupw-hub-grid');
      const cards = [exactCard(), ...plan.SOON.map(soonCard)];
      for (const c of cards) grid.appendChild(c);
      hub.appendChild(grid);
      rootEl.appendChild(hub);
      const minW = 280;
      const maxW = 440;
      const gap = 16;
      const fit = () => {
        const cols = plan.balanceColumns(cards.length, hub.clientWidth - 36, { minW, gap });
        grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
        grid.style.maxWidth = (cols * maxW + gap * (cols - 1)) + 'px';
      };
      watch(hub, fit);
      fit();
    }

    // ------------------------------------------------------------ copies screen
    function summaryCard() {
      const node = el('div', 'dupw-sum');
      node.appendChild(el('div', 'dupw-eyebrow', t('duplicatesWindow.exactEyebrow')));
      const big = el('div', 'dupw-sum-big');
      const n = el('span', 'dupw-sum-n');
      const unit = el('span', 'dupw-sum-unit');
      big.append(n, unit);
      node.appendChild(big);
      // Removing from the library frees nothing on disk: space is promised only when deleting.
      const free = freeLine();
      free.className = 'dupw-sum-free';
      node.appendChild(free);
      node.appendChild(el('div', 'dupw-sum-what',
        t('duplicatesWindow.exactWhat') + '. ' + t('duplicatesWindow.exactKeepOne') + '.'));
      node.appendChild(primaryButton());
      const paint = () => {
        const { copies } = sum();
        n.textContent = String(copies);
        unit.textContent = t('duplicatesWindow.extraCopiesUnit', { n: copies });
      };
      paint();
      live.push(paint);
      return node;
    }
    function includeToggle(g, onChange) {
      const label = t('duplicatesWindow.include');
      const b = button('dupw-incl', '', (e) => {
        e.stopPropagation();
        if (st.skip[g.id]) delete st.skip[g.id]; else st.skip[g.id] = true;
        onChange();
      }, label);
      b.setAttribute('role', 'checkbox');
      b.setAttribute('aria-label', label);
      b.appendChild(icon(ICON.check, 13));
      b.paint = () => {
        const on = !st.skip[g.id];
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-checked', String(on));
      };
      b.paint();
      return b;
    }
    // What a copy will do, in words: stays / leaves / is deleted, and why it stays.
    function fate(g, f) {
      if (plan.staysIn(g, chosen(g), f) || st.skip[g.id]) {
        const pinned = f.assigned && plan.keyOf(f) !== chosen(g);
        return { stays: true, text: pinned ? t('duplicatesWindow.staysOnDesktop') : t('duplicatesWindow.stays') };
      }
      return { stays: false, text: diskOn() ? t('duplicatesWindow.deletes') : t('duplicatesWindow.leaves') };
    }
    function copyLabel(f) {
      return f.own ? t('duplicatesWindow.ownCopy') : f.label.short;
    }
    function fullName(f) {
      return f.own ? t('duplicatesWindow.ownCopy') : (f.label.dir ? f.label.dir + '\\' : '') + f.label.name;
    }
    // Choosing a copy also ticks its group: picking what stays means "do this group".
    function choose(g, f, repaint) {
      st.choice[g.id] = plan.keyOf(f);
      delete st.skip[g.id];
      repaint();
      paintLive();
    }

    function renderTiles(scroll) {
      const wall = el('div', 'dupw-tiles');
      const items = [];
      let frame = 0;
      const relayout = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          const W = wall.clientWidth;
          if (!W) return;
          // Big pictures: the row height follows the window (210..330 px), as in the prototype.
          const targetHeight = Math.round(Math.max(210, Math.min(330, W / 3.2)));
          const boxes = deps.layout(items.map((it) => it.a), W, { gap: 12, targetHeight, minAspect: 0.4, maxAspect: 3.2 });
          boxes.forEach((box, i) => {
            items[i].node.style.width = box.width + 'px';
            items[i].pic.style.height = box.height + 'px';
          });
        });
      };
      const add = (node, pic, a) => { const it = { node, pic, a }; items.push(it); wall.appendChild(node); return it; };

      const sumTile = el('div', 'dupw-tile dupw-tile-sum');
      const sumPic = el('div', 'dupw-tile-pic dupw-tile-sumpic');
      sumPic.appendChild(summaryCard());
      sumTile.appendChild(sumPic);
      add(sumTile, sumPic, 1.05);

      for (const g of st.groups) {
        const tile = el('div', 'dupw-tile');
        const pic = el('div', 'dupw-tile-pic');
        tile.appendChild(pic);
        const item = add(tile, pic, clampAspect(g.aspect));
        pic.appendChild(picture(g.files[0].path, THUMB.tile, (a) => {
          const v = clampAspect(a);
          if (Math.abs(v - item.a) > 0.01) { item.a = v; relayout(); }
        }, true));
        pic.appendChild(el('span', 'dupw-badge', '×' + g.files.length));
        const chips = el('div', 'dupw-chips');
        const paint = () => {
          tile.classList.toggle('is-off', !!st.skip[g.id]);
          for (const chip of chips.children) {
            const f = chip.__dupwFile;
            const { stays, text } = fate(g, f);
            chip.classList.toggle('is-keep', stays && !st.skip[g.id]);
            chip.setAttribute('aria-pressed', String(plan.keyOf(f) === chosen(g)));
            chip.title = fullName(f) + ' — ' + text;
          }
          incl.paint();
        };
        const incl = includeToggle(g, () => { paint(); paintLive(); });
        pic.appendChild(incl);
        for (const f of g.files) {
          const chip = button('dupw-chip', '', () => choose(g, f, paint));
          chip.__dupwFile = f;
          chip.appendChild(icon(ICON.check, 11));
          chip.appendChild(el('span', 'dupw-chip-text', copyLabel(f)));
          chips.appendChild(chip);
        }
        tile.appendChild(chips);
        paint();
      }
      scroll.appendChild(wall);
      watch(wall, relayout);
      relayout();
    }

    function renderRows(scroll) {
      const list = el('div', 'dupw-rows');
      const sumRow = el('div', 'dupw-row dupw-row-sum');
      sumRow.appendChild(summaryCard());
      list.appendChild(sumRow);
      for (const g of st.groups) {
        const row = el('div', 'dupw-row');
        const pic = el('div', 'dupw-row-pic');
        const setA = (a) => pic.style.setProperty('--a', String(clampAspect(a, 0.45, 2.6)));
        setA(g.aspect || 1.6);
        pic.appendChild(picture(g.files[0].path, THUMB.row, setA, true));
        const copies = el('div', 'dupw-copies');
        copies.setAttribute('role', 'radiogroup');
        copies.appendChild(el('div', 'dupw-row-meta', ['×' + g.files.length, sizeText(g.size)].filter(Boolean).join(' · ')));
        const lines = [];
        const paint = () => {
          row.classList.toggle('is-off', !!st.skip[g.id]);
          for (const { line, f, state } of lines) {
            const { stays, text } = fate(g, f);
            line.classList.toggle('is-keep', stays && !st.skip[g.id]);
            line.setAttribute('aria-checked', String(plan.keyOf(f) === chosen(g)));
            state.textContent = st.skip[g.id] ? '' : text;
          }
          incl.paint();
        };
        const incl = includeToggle(g, () => { paint(); paintLive(); });
        pic.appendChild(incl);
        row.appendChild(pic);
        for (const f of g.files) {
          const line = button('dupw-copy', '', () => choose(g, f, paint));
          line.setAttribute('role', 'radio');
          line.title = fullName(f);
          line.appendChild(el('span', 'dupw-radio'));
          const text = el('span', 'dupw-copy-text');
          text.appendChild(el('span', 'dupw-copy-folder', f.own ? t('duplicatesWindow.ownCopy') : f.label.where));
          const date = deps.formatDate(Number(f.addedAt || f.modifiedAt) || 0);
          text.appendChild(el('span', 'dupw-copy-name', [f.label.name, date].filter(Boolean).join(' · ')));
          line.appendChild(text);
          const state = el('span', 'dupw-copy-state');
          line.appendChild(state);
          copies.appendChild(line);
          lines.push({ line, f, state });
        }
        row.appendChild(copies);
        list.appendChild(row);
        paint();
      }
      scroll.appendChild(list);
    }

    function renderExact(rootEl) {
      const head = el('div', 'dupw-head');
      head.appendChild(backButton());
      const title = el('h2', 'dupw-title dupw-title-sm', t('duplicatesWindow.exactEyebrow'));
      title.id = 'dupwTitle';
      head.appendChild(title);
      head.appendChild(el('div', 'dupw-grow'));
      const seg = el('div', 'dupw-seg');
      seg.setAttribute('role', 'group');
      for (const [view, key, d] of [['tiles', 'duplicatesWindow.viewTiles', ICON.tiles], ['rows', 'duplicatesWindow.viewRows', ICON.rows]]) {
        const label = t(key);
        const b = button('dupw-seg-btn' + (st.prefs.view === view ? ' is-on' : ''), '', () => {
          if (st.prefs.view === view) return;
          st.scrollExact = 0;
          setPrefs({ view });
          redraw();
        }, label);
        b.setAttribute('aria-label', label);
        b.setAttribute('aria-pressed', String(st.prefs.view === view));
        b.appendChild(icon(d, 14));
        seg.appendChild(b);
      }
      head.appendChild(seg);
      head.appendChild(gear());
      head.appendChild(closeButton());
      rootEl.appendChild(head);
      const scroll = el('div', 'dupw-scroll');
      rootEl.appendChild(scroll);
      lazyIn(scroll);
      if (!st.groups.length) {
        scroll.appendChild(el('div', 'dupw-empty', t('duplicatesWindow.noneLeft')));
        return;
      }
      if (st.prefs.view === 'rows') renderRows(scroll); else renderTiles(scroll);
      const y = st.scrollExact;
      // After the rows are laid out: the tiles are sized on the next frame.
      if (y) requestAnimationFrame(() => requestAnimationFrame(() => { scroll.scrollTop = y; }));
    }

    // ------------------------------------------------------------ the window
    function redraw() {
      if (!dialog) return;
      const hadFocus = dialog.contains(doc.activeElement);
      disconnectAll();
      dialog.replaceChildren();
      dialog.dataset.screen = st.screen;
      if (st.screen === 'exact') renderExact(dialog); else renderHub(dialog);
      if (hadFocus && !dialog.contains(doc.activeElement)) focusFirst();
    }
    // The window itself, never the button that removes: an Enter pressed by habit must
    // not take copies out of the library.
    function focusFirst() {
      if (dialog) dialog.focus({ preventScroll: true });
    }
    function focusables() {
      return Array.from(dialog.querySelectorAll('button:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'))
        .filter((n) => !n.hidden && n.offsetParent !== null);
    }
    // Keys inside the window stay inside it: the Library's own shortcuts (Escape clears
    // its selection, Delete removes it) must not act behind the window.
    function onKeydown(e) {
      if (e.key === 'Escape') { e.preventDefault(); back(); }
      else if (e.key === 'Tab') {
        const list = focusables();
        if (list.length) {
          const first = list[0];
          const last = list[list.length - 1];
          const atStart = doc.activeElement === first || doc.activeElement === dialog;
          if (e.shiftKey && atStart) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      }
      e.stopPropagation();
    }
    // A key that reached the page while focus sat outside the window (on the body after a
    // redraw, say) is the window's too.
    function onDocumentKeydown(e) {
      if (!backdrop || backdrop.contains(e.target)) return;
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); back(); return; }
      if (e.key === 'Tab') { e.preventDefault(); focusFirst(); }
    }
    function onDialogClick(e) {
      const menu = dialog && dialog.querySelector('.dupw-gear');
      if (menu && !menu.contains(e.target)) closeGear();
    }

    function open({ groups = [], checks = null } = {}) {
      st.prefs = plan.normalizePrefs(safeLoadPrefs(), { diskAvailable: deps.diskAvailable() });
      st.screen = 'hub';
      st.choice = Object.create(null);
      st.skip = Object.create(null);
      st.scrollExact = 0;
      st.checks = checks;
      rawGroups = groups;
      st.groups = plan.buildGroups(rawGroups, st.prefs.rule);
      if (!backdrop) {
        previousFocus = doc.activeElement;
        backdrop = el('div', 'dupw-backdrop');
        backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) e.preventDefault(); });
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
        backdrop.addEventListener('keydown', onKeydown);
        dialog = el('section', 'dupw');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'dupwTitle');
        dialog.tabIndex = -1;
        dialog.addEventListener('click', onDialogClick);
        backdrop.appendChild(dialog);
        doc.body.appendChild(backdrop);
        doc.addEventListener('keydown', onDocumentKeydown, true);
      }
      st.open = true;
      redraw();
      focusFirst();
    }
    function safeLoadPrefs() {
      try { return deps.loadPrefs(); } catch { return null; }
    }
    // New answers from main: after a removal, an Undo or a finished scan. The screen,
    // the choices still meaningful and the scroll position are kept.
    function update({ groups, checks } = {}) {
      if (!backdrop) return;
      if (checks !== undefined) st.checks = checks;
      if (groups !== undefined) {
        rawGroups = groups;
        st.groups = plan.buildGroups(rawGroups, st.prefs.rule);
        const ids = new Set(st.groups.map((g) => g.id));
        for (const id of Object.keys(st.choice)) if (!ids.has(id)) delete st.choice[id];
        for (const id of Object.keys(st.skip)) if (!ids.has(id)) delete st.skip[id];
      }
      // The delete switch may have changed while the window was open.
      st.prefs = plan.normalizePrefs(st.prefs, { diskAvailable: deps.diskAvailable() });
      rememberScroll();
      redraw();
    }
    function close() {
      if (!backdrop) return;
      disconnectAll();
      doc.removeEventListener('keydown', onDocumentKeydown, true);
      backdrop.remove();
      backdrop = null;
      dialog = null;
      st.open = false;
      st.busy = false;
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
        previousFocus.focus({ preventScroll: true });
      }
      previousFocus = null;
      if (deps.onClose) deps.onClose();
    }

    return Object.freeze({
      open,
      update,
      close,
      back,
      isOpen: () => !!backdrop,
      screen: () => st.screen,
    });
  }

  return Object.freeze({ create });
}));
