'use strict';

// LIB-034. What the identical-files window decides, without the window: which copy of a
// picture stays, what leaves, how much that is, and how the pictures are laid out. The
// copies here are byte-identical (LIB-030), so choosing one is about WHERE the picture
// lives, never about what it looks like.
//
// Two rules hold whatever the user clicks, and the tests pin both:
//   - a group never loses its last copy;
//   - a copy that is on the desktop right now stays. Removing it would empty that slot,
//     and the user asked to tidy their library, not to change their wallpaper.
//
// Loaded by the window as a script and by tests as a module. It reads no files.
(function initDuplicatesPlan(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DuplicatesPlan = api;
}(typeof window !== 'undefined' ? window : globalThis, function duplicatesPlanFactory() {
  // Which copy stays by default. "smart" weighs what the user has invested in a copy.
  const RULES = Object.freeze(['smart', 'oldest', 'newest']);
  const VIEWS = Object.freeze(['tiles', 'rows']);
  // "library" takes a copy out of the library and leaves the file on disk; "disk" also
  // sends the file to the Recycle Bin. The second is offered only while the app's one
  // switch for deleting files (main.js, physicalDeleteEnabled) is on.
  const MODES = Object.freeze(['library', 'disk']);
  // Checks the window names as coming later. Ideas for the menu, not promises: both are
  // LIB-002 (pictures alike but not byte-identical).
  const SOON = Object.freeze(['similar', 'worse']);

  function splitPath(p) {
    const parts = String(p || '').split(/[\\/]+/).filter(Boolean);
    return { dirs: parts.slice(0, -1), name: parts[parts.length - 1] || '' };
  }

  // The marks Windows and browsers add to a second copy: "photo (2).jpg",
  // "photo - Copy.jpg", "photo - копия.jpg", "photo copy 2.jpg".
  function isCopyName(name) {
    const stem = String(name || '').replace(/\.[^.]+$/, '').trim();
    return /\s\(\d+\)$/.test(stem)
      || /\s+-\s*(?:copy|копия)(?:\s*\(\d+\))?$/i.test(stem)
      || /[\s._-]+copy(?:\s*\d+)?$/i.test(stem);
  }

  // A short, telling label for each copy: the folders the copies do NOT share. When two
  // copies sit in one folder, the folder tells nothing, so the file name is shown.
  function labelsOf(paths) {
    const split = (paths || []).map(splitPath);
    let common = 0;
    if (split.length) {
      const shortest = Math.min(...split.map((x) => x.dirs.length));
      while (common < shortest) {
        const seg = split[0].dirs[common].toLowerCase();
        if (!split.every((x) => x.dirs[common].toLowerCase() === seg)) break;
        common += 1;
      }
    }
    const tails = split.map((x) => x.dirs.slice(common).join('\\'));
    const sameFolder = new Set(tails.map((x) => x.toLowerCase())).size < split.length;
    return split.map((x, i) => {
      const folder = x.dirs[x.dirs.length - 1] || '';
      const tail = tails[i] || folder;
      return {
        short: sameFolder ? x.name : (tail.length > 28 ? '…' + tail.slice(-27) : tail),
        // Where this copy is, by the part of the path the copies do not share: the long
        // start they all have in common tells them apart from nothing.
        where: tail,
        folder,
        name: x.name,
        dir: x.dirs.join('\\'),
      };
    });
  }

  function keyOf(file) { return String((file && (file.key || file.path)) || '').toLowerCase(); }
  function addedOf(file) { return Number(file && (file.addedAt || file.modifiedAt)) || 0; }

  // The copy a rule keeps. Ties keep the order main listed the copies in.
  function suggestKeep(files, rule) {
    const list = Array.isArray(files) ? files.filter(Boolean) : [];
    if (!list.length) return null;
    if (rule === 'oldest' || rule === 'newest') {
      let best = list[0];
      for (const f of list) {
        const a = addedOf(f);
        const b = addedOf(best);
        if (rule === 'oldest' ? a < b : a > b) best = f;
      }
      return best;
    }
    // On the desktop, a star and tags are the user's own work on a copy; the user's own
    // file beats Znada's copy of it; a plain name beats "photo (2)".
    const score = (f) => (f.assigned ? 8 : 0) + (f.favorite ? 4 : 0) + (f.tags > 0 ? 2 : 0)
      + (f.own ? 0 : 3) + (isCopyName(splitPath(f.path).name) ? 0 : 2);
    let best = list[0];
    for (const f of list) if (score(f) > score(best)) best = f;
    return best;
  }

  // One stable name per group: its first path in sorted order. Survives a refresh, so a
  // choice the user made is still there after the scan answers again.
  function groupId(files) {
    return (files || []).map(keyOf).filter(Boolean).sort()[0] || '';
  }

  // Main's groups, ready to show: labels, the suggested copy and one aspect for the tile.
  function buildGroups(rawGroups, rule) {
    const out = [];
    for (const g of rawGroups || []) {
      const files = ((g && g.files) || []).filter((f) => f && f.path);
      if (files.length < 2) continue;
      const labels = labelsOf(files.map((f) => f.path));
      const labelled = files.map((f, i) => ({ ...f, key: keyOf(f), label: labels[i] }));
      const aspect = labelled.map((f) => Number(f.aspect) || 0).find((a) => a > 0) || 0;
      out.push({
        id: groupId(labelled),
        size: Number(g.size) || 0,
        aspect,
        files: labelled,
        suggested: keyOf(suggestKeep(labelled, rule)),
      });
    }
    return out;
  }

  // What one group does: the chosen copy stays, so does any copy on the desktop, the rest
  // leave. A choice that names no copy of the group falls back to the suggestion. Null when
  // nothing would leave.
  function planGroup(group, chosenKey) {
    const files = (group && group.files) || [];
    if (files.length < 2) return null;
    const chosen = files.find((f) => keyOf(f) === String(chosenKey || '').toLowerCase())
      || files.find((f) => keyOf(f) === group.suggested)
      || files[0];
    const keep = files.filter((f) => f === chosen || f.assigned);
    const remove = files.filter((f) => !keep.includes(f));
    return remove.length ? { keep, remove } : null;
  }

  // Whether a copy stays under the current choice — what a chip or a row says.
  function staysIn(group, chosenKey, file) {
    const plan = planGroup(group, chosenKey);
    return !plan || plan.keep.includes(file);
  }

  // Everything the one button would do. `choice` maps a group id to the copy kept;
  // `skip` holds the groups the user unticked.
  function totals(groups, choice, skip) {
    let copies = 0;
    let bytes = 0;
    const plans = [];
    for (const g of groups || []) {
      if (skip && skip[g.id]) continue;
      const plan = planGroup(g, choice && choice[g.id]);
      if (!plan) continue;
      plans.push({ id: g.id, keep: plan.keep, remove: plan.remove });
      copies += plan.remove.length;
      bytes += g.size * plan.remove.length;
    }
    return { copies, bytes, plans };
  }

  // Saved preferences, cleaned. Deleting from disk is never remembered past the switch
  // that allows it: turned off, the window is back to removing from the library.
  function normalizePrefs(raw, { diskAvailable = false } = {}) {
    const p = raw && typeof raw === 'object' ? raw : {};
    return {
      view: VIEWS.includes(p.view) ? p.view : 'tiles',
      rule: RULES.includes(p.rule) ? p.rule : 'smart',
      mode: diskAvailable && p.mode === 'disk' ? 'disk' : 'library',
    };
  }

  // Menu columns that fill evenly, at most `maxCols` in a row: 3 cards are 3, 4 are 4 or
  // 2 + 2, 5 are 3 + 2, never 4 + 1.
  function balanceColumns(n, width, { minW = 280, gap = 16, maxCols = 4 } = {}) {
    const count = Math.max(1, Number(n) || 0);
    const W = Math.max(0, Number(width) || 0);
    const most = Math.max(1, Math.min(count, maxCols, Math.floor((W + gap) / (minW + gap))));
    const rows = Math.ceil(count / most);
    return Math.ceil(count / rows);
  }

  return Object.freeze({
    RULES,
    VIEWS,
    MODES,
    SOON,
    splitPath,
    isCopyName,
    labelsOf,
    keyOf,
    suggestKeep,
    groupId,
    buildGroups,
    planGroup,
    staysIn,
    totals,
    normalizePrefs,
    balanceColumns,
  });
}));
