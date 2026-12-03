'use strict';

// LIB-029. What the library trash holds, for the settings row: how many records,
// and how many bytes of still-existing files those records point at.
//
// Read-only by construction: the only filesystem call is stat, injected by the
// caller (main passes fs.promises.stat). Nothing here writes, moves or deletes.
//
// The rules come from the owner's wording in ROADMAP LIB-029:
//   - the COUNT is the number of trash records. A folder record is one record,
//     exactly as it is one card in the "Removed" view;
//   - the WEIGHT is the sum of existing files behind the records, including
//     photos that live in watched folders rather than Znada's own copies. A file
//     that is gone (or unreadable) adds nothing and never fails the whole count;
//   - sizes are stat'd fresh. A record's cached .size is deliberately not used:
//     the file may have been replaced or removed since the cache was written;
//   - a folder record is NOT walked. Removing a folder writes its descendants
//     into the trash as their own records (src/library-removal.js), so the photos
//     inside already weigh through those records; walking the folder would count
//     them twice and turn a settings glance into a deep scan.
//
// Async with bounded concurrency, the same shape as library-path-sizes in main.js:
// thousands of records must not block the main loop, and a slow or disconnected
// drive must not hold the window — the renderer shows "counting…" until this
// answers, and a stat that fails is simply a file that does not count.

const { pathKey } = require('./path-key');

// Bounded so a huge trash doesn't open thousands of FDs at once.
const CONCURRENCY = 24;

function createTrashSummary({ stat }) {
  async function summarize(trash) {
    const entries = Array.isArray(trash) ? trash : [];
    const seen = new Set();
    const pending = [];
    let count = 0;
    for (const entry of entries) {
      const item = entry && entry.item;
      if (!item || typeof item.path !== 'string' || !item.path) continue;
      count += 1;
      // Folder records count as records but weigh nothing themselves: their
      // contents are in the trash as separate image records (see header).
      if (item.type !== 'image') continue;
      // One file in two path spellings (separators, case, extended prefix) is
      // one weight — the same identity every other trash guard uses.
      const key = pathKey(item.path);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      pending.push(item.path);
    }
    let bytes = 0;
    for (let i = 0; i < pending.length; i += CONCURRENCY) {
      const slice = pending.slice(i, i + CONCURRENCY);
      const sizes = await Promise.all(slice.map(async (p) => {
        try {
          const st = await stat(p);
          // Only real files weigh: a directory (or a symlink stat resolves to
          // one) is not a file of the record, and a broken size adds nothing.
          if (st && typeof st.isFile === 'function' && st.isFile()
            && Number.isFinite(st.size) && st.size > 0) return st.size;
        } catch { /* gone or unreadable: not counted, not fatal */ }
        return 0;
      }));
      for (const size of sizes) bytes += size;
    }
    return { count, bytes };
  }
  return { summarize };
}

module.exports = { createTrashSummary, CONCURRENCY };
