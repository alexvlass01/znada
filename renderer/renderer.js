'use strict';
// ONL-002. Favorites UI shares Library state and orchestration in this renderer.
const FAVORITES = { entries: [], generation: 0, owner: 'anonymous', mediaKinds: new Map(), kindFrame: null };

function kindPendingForMediaBookmark(entry) {
  return entry.kind === 'bookmark' && ['danbooru', 'gelbooru'].includes(entry.item.provider)
    && !FAVORITES.mediaKinds.has(entry.key);
}

function favoriteKindMatches(entry, itemOf) {
  // A bookmark key carries no media type, so until the card resolver answers an
  // unresolved booru bookmark reads as a photo. Let it reach the resolver when
  // Videos (BUG-080) or GIFs (BUG-086) are selected, even if Photos is off.
  return ((KIND.on.includes('video') || KIND.on.includes('gif')) && kindPendingForMediaBookmark(entry))
    || window.LibraryKind.matches(KIND.on, entryKind(entry, itemOf));
}

function rememberFavoriteMediaKind(entry, item, owner) {
  if (owner !== FAVORITES.owner || !kindPendingForMediaBookmark(entry)) return;
  const active = LIB.filter === 'favorite' && kindFilterActive();
  const matched = active && favoriteKindMatches(entry, (row) => row.item);
  FAVORITES.mediaKinds.set(entry.key, { format: item.format || '', animated: item.animated === true });
  if (!active || FAVORITES.kindFrame !== null) return;
  const classified = { ...entry, item };
  if (matched === favoriteKindMatches(classified, (row) => row.item)) return;
  FAVORITES.kindFrame = requestAnimationFrame(() => {
    FAVORITES.kindFrame = null;
    if (owner === FAVORITES.owner && LIB.filter === 'favorite' && kindFilterActive()) renderLibrary();
  });
}

function bookmarkDisplayEntry(entry) {
  if (entry.kind === 'local') return { ...entry, path: entry.item.path };
  const record = entry.record, meta = record.metadata || {};
  const item = {
    provider: record.source, id: record.source === 'znada' || record.source === 'wallhaven'
      ? record.post_id : `${record.source}:${record.post_id}`,
    bookmarkKey: entry.key, title: meta.title || `${record.source}:${record.post_id}`,
    width: meta.width || 0, height: meta.height || 0,
    tags: [...(meta.source_tags || []), ...(meta.user_tags || [])],
    author: meta.author || '', rating: meta.source_rating || '',
    purity: ({ general: 'sfw', suggestive: 'sketchy', explicit: 'nsfw' })[meta.source_rating] || '',
    ...FAVORITES.mediaKinds.get(entry.key),
    page: record.source === 'wallhaven' ? `https://wallhaven.cc/w/${record.post_id}`
      : record.source === 'danbooru' ? `https://danbooru.donmai.us/posts/${record.post_id}`
        : record.source === 'gelbooru' ? `https://gelbooru.com/index.php?page=post&s=view&id=${record.post_id}` : '',
  };
  return { ...entry, item, path: item.title };
}

async function refreshFavorites() {
  const generation = ++FAVORITES.generation;
  let result;
  try { result = await window.api.favoritesList(); } catch { return false; }
  if (generation !== FAVORITES.generation) return false;
  if (FAVORITES.owner !== result.owner) FAVORITES.mediaKinds.clear();
  FAVORITES.owner = result.owner;
  const keys = new Set((result?.entries || []).map((entry) => entry.key));
  for (const key of FAVORITES.mediaKinds.keys()) if (!keys.has(key)) FAVORITES.mediaKinds.delete(key);
  FAVORITES.entries = (result?.entries || []).map(bookmarkDisplayEntry);
  return true;
}

async function renderUnifiedFavorites(token) {
  if (!await refreshFavorites() || token !== allViewToken || LIB.filter !== 'favorite') return;
  renderLibRailTags();
  const entries = libNarrow(FAVORITES.entries, (entry) => entry.item, { kindMatches: favoriteKindMatches });
  sortItems(entries, { path: (entry) => entry.path, added: (entry) => entry.favoritedAt,
    id: (entry) => entry.key, size: (entry) => entry.item.size || 0 });
  const descriptors = entries.map((entry) => entry.kind === 'local'
    ? localGridDescriptor(entry.item)
    : { ...entry, aspect: entry.item.width && entry.item.height ? entry.item.width / entry.item.height : 1.6,
      galleryItem: null });
  const empty = $('#libEmpty');
  if (empty) { empty.hidden = entries.length > 0; if (!entries.length) setLibEmptyText(libEmptyKey('library.emptyFavorites', FAVORITES.entries.length)); }
  setLibViewHeader(entries.length);
  reconcileSelectionRecords(descriptors.filter((entry) => entry.kind !== 'bookmark')
    .map((entry) => selectionRecordFromEntry(entry)).filter(Boolean));
  mountUnifiedGrid($('#libGrid'), descriptors, FAVORITES_GRID_ADAPTER, { assigned: assignedIds(), preserveAnchor: true });
}

function openBookmarkTags(item, anchor, entry = FAVORITES.entries.find((candidate) => candidate.key === item.bookmarkKey), owner = FAVORITES.owner) {
  if (!entry) return;
  let tags = [...(entry.record.metadata.user_tags || [])];
  const temporary = { id: entry.key, tags };
  openAssignMenu(temporary, anchor, null, { assign: false, tags: true, remove: false, focusTags: true,
    tagPort: { get: () => tags, set: async (next) => {
      const result = await window.api.bookmarkTags({ item, owner }, next);
      if (result?.error) { toast(CardTransfer.errorMessage(t, result.error)); return false; }
      tags = next; return true;
    } },
  });
}

async function openCardTags(subject, current, record, card) {
  if (subject.raw?.bookmarkKey) return openBookmarkTags(subject.raw, card);
  if (subject.kind === 'local' && current) {
    // The file keeps its local identity for assignment/viewing. Its personal tags
    // belong to the account bookmark, regardless of which grid opened the menu.
    try {
      const favorite = await window.api.favoriteState({ kind: 'local', id: current.id });
      if (favorite.ref) {
        const result = await window.api.favoritesList();
        if (favorite.owner !== result.owner) { toast(t('bookmarks.retry')); return; }
        // Favorites has one representative per key, even when several files
        // share that source. Resolve the clicked file, not the representative ID.
        const key = `${favorite.ref.source}:${favorite.ref.post_id}`;
        const saved = result.records[key];
        if (saved && saved.state !== 'removed') {
          return openBookmarkTags(current, card, { key, record: saved }, result.owner);
        }
      }
    }
    catch { toast(t('bookmarks.retry')); return; }
  }
  openAssignMenu(current, card, () => ensurePoolItemForRecord(record), {
    assign: false, tags: true, remove: false, focusTags: true,
  });
}

async function toggleOnlineFavorite(kind, item, button = null) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  const descriptor = { kind, item };
  try {
    const state = await window.api.favoriteState(descriptor);
    const result = await window.api.favoriteSet({ ...descriptor, owner: state.owner }, !state.on);
    if (result?.error) { toast(CardTransfer.errorMessage(t, result.error)); return; }
    config = await window.api.getConfig();
    if (button) setCardFavorite(button.parentElement, !!result.on);
    if (LIB.filter === 'favorite') renderLibrary();
  } catch { toast(t('bookmarks.writeFailed')); }
  finally { if (button) button.disabled = false; }
}

function attachBookmarkStar(card, kind, item) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'lib-fav'; button.textContent = '☆';
  button.title = t('library.favoriteAdd');
  button.addEventListener('click', (event) => { event.stopPropagation(); toggleOnlineFavorite(kind, item, button); });
  card.appendChild(button);
  syncBookmarkStar(card, { kind, item });
}

function syncBookmarkStar(card, descriptor) {
  const session = CLOUDAUTH.state;
  window.api.favoriteState(descriptor).then((state) => {
    if (session !== CLOUDAUTH.state) return;
    setCardFavorite(card, state.on);
  }).catch(() => {});
}

async function openBookmark(item, card) {
  const result = await window.api.bookmarkResolve(item.bookmarkKey);
  if (!result?.item) { toast(t(result?.unavailable ? 'bookmarks.unavailable' : 'bookmarks.retry')); return; }
  // Keep the stable key across IPC so main rechecks the current session/link
  // before use, just as it does for the card's Add button (the resolver memoizes).
  const descriptor = { ...result.item, bookmarkKey: item.bookmarkKey };
  if (window.MediaKind.isOnlineVideo(descriptor)) {
    openGalleryViewer([galleryItemFromInternet(descriptor)]);
    return;
  }
  const downloaded = result.item.provider === 'znada'
    ? await window.api.cloudAdd(descriptor) : await window.api.internetAdd(descriptor, '');
  if (downloaded?.error || !downloaded?.id) { toast(CardTransfer.errorMessage(t, downloaded?.error)); return; }
  config = downloaded.config || config;
  const local = config.library?.[downloaded.id];
  if (local) openGalleryFromCard(card, galleryItemFromLibrary(local));
}

function buildBookmarkCard(entry) {
  const item = entry.item;
  const owner = FAVORITES.owner;
  const card = item.provider === 'znada' ? buildCloudCard(item) : buildInternetCard(item);
  card.dataset.bookmark = entry.key;
  // Existing card layout, hover, context menu and grid sizing remain in charge.
  // Only these cards resolve a stable link lazily, once they are materialized.
  card.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    event.stopImmediatePropagation();
    openBookmark(item, card).catch(() => toast(t('bookmarks.retry')));
  }, true);
  setCardFavorite(card, true);
  function unavailable(on) {
    item.unavailable = on;
    card.classList.toggle('missing', on);
    card.querySelector('.bookmark-unavailable-label')?.remove();
    if (on) {
      card.style.backgroundImage = '';
      const label = document.createElement('span'); label.className = 'lib-card-name bookmark-unavailable-label';
      label.textContent = t('bookmarks.unavailable'); card.appendChild(label);
    }
    card.querySelectorAll('.wh-add').forEach((button) => { button.disabled = on; });
  }
  unavailable(entry.record.state === 'unavailable');
  window.api.bookmarkResolve(entry.key).then((result) => {
    if (!card.isConnected || !result || result.error === 'session_changed') return;
    if (result.item) {
      rememberFavoriteMediaKind(entry, result.item, owner);
      Object.assign(item, result.item, { bookmarkKey: entry.key,
        tags: [...new Set([...(result.item.tags || []), ...(entry.record.metadata.user_tags || [])])] });
      if (item.width && item.height) setLibCardAspect(card, item.width / item.height);
      if (window.MediaKind.isOnlineVideo(item)) window.MotionBadge.sync(card, window.MotionBadge.fromVideo(onlineVideoMetadata.forItem(item)), t);
      LIB.queryScope = null;
      renderLibRailTags();
    }
    if (result.item && !result.thumb) {
      if (item.provider === 'znada') card.style.backgroundImage = `url("${cloudThumbUrl(item)}")`;
      else setInternetCardThumbnail(card, item);
    }
    if (result.thumb) { card.style.backgroundImage = `url("${result.thumb}")`; item.thumb = result.thumb; }
    contentBlur.bind(card, { item });
    unavailable(!!result.unavailable || (!result.item && entry.record.state === 'unavailable'));
  }).catch(() => {});
  return card;
}

const FAVORITES_GRID_ADAPTER = {
  kind: 'favorites',
  getVersion: (entry) => entry.kind === 'bookmark' ? JSON.stringify(entry.record) : localGridVersion(entry),
  buildCard: (entry, index, grid) => entry.kind === 'bookmark' ? buildBookmarkCard(entry) : buildLocalGridCard(entry, grid),
  bindCard: (card, entry, index, grid) => {
    if (entry.kind !== 'bookmark') bindLocalGridCard(card, entry, grid);
  },
};
// End ONL-002 favorites UI.

// Optional dev-diagnostics span bridge. window.znadaDiag is injected by preload ONLY
// under the diagnostics gate; in every normal run it is undefined and diagSpan returns
// a no-op end() closure, so instrumented call sites cost nothing.
function diagSpan(category, name) {
  return (window.znadaDiag && window.znadaDiag.span(category, name)) || (() => {});
}

// Fallback mock so the UI can be previewed in a plain browser (outside Electron).
// In the real app window.api is always provided by preload.js, so this is skipped.
if (!window.api) {
  let mock = { lightWallpaper: '', darkWallpaper: '', singleWallpaper: false, separateThemes: true, monitors: {}, library: {}, autoSwitch: true, wallpaperSchedule: { mode: 'system', lightStart: '07:00', darkStart: '20:00' }, style: 'fill', autostart: false, startMinimized: true, language: 'system', themeSchedule: { mode: 'off', lightStart: '07:00', darkStart: '20:00', lat: '', lng: '' }, slideshow: { enabled: false, intervalEnabled: true, intervalMin: 30, order: 'sequential' }, slideshowIndex: {}, slideshowCurrentPath: {}, triggers: { onStartup: false, onWakeup: false, stealth: { enabled: false, startup: true, wakeup: true, interval: false, timeoutMin: 5 } }, onlineSources: { lumina: false, internet: true }, onlineSort: 'date_added', onlinePurity: { sfw: true, sketchy: false, nsfw: false } };
  const mockAdd = (type, p) => { const iid = 'm' + p; mock.library[iid] = { id: iid, type, path: p }; return iid; };
  let mockUndo = []; // last mock removal, so the preview can exercise the Undo toast
  let mockUndoToken = '';
  let mockUndoSeq = 0;
  const mockSc = { desktop: false, startmenu: false };
  const mockCloud = { signedIn: false, user: null };
  let mockEventLog = [
    { atMs: Date.now() - 600e3, channel: 'live-folder:x', kind: 'failure', messageKey: 'journal.liveFolder', params: { name: 'Pictures' } },
    { atMs: Date.now() - 1800e3, channel: 'wallpaper-auto', kind: 'recovered', messageKey: 'journal.wallpaperAuto' },
    { atMs: Date.now() - 3600e3, channel: 'wallpaper-auto', kind: 'failure', messageKey: 'journal.wallpaperAuto' },
  ];
  // ?bigmock=N (browser preview only): synthesize a large Library of colored SVG
  // "photos" with varied aspect ratios to exercise the virtualized grid without
  // Electron. thumbInfo below parses the real width/height back out of the SVG.
  const bigMock = Number((location.search.match(/[?&]bigmock=(\d+)/) || [])[1]) || 0;
  for (let i = 0; i < bigMock; i++) {
    const hue = (i * 47) % 360;
    const [w, h] = [[320, 200], [200, 300], [320, 180], [260, 260], [420, 200]][i % 5];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="hsl(${hue},60%,45%)"/><text x="10" y="28" fill="#fff" font-size="22">${i}</text></svg>`;
    const p = 'data:image/svg+xml,' + encodeURIComponent(svg);
    mock.library['big' + i] = { id: 'big' + i, type: 'image', path: p, addedAt: 1000000 + i };
  }
  if (bigMock) mock.firstRunDone = true;
  window.api = {
    getConfig: async () => mock,
    setConfig: async (p) => (mock = { ...mock, ...p }),
    setHotkey: async (nextWallpaper) => {
      mock.hotkeys = { ...(mock.hotkeys || {}), nextWallpaper: { ...nextWallpaper } };
      return { ok: true, config: mock };
    },
    setHotkeyRecording: async () => ({ ok: true }),
    getVersion: async () => '1.0.0',
    getReleaseInfo: async () => ({
      version: '1.0.0',
      date: '2026-10-10',
      notes: { en: [{ title: 'Preview', text: 'A sample What\'s new item for the browser preview.' }] },
    }),
    getI18n: async () => {
      const load = async (code) => { try { return await (await fetch('../locales/' + code + '.json')).json(); } catch { return {}; } };
      const sys = 'ru';
      const set = mock.language || 'system';
      const code = set === 'system' ? sys : set;
      return { setting: set, system: sys, locale: code, dict: await load(code), fallback: await load('en') };
    },
    getMonitors: async () => [
      { id: 'MON-1', x: 0, y: 0, w: 1920, h: 1080, primary: true },
      { id: 'MON-2', x: 1920, y: -440, w: 1200, h: 1920, primary: false },
    ],
    getTheme: async () => 'light',
    getWallpaperTheme: async () => {
      if (mock.separateThemes === false) return 'light';
      const sch = mock.wallpaperSchedule || {};
      if (sch.mode !== 'time') return 'light';
      const hm = (s) => { const [h, m] = String(s || '').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
      const now = new Date();
      const n = now.getHours() * 60 + now.getMinutes();
      const light = hm(sch.lightStart || '07:00'), dark = hm(sch.darkStart || '20:00');
      const isLight = light < dark ? n >= light && n < dark : n >= light || n < dark;
      return isLight ? 'light' : 'dark';
    },
    addSlotImages: async (id, which) => {
      const theme = which === 'dark' ? 'dark' : 'light';
      if (!mock.monitors[id]) mock.monitors[id] = { light: { itemIds: [] }, dark: { itemIds: [] } };
      const slot = mock.monitors[id][theme];
      const iid = mockAdd('image', `C:/fake/photo${Object.keys(mock.library).length + 1}.jpg`);
      if (!slot.itemIds.includes(iid)) slot.itemIds.push(iid);
      return { config: mock, added: 1 };
    },
    addSlotFolder: async (id, which) => {
      const theme = which === 'dark' ? 'dark' : 'light';
      if (!mock.monitors[id]) mock.monitors[id] = { light: { itemIds: [] }, dark: { itemIds: [] } };
      const slot = mock.monitors[id][theme];
      const iid = mockAdd('folder', 'C:/fake/Pictures');
      if (!slot.itemIds.includes(iid)) slot.itemIds.push(iid);
      return { config: mock, added: 1 };
    },
    removeSlotItem: async (id, which, index) => {
      const theme = which === 'dark' ? 'dark' : 'light';
      const slot = mock.monitors[id] && mock.monitors[id][theme];
      if (slot && slot.itemIds) slot.itemIds.splice(index, 1);
      return mock;
    },
    clearSlot: async (id, which) => {
      const theme = which === 'dark' ? 'dark' : 'light';
      if (mock.monitors[id] && mock.monitors[id][theme]) mock.monitors[id][theme].itemIds = [];
      return mock;
    },
    currentImage: async (id, which) => {
      const theme = which === 'dark' ? 'dark' : 'light';
      const realId = mock.singleWallpaper ? 'MON-1' : id;
      const slot = mock.monitors[realId] && mock.monitors[realId][theme];
      const ids = slot && slot.itemIds ? slot.itemIds : [];
      const it = ids.map((x) => mock.library[x]).filter(Boolean)[0];
      if (!it) return '';
      return it.type === 'folder' ? '' : it.path; // mock can't scan folders
    },
    libraryAddImages: async () => { mockAdd('image', `C:/fake/lib${Object.keys(mock.library).length + 1}.jpg`); return { config: mock, added: 1 }; },
    libraryAddFolder: async () => { mockAdd('folder', 'C:/fake/LibFolder'); return { config: mock, added: 1 }; },
    libraryAddPaths: async (paths) => { (paths || []).forEach((p) => mockAdd('image', p)); return { config: mock, added: (paths || []).length }; },
    libraryRemoveMany: async (records) => {
      let removed = 0;
      mockUndo = [];
      mockUndoToken = '';
      for (const rec of (Array.isArray(records) ? records : [])) {
        const id = rec && (typeof rec === 'string' ? rec : rec.id);
        if (!id || !mock.library[id]) continue;
        mockUndo.push(mock.library[id]);
        delete mock.library[id];
        for (const m of Object.values(mock.monitors)) for (const th of ['light', 'dark']) if (m[th] && m[th].itemIds) m[th].itemIds = m[th].itemIds.filter((x) => x !== id);
        removed += 1;
      }
      // `affected` and `undo` are what the real handler returns and what the callers
      // branch on — without them the preview cannot exercise removal at all.
      if (removed) mockUndoToken = `mock-${++mockUndoSeq}`;
      return {
        config: mock, affected: removed, removed, hidden: 0, warning: null, evicted: 0,
        undo: removed ? { count: removed, token: mockUndoToken } : null,
      };
    },
    libraryUndoRemove: async (token) => {
      if (!mockUndoToken || token !== mockUndoToken) {
        return { config: mock, restored: 0, error: 'stale_undo' };
      }
      const restored = mockUndo.length;
      for (const it of mockUndo) mock.library[it.id] = it;
      mockUndo = [];
      mockUndoToken = '';
      return { config: mock, restored };
    },
    libraryHiddenList: async () => ({ images: [] }),
    libraryChecksState: async () => ({ enabled: true, running: false, checked: true, copies: 0, groups: 0, fresh: 0 }),
    libraryChecksAck: async () => ({ enabled: true, running: false, checked: true, copies: 0, groups: 0, fresh: 0 }),
    libraryDuplicates: async () => ({ groups: [] }),
    libraryRestore: async () => ({ config: mock, restored: 0 }),
    libraryDeleteForever: async () => ({ config: mock, deleted: 0, failed: 0, error: null }),
    libraryRefresh: async () => ({ config: mock, removed: 0 }),
    libraryToggleFavorite: async (id) => { if (mock.library[id]) mock.library[id].favorite = !mock.library[id].favorite; return mock; },
    libraryAddTag: async (id, tag) => { const it = mock.library[id]; const t = String(tag || '').trim().toLowerCase(); if (it && t) { it.tags = it.tags || []; if (!it.tags.includes(t)) it.tags.push(t); } return mock; },
    libraryRemoveTag: async (id, tag) => { const it = mock.library[id]; const t = String(tag || '').trim().toLowerCase(); if (it && it.tags) it.tags = it.tags.filter((x) => x !== t); return mock; },
    libraryAssign: async (id, monitorId, which) => {
      const theme = which === 'dark' ? 'dark' : 'light';
      const mid = monitorId || 'MON-1';
      if (!mock.monitors[mid]) mock.monitors[mid] = { light: { itemIds: [] }, dark: { itemIds: [] } };
      const slot = mock.monitors[mid][theme];
      if (!slot.itemIds.includes(id)) slot.itemIds.push(id);
      return { config: mock, ok: true, error: null };
    },
    libraryAssignRecord: async (record, monitorId, which) => {
      const existing = record && record.id && mock.library[record.id];
      const id = existing ? existing.id : mockAdd(record && record.type === 'folder' ? 'folder' : 'image', record && record.path);
      if (!monitorId || !id) return { config: mock, ok: false, error: 'bad_request', id: null, created: false };
      await window.api.libraryAssign(id, monitorId, which);
      return { config: mock, ok: true, error: null, id, created: !existing };
    },
    libraryAssignRecords: async (records, monitorId, which) => {
      let assigned = 0;
      let failed = 0;
      for (const record of (Array.isArray(records) ? records : [])) {
        const res = await window.api.libraryAssignRecord(record, monitorId, which);
        if (res.ok) assigned += 1;
        else failed += 1;
      }
      return { config: mock, ok: assigned > 0, error: assigned ? null : 'missing_item', assigned, failed };
    },
    folderInfo: async () => ({ count: 0, subfolders: 0, previews: [] }),
    folderEntries: async () => ({ folders: [], images: [], count: 0 }),
    expandFolders: async () => ({ images: [] }),
    libraryRecent: async (limit) => ({ items: Object.values(mock.library || {})
      .filter((item) => item && item.type === 'image' && item.path)
      .sort((a, b) => (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0))
      .slice(0, Number(limit) || 5) }),
    libraryEnsureSizes: async () => {
      // Mirror main: stamp a numeric size so needPool clears (otherwise size sort would
      // re-render forever in mock/preview mode).
      Object.values(mock.library || {}).forEach((it) => { if (it && it.type === 'image' && typeof it.size !== 'number') it.size = 0; });
      return mock;
    },
    libraryPathSizes: async (paths) => (Array.isArray(paths) ? paths : []).map((p) => ({ path: p, size: 0 })),
    itemDetails: async () => ({ exists: true, size: 2451234, modifiedAt: Date.now() - 864e5, width: 3840, height: 2160, isFolder: false }),
    itemReveal: async () => true,
    itemOpenSource: async () => true,
    itemCopyPath: async () => true,
    detailsCopyTag: async () => true,
    libraryMaterialize: async (p, type) => ({ config: mock, id: mockAdd(type === 'folder' ? 'folder' : 'image', p) }),
    getCloudCapability: async () => ({ environment: 'unavailable', available: false, authAvailable: false, reason: 'coming_soon' }),
    cloudAdd: async (item) => { const iid = 'cl' + item.id; mock.library[iid] = { id: iid, type: 'image', path: 'C:/fake/' + item.id + '.jpg', source: 'lumina:' + item.id }; return { config: mock, id: iid, error: null }; },
    cloudSession: async () => ({ available: true, signedIn: mockCloud.signedIn, user: mockCloud.signedIn ? mockCloud.user : null, entitlements: mockCloud.signedIn ? ['online_catalog'] : [] }),
    cloudSignin: async () => { mockCloud.signedIn = true; mockCloud.user = { id: 'u1', display_name: 'Test User', email: 'test@example.com', role: 'user', explicit_opt_in: false, created_at: Math.floor(Date.now() / 1000) }; return { ok: true, state: { available: true, signedIn: true, user: mockCloud.user, entitlements: ['online_catalog'] } }; },
    cloudSignout: async () => { mockCloud.signedIn = false; mockCloud.user = null; mockCloud.favs = {}; return { ok: true, state: { available: true, signedIn: false, user: null, entitlements: [] } }; },
    onCloudSession: () => {},
    bookmarkSyncStatus: async () => (mockCloud.signedIn ? (mockCloud.sync || { state: 'ok', held: 0 }) : { state: 'off', held: 0 }),
    bookmarkSyncRetry: async () => (mockCloud.signedIn ? { state: 'ok', held: 0 } : { state: 'off', held: 0 }),
    onBookmarkSyncStatus: () => {},
    cloudFavorites: async () => { const favs = mockCloud.favs || {}; const items = Object.keys(favs).map((id) => favs[id]); return { items, error: null }; },
    cloudFavorite: async (id, on) => { mockCloud.favs = mockCloud.favs || {}; if (on) mockCloud.favs[id] = { id, title: 'Fav ' + id, rating: 'general', published_at: Date.now() / 1000, width: 1920, height: 1080, thumb_url: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#e91e63"/></svg>') }; else delete mockCloud.favs[id]; return { ok: true, error: null }; },
    internetStatus: async () => ({ nsfwAvailable: true, providers: [{ id: 'wallhaven', name: 'Wallhaven', browse: true }, { id: 'gelbooru', name: 'Gelbooru', browse: true }, { id: 'danbooru', name: 'Danbooru', browse: true }] }),
    internetSearch: async (opts) => {
      const page = (opts && opts.page) || 1;
      const mk = (i, color) => ({ id: 'net' + page + '_' + i, provider: 'wallhaven', page: 'https://wh/' + page + '-' + i, full: 'data:', thumb: 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="${color}"/></svg>`), resolution: '1920x1080', category: 'general', width: 1920, height: 1080 });
      return { items: [mk(1, '#4b5563'), mk(2, '#374151'), mk(3, '#475569'), mk(4, '#334155')], meta: { currentPage: page, lastPage: 3 }, error: null, nsfwAvailable: true };
    },
    internetTagSuggest: async (opts) => {
      const q = String(opts && opts.q || '').toLowerCase();
      const items = [
        { name: 'blue_hair', count: 450000, category: 'general' },
        { name: 'blue_eyes', count: 390000, category: 'general' },
        { name: 'blue_archive', count: 90000, category: 'copyright' },
        { name: 'landscape', count: 70000, category: 'general' },
        { name: 'night_sky', count: 42000, category: 'general' },
      ].filter((it) => it.name.startsWith(q)).slice(0, (opts && opts.limit) || 10);
      return { items, error: null };
    },
    // Records the source page the real handler records, so the preview can show a card
    // going in and back out again (ONL-008) rather than always looking un-added.
    internetAdd: async (item) => {
      const id = mockAdd('image', 'C:/fake/online-' + ((item && item.id) || Object.keys(mock.library).length) + '.jpg');
      mock.library[id].source = (item && item.page) || '';
      return { config: mock, id, error: null };
    },
    openGalleryViewer: async () => ({ ok: true }),
    setSlideshow: async (patch) => { mock.slideshow = { ...mock.slideshow, ...patch }; return mock; },
    setSlideshowIndex: async (monitorId, which, index) => {
      const theme = which === 'dark' ? 'dark' : 'light';
      if (!mock.slideshowIndex[monitorId]) mock.slideshowIndex[monitorId] = { light: 0, dark: 0 };
      mock.slideshowIndex[monitorId][theme] = index;
      return mock;
    },
    setSlideshowToPath: async () => ({ config: mock, apply: { ok: true } }),
    applyNow: async () => ({ ok: false, reason: 'no-wallpaper' }),
    nextWallpaper: async () => ({ config: mock, apply: { ok: false, reason: 'no-wallpaper' } }),
    // Отсчёт на Главной: в браузере таймера нет, поэтому имитируем взведённый.
    // ?held=gamemode|stealth показывает состояния паузы без запуска игры.
    getNextChange: async () => {
      const held = (location.search.match(/[?&]held=(gamemode|stealth)/) || [])[1];
      return window.NextChange.describe({
        slideshowEnabled: !!mock.slideshow.enabled,
        intervalEnabled: mock.slideshow.enabled && mock.slideshow.intervalEnabled !== false,
        dueAt: Date.now() + (Number(mock.slideshow.intervalMin) || 30) * 60000,
        hold: held || null,
      });
    },
    onNextChange: () => {},
    setAutostart: async (v) => (mock.autostart = v),
    setStartMinimized: async (v) => (mock.startMinimized = v),
    fileUrl: async (p) => p,
    thumb: async (p) => p,
    thumbInfo: async (p) => {
      const m = /width%3D%22(\d+)%22%20height%3D%22(\d+)%22|width="(\d+)"\s+height="(\d+)"/.exec(String(p));
      const w = m ? Number(m[1] || m[3]) : 16;
      const h = m ? Number(m[2] || m[4]) : 10;
      return { url: p, width: w, height: h };
    },
    thumbAspects: async (entries) => entries.map((entry) => ({ path: entry.path, aspect: 1.6 })),
    eventLogGet: async () => ({ entries: mockEventLog }),
    eventLogClear: async () => { mockEventLog = []; return { entries: [] }; },
    quitApp: () => {},
    createShortcuts: async (which) => {
      if (which === 'desktop' || which === 'both' || !which) mockSc.desktop = true;
      if (which === 'startmenu' || which === 'both' || !which) mockSc.startmenu = true;
      return ['ok'];
    },
    shortcutsStatus: async () => ({ ...mockSc }),
    checkForUpdates: async () => ({ started: false, supported: false }),
    installUpdate: () => {},
    openReleases: () => {},
    detectLocation: async () => ({ ok: true, lat: 50.45, lng: 30.52, city: 'Kyiv' }),
    getUpdateState: async () => ({ state: 'idle', supported: false }),
    onTheme: () => {},
    onWallpaperTheme: () => {},
    onConfig: () => {},
    onLiveFoldersChanged: () => {},
    onLibraryChecks: () => {},
    onMonitors: () => {},
    onUpdate: () => {},
  };
}

const $ = (sel) => document.querySelector(sel);

let config = null;
const contentBlur = window.ContentBlur.create({
  document, policy: window.ContentRating, pathKey: window.ZnadaPathKey.pathKey,
  getConfig: () => config,
  openLocal: (p) => openGalleryViewer([galleryItemFromPath(p)]),
  onSettings: async (patch) => { config = await window.api.setConfig({ contentBlur: patch }); },
});
let currentTheme = 'light';
let currentWallpaperTheme = 'light';

// ---------------------------------------------------------------------------
// i18n — dictionaries come from the main process (single source of truth).
// t(key, params) looks up the active locale, then English, then the key.
// A count uses the CLDR sibling in renderer/plural.js; the viewer calls it too.
// ---------------------------------------------------------------------------
const I18N = { dict: {}, fallback: {} };

function tPath(obj, key) {
  return key.split('.').reduce((o, k) => (o && o[k] != null ? o[k] : undefined), obj);
}
function t(key, params) {
  return ZnadaPlural.format(key, params, I18N.dict, I18N.fallback, document.documentElement.lang);
}
function applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const txt = t(el.dataset.i18nTitle);
    if (el.tagName === 'OPTGROUP') el.label = txt;
    else el.title = txt;
    if (el.hasAttribute('aria-label')) el.setAttribute('aria-label', txt);
  });
  document.querySelectorAll('[data-i18n-tooltip]').forEach((el) => {
    el.setAttribute('data-tooltip', t(el.dataset.i18nTooltip));
  });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
}
// What this build is allowed to offer, answered by main so the button and the handler
// behind it cannot disagree. Deleting files is off until its guard is proved (see
// PHYSICAL_DELETE_ENABLED in main.js).
const FEATURES = { physicalDelete: false };
async function loadFeatureFlags() {
  try {
    const flags = await window.api.getFeatureFlags();
    FEATURES.physicalDelete = !!(flags && flags.physicalDelete);
  } catch { FEATURES.physicalDelete = false; }
}
async function loadI18n() {
  await loadFeatureFlags();
  const info = await window.api.getI18n();
  I18N.dict = info.dict || {};
  I18N.fallback = info.fallback || {};
  const sel = $('#selLang');
  if (sel) sel.value = info.setting || 'system';
  if (info.locale) document.documentElement.lang = info.locale;
}
// DESIGN-012. «О программе»: номер версии и отдельная строка «Что нового» (есть, только
// если у этой версии написан текст). Дата выхода — подпись этой строки, а не соседка номера:
// так решил владелец 2026-10-23, посмотрев первый вариант. Её знает только официальная
// сборка. Дата и пункты зависят от языка, поэтому рисуются заново при его смене.
let RELEASE_INFO = null;
function whatsNewItems() {
  if (!RELEASE_INFO || !RELEASE_INFO.notes) return null;
  return WhatsNew.pick({ [RELEASE_INFO.version]: RELEASE_INFO.notes }, RELEASE_INFO.version,
    document.documentElement.lang);
}
function renderAboutVersion() {
  if (!RELEASE_INFO) return;
  const date = WhatsNew.formatDate(RELEASE_INFO.date, document.documentElement.lang);
  $('#appVersion').textContent = 'v' + RELEASE_INFO.version;
  const released = $('#whatsNewReleased');
  released.textContent = date ? t('whatsNew.released', { date }) : '';
  released.hidden = !date;
  $('#btnWhatsNew').hidden = !whatsNewItems();
}
function openWhatsNew() {
  const picked = whatsNewItems();
  if (!picked) return;
  WhatsNewDialog.open({
    title: t('whatsNew.title', { version: RELEASE_INFO.version }),
    items: picked.items,
    lang: picked.lang,
    closeLabel: t('details.close'),
    allReleasesLabel: t('whatsNew.allReleases'),
    onAllReleases: () => window.api.openReleases(),
  });
}

// Re-apply every string after a language change.
function refreshTexts() {
  const sl = $('#stripLight'); if (sl) sl.removeAttribute('data-items');
  const sd = $('#stripDark'); if (sd) sd.removeAttribute('data-items');

  // Clear preview/thumbnail path cache so they re-render with new translations
  ['#previewLight', '#previewDark'].forEach((id) => {
    const el = $(id);
    if (el) el.removeAttribute('data-bg-path');
  });
  applyI18n();
  applyThemeToUI(currentTheme); // hero subtitle
  renderCloudAccount();        // account labels and session messages
  buildMonitorMap();            // chip titles + label
  updateSingleWallRow();        // toggle row visibility + state
  renderPreviews();             // "not selected" placeholders
  renderHome();                 // status values + thumbnail labels
  updateShortcutButtons();      // re-translate shortcut buttons + keep "done" state
  renderUpdate();               // re-translate update status + button
  renderSmartPanel();           // re-translate smart panel texts
  renderAboutVersion();         // release date in the new language
  renderEventLog();             // BUG-055: journal rows, including the empty-journal line
  renderMediaFolderRow();       // BUG-055: "in the profile" label of the media folder
  if (activePage === 'prefs') renderTrashSummary(); // LIB-029: the trash summary in the new language
  // LIB-030: the identical-files summary follows the language switch too. It is drawn
  // only by renderLibraryChecksRow; without this it keeps the old language until the
  // next IPC push from main. A missing summary must NOT be rendered as null — s = {}
  // reads as "not checked" and freezes the row on the "checking…" placeholder — so the
  // row keeps whatever it had (the placeholder dash from the page itself) until main answers.
  if (activePage === 'prefs' && libraryChecksSummary) renderLibraryChecksRow(libraryChecksSummary);
  WhatsNewDialog.close();       // an open What's new must not keep stale language
  closeLibPopup();             // a visible card menu must not keep stale language
  syncSelectionUI();            // checkbox labels + floating selection toolbar
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------
let toastTimer = null;
// LIB-021: the clock of an Undo notice. Any newer message replaces the notice, so it stops
// the clock too — an old Undo deadline must not hide whatever is shown after it.
let toastDeadline = null;
function stopToastDeadline() {
  if (toastDeadline) toastDeadline.cancel();
  toastDeadline = null;
}
function toast(msg) {
  const el = $('#toast');
  stopToastDeadline();
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

// A toast that also offers to take the action back. Removing photos is the case that
// needs it: nothing was deleted from disk, so undoing costs nothing, and a stray
// click on a large selection should not be a one-way door. Stays up longer than a
// plain toast because it asks the user to decide something.
// `deadline` (LIB-021) is for Undo after a removal: 8 seconds with a visible line that the
// cursor or focus pauses (renderer/undo-deadline.js). Other actions keep the 6 seconds.
function toastAction(msg, actionLabel, onAction, { deadline = false } = {}) {
  const el = $('#toast');
  stopToastDeadline();
  el.textContent = '';
  const text = document.createElement('span');
  text.textContent = msg;
  el.appendChild(text);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-action';
  btn.textContent = actionLabel;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    clearTimeout(toastTimer);
    stopToastDeadline();
    el.classList.remove('show');
    await onAction();
  });
  el.appendChild(btn);
  el.classList.add('show');
  clearTimeout(toastTimer);
  const hide = () => { el.classList.remove('show'); el.textContent = ''; };
  if (!deadline) { toastTimer = setTimeout(hide, 6000); return; }
  toastDeadline = UndoDeadline.attach(el, document, {
    onExpire: () => { toastDeadline = null; hide(); },
    now: () => performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id),
  });
}

// Success message for a removal. It never claims more than happened, and it only
// offers undo when main actually kept a snapshot to undo from.
async function undoLastRemoval(token) {
  let res;
  try { res = await window.api.libraryUndoRemove(token); }
  catch { res = null; }
  if (!res || res.error) { toast(t('library.undoFailed')); return; }
  config = res.config || config;
  // ONL-008 made this reachable from the Online tab too. A full re-render there would
  // refetch the feed and throw away the user's place in it, and the only thing that can
  // be out of date is which cards show as added — so re-derive just that.
  if (LIB.filter === 'online') { renderLibRailTags(); refreshOnlineAddedState(); }
  else renderLibrary();
  renderPreviews();
  renderHome();
  refreshDuplicatesWindowSoon();
  if (res.failed > 0) {
    const msg = res.restored > 0
      ? [t('library.restoredToast', { n: res.restored }), t('library.undoFailed')].join(' · ')
      : t('library.undoFailed');
    if (token) toastAction(msg, t('library.undo'), () => undoLastRemoval(token), { deadline: true });
    else toast(msg);
    return;
  }
  toast(t('library.undoneToast'));
}

// LIB-009. Окно держит ОДИН тост: `toast()` перезаписывает его текст целиком. Отдельным
// сообщением о вытеснении мы бы стёрли «Отменить» у только что сделанного удаления — то есть
// сообщили бы о потере, отняв возможность её предотвратить. Поэтому одна строка, а не второй тост.
function toastRemoved(count, undoToken, evicted) {
  const msg = [
    t('library.removedToastN', { n: count }),
    evicted > 0 ? t('library.trashOlderEntriesN', { n: evicted }) : '',
  ].filter(Boolean).join(' · ');
  if (undoToken) toastAction(msg, t('library.undo'), () => undoLastRemoval(undoToken), { deadline: true });
  else toast(msg);
}

// Honest outcome reporting for manual wallpaper actions (plan: error_notifications T1).
// Takes an applyForTheme-shaped result ({ok, reason}) and shows a HUMAN error toast for
// known failures. Returns true when an error was shown, so callers skip their success
// toast. `ignoreNoWallpaper` is for flows where an empty slot is EXPECTED and silence
// is correct (e.g. removing the last item of a slot — see LF-QA7).
const APPLY_ERROR_KEYS = {
  'no-wallpaper': 'toast.applyNoWallpaper',
  'gamemode-blocked': 'toast.applyGameMode',
  'not-in-playlist': 'toast.applyMissingFile',
};
function toastApplyError(res, opts = {}) {
  if (!res || res.ok !== false) return false;
  if (opts.ignoreNoWallpaper && res.reason === 'no-wallpaper') return false;
  toast(t(APPLY_ERROR_KEYS[res.reason] || 'toast.applyFailed'));
  return true;
}

// ---------------------------------------------------------------------------
// Monitors (from IDesktopWallpaper). Each: { id, x, y, w, h, primary }.
// The selected monitor is the one being configured + previewed.
// ---------------------------------------------------------------------------
let monitorList = [];
let selectedMonitorId = null;
let homeSelectedMonitorId = null;
let homePage = 0;
let homeRenderVersion = 0;
let homeBackdropVersion = 0;
const homeWallpaperCache = new Map();
// HOME-001: состояние следующей автоматической смены приходит ГОТОВЫМ из main
// (см. src/next-change.js). Здесь его не пересчитывают — только форматируют
// остаток до присланного момента, поэтому подпись не может разойтись с таймером.
let nextChangeState = null;
let homeCountdownTimer = null;
let monitorAspect = 16 / 9;
let previewContextVersion = 0;

function selectedMonitor() {
  return monitorList.find((m) => m.id === selectedMonitorId) || null;
}

function applySelectedAspect() {
  const m = selectedMonitor();
  monitorAspect = m && m.h ? m.w / m.h : 16 / 9;
  layoutMonitors();
}

function setMonitors(list) {
  const previousMonitorId = selectedMonitorId;
  monitorList = Array.isArray(list) && list.length ? list : [];
  if (!monitorList.find((m) => m.id === selectedMonitorId)) {
    const primary = monitorList.find((m) => m.primary) || monitorList[0];
    selectedMonitorId = primary ? primary.id : null;
  }
  if (!monitorList.find((m) => m.id === homeSelectedMonitorId)) homeSelectedMonitorId = null;
  if (selectedMonitorId !== previousMonitorId) resetPreviewsForMonitor(selectedMonitorId);
  applySelectedAspect();
  buildMonitorMap();
  updateSingleWallRow();
  renderPreviews();
  renderHome();
}

function fmtResolution(m) {
  let s = `${m.w}×${m.h}`;
  if (m.w < m.h) s += ' · ' + t('monitor.vertical');
  return s;
}

function updateMonLabel() {
  const el = $('#monLabel');
  if (!el) return;
  const m = selectedMonitor();
  if (!m) { el.textContent = ''; return; }
  const idx = monitorList.findIndex((x) => x.id === m.id) + 1;
  el.textContent = t('monitor.label', { n: idx }) + ` · ${fmtResolution(m)}` + (m.primary ? ` (${t('monitor.primary')})` : '');
}

function selectMonitor(m) {
  const changed = selectedMonitorId !== m.id;
  selectedMonitorId = m.id;
  if (changed) resetPreviewsForMonitor(m.id);
  applySelectedAspect();
  document.querySelectorAll('.monchip').forEach((c) => {
    c.classList.toggle('sel', c.dataset.id === selectedMonitorId);
  });
  updateMonLabel();
  renderPreviews();
}

// Build the monitor map (shown only when there is more than one monitor).
function buildMonitorMap() {
  const bar = $('#monitorBar');
  const map = $('#monMap');
  if (!bar || !map) return;
  // hidden for a single monitor, and when one wallpaper is shared across all
  if (monitorList.length < 2 || (config && config.singleWallpaper)) { bar.hidden = true; map.innerHTML = ''; updateMonLabel(); return; }
  bar.hidden = false;

  const MAX_H = 92, MAX_W = 156;
  const maxH = Math.max(...monitorList.map((m) => m.h));
  const maxW = Math.max(...monitorList.map((m) => m.w));
  const scale = Math.min(MAX_H / maxH, MAX_W / maxW);

  map.innerHTML = '';
  monitorList.forEach((m, i) => {
    const chip = document.createElement('button');
    chip.className = 'monchip' + (m.id === selectedMonitorId ? ' sel' : '');
    chip.dataset.id = m.id;
    chip.style.width = Math.max(22, Math.round(m.w * scale)) + 'px';
    chip.style.height = Math.max(22, Math.round(m.h * scale)) + 'px';
    chip.title = t('monitor.label', { n: i + 1 }) + `: ${fmtResolution(m)}` + (m.primary ? ` (${t('monitor.primary')})` : '');
    chip.innerHTML = `<span class="mnum">${i + 1}</span>`;
    chip.addEventListener('click', () => selectMonitor(m));
    map.appendChild(chip);
  });
  updateMonLabel();
}

// The "one wallpaper for all monitors" toggle is only meaningful with 2+ monitors.
function updateSingleWallRow() {
  const row = $('#rowSingleWall');
  if (!row) return;
  row.hidden = monitorList.length < 2;
  setSwitch($('#swSingle'), !!(config && config.singleWallpaper));
}

// ---------------------------------------------------------------------------
// Preview rendering
// ---------------------------------------------------------------------------
// How each wallpaper "style" maps to a CSS preview.
const STYLE_CSS = {
  // Windows DWPOS_FILL keeps vertical overflow near the upper third rather than CSS' 50% center.
  // Matching that anchor keeps square/portrait wallpaper previews aligned with the real desktop.
  fill:    { size: 'cover',     repeat: 'no-repeat', position: 'center 33.333%' },
  fit:     { size: 'contain',   repeat: 'no-repeat', position: 'center' },
  stretch: { size: '100% 100%', repeat: 'no-repeat', position: 'center' },
  center:  { size: 'auto',      repeat: 'no-repeat', position: 'center' },
  tile:    { size: 'auto',      repeat: 'repeat',    position: 'top left' },
  span:    { size: 'cover',     repeat: 'no-repeat', position: 'center' },
};

function applyPreviewStyle() {
  const css = STYLE_CSS[config.style] || STYLE_CSS.fill;
  ['#previewLight', '#previewDark'].forEach((sel) => {
    const el = $(sel);
    el.style.backgroundSize = css.size;
    el.style.backgroundRepeat = css.repeat;
    el.style.backgroundPosition = css.position;
  });
}

// Size each monitor thumbnail to fit ("contain") inside its fixed-size stage.
const STAGE_PADDING = 20; // 10px padding each side (see .stage)
function layoutMonitors() {
  document.querySelectorAll('.stage').forEach((stage) => {
    const W = stage.clientWidth - STAGE_PADDING;
    const H = stage.clientHeight - STAGE_PADDING;
    if (W <= 0 || H <= 0) return;
    let tw = W;
    let th = W / monitorAspect;
    if (th > H) { th = H; tw = H * monitorAspect; }
    const mon = stage.querySelector('.monitor');
    if (mon) {
      mon.style.width = Math.round(tw) + 'px';
      mon.style.height = Math.round(th) + 'px';
    }
  });
}

// id основного монитора (для режима «одни обои на все мониторы»)
function primaryMonitorId() {
  const p = monitorList.find((m) => m.primary) || monitorList[0];
  return p ? p.id : null;
}

// монитор, для которого редактируем плейлист (single-режим → основной)
function editTargetId() {
  return config.singleWallpaper ? primaryMonitorId() : selectedMonitorId;
}

function baseName(p) { return String(p).split(/[\\/]/).filter(Boolean).pop() || String(p); }

// элементы плейлиста выбранного (или основного) монитора для темы.
// Слот хранит ССЫЛКИ (itemIds) в пул config.library — резолвим в объекты {id,type,path}.
function slotItems(theme) {
  const m = config.monitors && config.monitors[editTargetId()];
  const slot = m && m[theme];
  const ids = slot && Array.isArray(slot.itemIds) ? slot.itemIds : [];
  const lib = config.library || {};
  return ids.map((id) => lib[id]).filter(Boolean);
}

async function setPreview(which, filePath, monitorId = selectedMonitorId) {
  const el = which === 'dark' ? $('#previewDark') : $('#previewLight');
  const contextId = monitorId || '';

  // A different monitor is a different visual context. Never cross-fade its old
  // wallpaper into the new monitor's geometry.
  if (el.dataset.monitorId !== contextId) {
    el.dataset.monitorId = contextId;
    el.style.backgroundImage = 'none';
    el.innerHTML = '';
    delete el.dataset.motion; // the chip went with the markup; so does its mark (BUG-035)
    el.classList.remove('empty');
    el.removeAttribute('data-bg-path');
  }

  // If the path is already set, do not reload or rebuild to prevent flickering
  if (el.dataset.bgPath === filePath) {
    return;
  }
  el.dataset.bgPath = filePath;

  // Increment load ID to cancel any pending stale loads
  const loadId = (el.dataset.loadId ? parseInt(el.dataset.loadId, 10) : 0) + 1;
  el.dataset.loadId = loadId;

  // Get current state
  const oldBg = el.style.backgroundImage;

  let newBg = '';
  let newHtml = '';
  let motion = null;

  if (filePath) {
    el.classList.remove('empty');
    // BUG-035. This preview stands for the desktop too: a moving picture shows the
    // still frame the desktop will show, and wears the chip (see stillFrameView).
    const frame = await stillFrameView(filePath);
    motion = frame ? frame.motion : null;
    const newBgUrl = (frame && frame.url) || `${await window.api.fileUrl(filePath)}?v=${Date.now()}`;
    newBg = `url("${newBgUrl}")`;
    
    // Preload image
    await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve();
      img.onerror = () => resolve(); // continue even if loading fails
      img.src = newBgUrl;
    });
  } else {
    el.classList.add('empty');
    newHtml = `<span class="preview-empty">${t('design.notSelected')}</span>`;
  }

  // If another load has started in the meantime, discard this stale update
  if (parseInt(el.dataset.loadId, 10) !== loadId) {
    return;
  }

  // Apply instantly and flicker-free (browser has the image cached now)
  if (!contentBlur.enabled() && oldBg && oldBg !== 'none' && oldBg !== newBg) {
    el.style.backgroundImage = `${newBg}, ${oldBg}`;
    setTimeout(() => {
      if (parseInt(el.dataset.loadId, 10) === loadId) {
        el.style.backgroundImage = newBg;
      }
    }, 150);
  } else {
    el.style.backgroundImage = newBg;
  }
  el.innerHTML = newHtml;
  contentBlur.bind(el, { path: filePath }, el, true);
  window.MotionBadge.sync(el, motion, t);
  applyPreviewStyle();
}

function resetPreviewsForMonitor(monitorId) {
  previewContextVersion++;
  ['#previewLight', '#previewDark'].forEach((selector) => {
    const el = $(selector);
    if (!el) return;
    const loadId = (Number.parseInt(el.dataset.loadId, 10) || 0) + 1;
    el.dataset.loadId = String(loadId);
    el.dataset.monitorId = monitorId || '';
    el.removeAttribute('data-bg-path');
    el.style.backgroundImage = 'none';
    el.innerHTML = '';
    delete el.dataset.motion; // the chip went with the markup; so does its mark (BUG-035)
    el.classList.remove('empty');
  });
}

// big preview = resolved current image (main scans folders); strip = playlist items
function renderSlot(which) {
  const theme = which === 'dark' ? 'dark' : 'light';
  const monitorId = selectedMonitorId;
  const contextVersion = previewContextVersion;
  renderStrip(theme);
  window.api.currentImage(monitorId, theme).then((cur) => {
    if (contextVersion !== previewContextVersion || monitorId !== selectedMonitorId) return;
    setPreview(theme, cur, monitorId);
  });
}

// A still thumbnail and whether the picture moves, in one round trip (BUG-035): a tile
// shows the chip exactly like a card in the library. The browser preview's stand-in API
// has no thumbInfo, so there it is the plain thumbnail.
function thumbWithMotion(path, w, h) {
  const request = typeof window.api.thumbInfo === 'function'
    ? window.api.thumbInfo(path, w, h)
    : window.api.thumb(path, w, h).then((url) => ({ url }));
  return Promise.resolve(request)
    .then((info) => ({
      url: (info && info.url) || '', motion: (info && info.motion) || null, video: (info && info.video) || null,
    }))
    .catch(() => ({ url: '', motion: null, video: null }));
}

// MEDIA-002. The chip a local card wears: ▶ and the length for a video, GIF for a picture
// that moves, nothing otherwise. `moving` is separate on purpose — only a moving PICTURE
// plays on hover; a video waits for MEDIA-003's player.
function localCardMedia(info) {
  const video = window.MotionBadge.fromVideo(info && info.video);
  const moving = video ? null : window.MotionBadge.fromLocal(info && info.motion);
  return { chip: video || moving, moving };
}

function renderStrip(theme) {
  const strip = theme === 'dark' ? $('#stripDark') : $('#stripLight');
  if (!strip) return;
  const items = slotItems(theme);
  
  // Skip rebuilding if the items are identical to prevent flickering/re-rendering
  const itemsJson = JSON.stringify(items);
  if (strip.dataset.items === itemsJson) {
    return;
  }
  strip.dataset.items = itemsJson;
  
  strip.innerHTML = '';
  items.forEach((it, idx) => {
    const el = document.createElement('div');
    el.className = 'thumb' + (it.type === 'folder' ? ' folder' : '');
    if (it.type === 'folder') {
      el.innerHTML = '<span class="thumb-ic">' + FOLDER_ICON_SVG + '</span>';
      el.title = it.path;
    } else {
      contentBlur.bind(el, { path: it.path }, el, true);
      el.title = (window.CardCaption && window.CardCaption.text(it)) || baseName(it.path);
      // small thumbnail (data-URL is instant, no flicker; avoids decoding full-size files)
      thumbWithMotion(it.path, 200, 130).then((info) => {
        if (!info.url) return;
        el.style.backgroundImage = `url("${info.url}")`;
        const moving = window.MotionBadge.fromLocal(info.motion);
        window.MotionBadge.sync(el, moving, t);
        window.MotionHover.mark(el, it.path, !!moving); // LIB-017
      });

      // Click on thumbnail → switch wallpaper to this item
      if (items.length > 1) {
        el.classList.add('clickable');
        el.addEventListener('click', async (ev) => {
          if (ev.target.closest('.thumb-remove')) return; // don't trigger on delete button
          const mon = editTargetId();
          if (!mon) return;
          // apply by PATH (folders expand, so the strip index != the slideshow index)
          const res = await window.api.setSlideshowToPath(mon, theme, it.path);
          config = (res && res.config) || res || config;
          // Clear preview cache so setPreview reloads with the new image
          const preview = theme === 'dark' ? $('#previewDark') : $('#previewLight');
          if (preview) preview.removeAttribute('data-bg-path');
          renderSlot(theme);
          renderHome();
          // Honest outcome: «Applied» only when the pick actually took effect.
          if (!toastApplyError(res && res.apply)) toast(t('toast.applied'));
        });
      }
    }
    const rm = document.createElement('button');
    rm.className = 'thumb-remove';
    rm.textContent = '×';
    rm.title = t('design.removeItem');
    rm.addEventListener('click', (ev) => {
      ev.stopPropagation();
      takeOutOfSlot(theme, { monitorId: editTargetId(), theme, itemId: it.id, index: idx });
    });
    el.appendChild(rm);
    // DESIGN-004. These tiles are photographs too, and until now they were the only ones
    // in the app with no menu at all — no star, no tags, no details, no "save as". The
    // owner asked for the same menu the library has, and it costs an adapter rather than
    // a second interface: a tile IS a pool record, so it becomes an ordinary subject that
    // additionally knows where it is placed.
    bindSlotCardContextMenu(el, it, theme, idx);
    strip.appendChild(el);
  });
}

// The one implementation of "take this out of this monitor-and-theme spot", used by the
// × on the tile and by the menu entry beside it. The pool is not touched: the picture
// stays in the library, it just stops being shown here.
//
// The index is re-resolved from the CURRENT slot before use. It was captured when the
// strip was drawn, and this app has already shipped one bug from treating a strip index
// as an identity (v1.2.0, "applied the wrong photo"): anything that changes the slot in
// between — another window, an undo, a folder going away — shifts every index after it.
async function takeOutOfSlot(theme, placement) {
  const at = CardActions.resolveSlotIndex(slotItems(theme), placement);
  if (at < 0) return;
  config = await window.api.removeSlotItem(editTargetId(), theme, at);
  renderSlot(theme);
  renderHome();
  // Re-apply after removal; an emptied slot ('no-wallpaper') is expected silence
  // (LF-QA7), only a real apply failure deserves a toast.
  if (theme === currentTheme) {
    window.api.applyNow().then((r) => toastApplyError(r, { ignoreNoWallpaper: true })).catch(() => {});
  }
}

// DESIGN-004. A tile in the Appearance strip, as an ordinary card that also knows its
// placement. `slot` is what makes "remove from this spot" appear in the menu.
function bindSlotCardContextMenu(el, item, theme, index) {
  if (!item || !item.id) return;
  CardMenu.bind(el, (point) => {
    const record = localSelectionRecord(item.path, item.type, item.id);
    record.slot = { monitorId: editTargetId(), theme, itemId: item.id, index };
    openCardMenu(CardActions.localSubject(record, poolItemForRecord(record)), el, point);
  });
}

// SLIDE-001, first slice. The big preview is the only surface that honestly knows which
// picture is on the desktop RIGHT NOW: the strip lists what the slot CONTAINS, and a
// watched folder is a single tile there, so the photo actually showing is often not in
// the strip at all. Here it is, by its real path.
//
// "Remove from this spot" is offered only when that photo is itself an item of the slot.
// When it came from a folder, taking it out would mean removing the whole folder — far
// more than the person meant — and a per-photo skip list does not exist yet (SLIDE-001).
function bindPreviewContextMenu(el, theme) {
  if (!el) return;
  CardMenu.bind(el, (point) => {
    const path = el.dataset.bgPath || '';
    if (!path) return;
    const record = localSelectionRecord(path, 'image');
    const pooled = poolItemForRecord(record);
    if (pooled) record.id = pooled.id;
    const items = slotItems(theme);
    const key = normPathKey(path);
    const at = items.findIndex((item) => item && item.type === 'image' && normPathKey(item.path) === key);
    if (at >= 0) record.slot = { monitorId: editTargetId(), theme, itemId: items[at].id, index: at };
    openCardMenu(CardActions.localSubject(record, pooled), el, point);
  });
}

function renderPreviews() {
  if (!config) return;
  renderSlot('light');
  renderSlot('dark');
}

// Theme currently used for wallpapers. It may be independent from the Windows/UI theme.
function wallTheme() {
  return (config && config.separateThemes === false) ? 'light' : currentWallpaperTheme;
}

// Включает/выключает «единый» режим интерфейса: один широкий слот вместо пары день/ночь.
function updateSeparateThemesUI() {
  const single = !!(config && config.separateThemes === false);
  document.body.classList.toggle('single-theme', single);
  // Подпись под картой мониторов: в едином режиме без слов про «пару день/ночь».
  // Меняем сам data-i18n, чтобы applyI18n() при смене языка брал актуальный ключ.
  const note = document.querySelector('#monitorBar .mon-note');
  if (note) {
    note.dataset.i18n = single ? 'design.monitorNoteSingle' : 'design.monitorNote';
    note.textContent = t(note.dataset.i18n);
  }
}

// Adwaita-style line icons for light/dark. These replace the ☀️/🌙 emoji, which the OS
// drew as full-colour glyphs that clashed with the rest of the interface and shifted with
// the emoji font. Static markup only (no interpolation), so innerHTML stays safe.
const THEME_ICON_SVG = {
  light: '<svg class="theme-ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="3.2"/><path d="M8 1.5V3.2M8 12.8v1.7M1.5 8h1.7M12.8 8h1.7M3.4 3.4 4.6 4.6M11.4 11.4l1.2 1.2M12.6 3.4 11.4 4.6M4.6 11.4 3.4 12.6"/></svg>',
  dark: '<svg class="theme-ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><path d="M14 8.53A6 6 0 1 1 7.47 2 4.67 4.67 0 0 0 14 8.53z"/></svg>',
};
// Оставшиеся эмодзи интерфейса, добитые тем же способом, что ☀️/🌙: ОС рисовала их
// цветными глифами шрифта Segoe UI Emoji, которые не совпадали по весу с линейным набором
// и ездили вместе со шрифтом. Разметка статическая (без подстановок), поэтому innerHTML безопасен.
const PANEL_ICON_SVG = {
  // Совет дня — лампочка.
  tip: '<svg class="panel-ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.6a4.4 4.4 0 0 0-2.6 7.95c.4.3.63.76.63 1.25h3.94c0-.49.23-.95.63-1.25A4.4 4.4 0 0 0 8 1.6z"/><path d="M6.4 12.6h3.2M6.9 14.4h2.2"/></svg>',
  // Обновление скачано и ждёт перезапуска — стрелка «установить», а не ракета: она
  // говорит, что версия уже лежит на диске, а не что что-то взлетает.
  update: '<svg class="panel-ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v7.4M4.9 6.5 8 9.6l3.1-3.1"/><path d="M2.8 12.6h10.4"/></svg>',
};
// Заглушка папки в полосе миниатюр «Оформления».
const FOLDER_ICON_SVG = '<svg class="thumb-ic-svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" aria-hidden="true"><path d="M1.9 4.2c0-.5.4-.9.9-.9h3l1.4 1.6h6c.5 0 .9.4.9.9v6.1c0 .5-.4.9-.9.9H2.8a.9.9 0 0 1-.9-.9V4.2z"/></svg>';

// Pin badge for a manual override, drawn as a thumbtack (head + stem) instead of the 📌 emoji.
const THEME_PIN_SVG = '<span class="theme-pin" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="8" cy="5.6" r="4" fill="currentColor" stroke="none"/><path d="M8 9.8v3.4"/></svg></span>';

function setThemeIndicatorIcon(theme, pinned) {
  const el = $('#heroIcon');
  if (!el) return;
  el.innerHTML = THEME_ICON_SVG[theme === 'dark' ? 'dark' : 'light'] + (pinned ? THEME_PIN_SVG : '');
}

function applyThemeToUI(theme) {
  currentTheme = theme;
  document.documentElement.classList.toggle('dark', theme === 'dark');

  const isDark = theme === 'dark';
  setThemeIndicatorIcon(isDark ? 'dark' : 'light', false);
  $('#heroSub').textContent = isDark ? t('home.themeDark') : t('home.themeLight');

  // Theme indicator doubles as a toggle: a pin badge marks a manual override (forced
  // light/dark), no pin means Auto. Tooltip explains the current mode + that it's clickable.
  if (config) {
    const mode = config.themeOverride;
    const ind = $('#themeIndicator');
    ind.style.cursor = 'pointer';
    if (mode === 'light') {
      ind.title = t('home.forceLight');
      setThemeIndicatorIcon('light', true);
    } else if (mode === 'dark') {
      ind.title = t('home.forceDark');
      setThemeIndicatorIcon('dark', true);
    } else {
      ind.title = t('home.themeAuto');
    }
  }

  // Подсвечиваем карточку слота, из которого СЕЙЧАС берутся обои (в едином режиме это
  // всегда светлый/общий слот, независимо от темы Windows).
  const activeSlot = wallTheme();
  document.querySelectorAll('.wallcard').forEach((c) => {
    c.style.outline = c.dataset.theme === activeSlot ? '2px solid var(--accent)' : 'none';
    c.style.outlineOffset = '1px';
  });
}

function setSwitch(el, on) {
  el.setAttribute('aria-checked', on ? 'true' : 'false');
}

function currentStealth() {
  const raw = config && config.triggers ? config.triggers.stealth : null;
  if (raw && typeof raw === 'object') {
    return {
      enabled: !!raw.enabled,
      startup: raw.startup !== false,
      wakeup: raw.wakeup !== false,
      interval: !!raw.interval,
      timeoutMin: raw.timeoutMin || 5,
    };
  }
  return { enabled: !!raw, startup: true, wakeup: true, interval: false, timeoutMin: 5 };
}

function setScopeCheckbox(el, checked, disabled) {
  if (!el) return;
  el.checked = !!checked;
  el.disabled = !!disabled;
  const wrap = el.closest('.stealth-scope-check');
  if (wrap) wrap.classList.toggle('disabled', !!disabled);
}

function renderSharedCoordinates() {
  const sch = (config && config.themeSchedule) || {};
  for (const id of ['#latInput', '#wallpaperLatInput']) if ($(id)) $(id).value = sch.lat || '';
  for (const id of ['#lngInput', '#wallpaperLngInput']) if ($(id)) $(id).value = sch.lng || '';
}

function renderWallpaperSchedule() {
  const sch = (config && config.wallpaperSchedule) || { mode: 'system', lightStart: '07:00', darkStart: '20:00' };
  if ($('#selWallpaperMode')) $('#selWallpaperMode').value = sch.mode || 'system';
  if ($('#wallpaperLightStart')) $('#wallpaperLightStart').value = sch.lightStart || '07:00';
  if ($('#wallpaperDarkStart')) $('#wallpaperDarkStart').value = sch.darkStart || '20:00';
  if ($('#wallpaperTimes')) $('#wallpaperTimes').hidden = (sch.mode !== 'time');
  if ($('#wallpaperSun')) $('#wallpaperSun').hidden = (sch.mode !== 'sun');
  renderSharedCoordinates();
}

function renderThemeSchedule() {
  const sch = (config && config.themeSchedule) || { mode: 'off', lightStart: '07:00', darkStart: '20:00', lat: '', lng: '' };
  const sel = $('#selThemeMode');
  if (sel) sel.value = sch.mode || 'off';
  if ($('#lightStart')) $('#lightStart').value = sch.lightStart || '07:00';
  if ($('#darkStart')) $('#darkStart').value = sch.darkStart || '20:00';
  if ($('#themeTimes')) $('#themeTimes').hidden = (sch.mode !== 'time');
  if ($('#themeSun')) $('#themeSun').hidden = (sch.mode !== 'sun');
  renderSharedCoordinates();
}

function updateSlideshowControls() {
  const ss = (config && config.slideshow) || { enabled: false, intervalEnabled: true, intervalMin: 30, order: 'sequential' };
  const trig = (config && config.triggers) || {};
  const stealth = currentStealth();
  setSwitch($('#swSlideshow'), !!ss.enabled);
  setSwitch($('#swSlideInterval'), ss.intervalEnabled !== false);
  if ($('#slideInterval')) $('#slideInterval').value = ss.intervalMin || 30;
  if ($('#slideInterval')) $('#slideInterval').hidden = ss.intervalEnabled === false;
  if ($('#selSlideOrder')) $('#selSlideOrder').value = ss.order || 'sequential';
  setSwitch($('#swTriggerStartup'), !!trig.onStartup);
  setSwitch($('#swTriggerWakeup'), !!trig.onWakeup);
  setSwitch($('#swTriggerStealth'), !!stealth.enabled);
  document.querySelectorAll('.slideshow-option').forEach((row) => { row.hidden = !ss.enabled; });
  const scopeRow = $('#rowTriggerStealthScope');
  if (scopeRow) scopeRow.hidden = !ss.enabled || !stealth.enabled;
  setScopeCheckbox($('#cbStealthStartup'), stealth.startup, !trig.onStartup);
  setScopeCheckbox($('#cbStealthWakeup'), stealth.wakeup, !trig.onWakeup);
  setScopeCheckbox($('#cbStealthInterval'), stealth.interval, ss.intervalEnabled === false);
  const list = $('#slideshowList');
  if (list) list.classList.toggle('collapsed', !ss.enabled);
}

async function renderConfig() {
  renderPreviews();
  applyPreviewStyle();
  setSwitch($('#swSeparate'), config.separateThemes !== false);
  updateSeparateThemesUI();
  setSwitch($('#swStartup'), config.autostart);
  setSwitch($('#swStartMin'), config.startMinimized !== false);
  setSwitch($('#swSingle'), !!config.singleWallpaper);
  setSwitch($('#swTelemetry'), !!config.telemetry);
  setSwitch($('#swGameMode'), !!config.gameModeBlock);
  const swDuplicates = $('#swDuplicateCheck');
  if (swDuplicates) setSwitch(swDuplicates, !config.libraryChecks || config.libraryChecks.duplicates !== false);
  setSwitch($('#swNotifyFail'), config.notifyOnFailure !== false);
  $('#selStyle').value = config.style || 'fill';
  const selVb = $('#selViewerBackground');
  selVb.value = config.viewerBackground || 'ambient';
  if (!selVb.value) selVb.value = 'ambient'; // a stored mode that isn't exposed yet → show ambient
  updateSingleWallRow();
  updateSlideshowControls();
  renderWallpaperSchedule();
  renderThemeSchedule();

  // Hotkeys
  const hk = config.hotkeys && config.hotkeys.nextWallpaper;
  const isEnabled = hk ? !!hk.enabled : false;
  const shortcutText = (hk && hk.shortcut) ? hk.shortcut : '';
  setSwitch($('#swShortcutEnabled'), isEnabled);
  const recBtn = $('#btnRecordShortcut');
  if (recBtn) {
    if (shortcutText) {
      recBtn.textContent = shortcutText;
      recBtn.classList.add('assigned');
    } else {
      recBtn.textContent = t('shortcuts.pressKeys');
      recBtn.classList.remove('assigned');
    }
  }
  const clearBtn = $('#btnClearShortcut');
  if (clearBtn) {
    clearBtn.hidden = !shortcutText;
  }
}

// ---------------------------------------------------------------------------
// Library (content pool) — browse/organize all wallpapers, assign from a card.
// ---------------------------------------------------------------------------
const LIB = {
  filter: 'all', sort: 'added', q: '', tags: [], tagMenu: '', availableTags: null, folderPath: null, crumbs: [], shuffleRank: {},
  selection: window.CardInteraction.createSelectionModel(), aspectCache: new Map(), sizeCache: new Map(),
  poolBySelectionKey: new Map(),
};
// The trash. Named rather than repeated as a string literal because a photo in there
// is REMOVED: the only things it may offer are putting it back and deleting its file.
// Every "is this allowed here" check asks this one question, so a new view or a new
// card type cannot quietly grow an action the trash is not supposed to have.
function inRemovedView() { return LIB.filter === 'removed'; }

// MEDIA-004. The Library's "Filters": which kinds of file show (photo, GIF, video). The
// choice starts as the person's usual set (LIB-033, config.libraryKinds) and a change
// they did not remember ends with the window (owner 2026-11-07: a filter forgotten across
// a restart reads as "my photos are gone"). It applies in "All", "Favorites" and an opened folder — the
// views of single files — and narrows the list in libNarrow, beside the search and tags,
// before the one shared grid sees it.
const KIND = {
  on: window.LibraryKind.KINDS.slice(),
  saved: window.LibraryKind.KINDS.slice(), // LIB-033: the person's usual set (config.libraryKinds)
  moving: new Map(),   // path key -> true (moves) / false (still) / null (unreadable for now)
  asking: new Set(),   // path keys whose answer is on its way
  staleAsking: new Set(), // path keys replaced on disk while a motion request was in flight (BUG-081)
  queue: [],
  pumping: false,
  version: 0,          // bumped as answers arrive, so a tab switch back rebuilds
};
function kindFilterApplies() {
  return LIB.filter === 'all' || LIB.filter === 'favorite' || (LIB.filter === 'folder' && !!LIB.folderPath);
}
function kindFilterActive() {
  return kindFilterApplies() && window.LibraryKind.isNarrowed(KIND.on);
}
function entryKind(entry, itemOf) {
  const item = itemOf(entry);
  return window.LibraryKind.kindOf({
    path: entry.path,
    // A cloud favourite is a site card: no file here, its kind is what the site said.
    local: !(entry.kind && entry.kind !== 'local'),
    item,
    folder: !!(item && item.type === 'folder'),
  }, (p) => {
    // Unreadable for now counts as a photo until the next change of the ticks asks again.
    const moving = KIND.moving.get(normPathKey(p));
    return moving === null ? false : moving;
  });
}
// BUG-081: drop cached motion/thumb/aspect only for paths that changed on disk so unreplaced
// files keep their cached state and are never re-read.
function invalidateReplacedPaths(paths) {
  if (!Array.isArray(paths) || !paths.length) return;
  let cleared = false;
  for (const p of paths) {
    const key = normPathKey(p);
    if (!key) continue;
    KIND.moving.delete(key);
    if (KIND.asking.has(key) && KIND.staleAsking) KIND.staleAsking.add(key);
    thumbUrlCache.delete(key);
    if (LIB && LIB.aspectCache) LIB.aspectCache.delete(key);
    cleared = true;
  }
  if (cleared) KIND.version += 1;
}
// A file main could not read (a drive that was away, a locked file, a failed call) is asked
// about again when the ticks change, so it does not stay a "photo" until a restart.
function retryUnreadKinds() {
  for (const [key, moving] of KIND.moving) if (moving === null) KIND.moving.delete(key);
}
// Ask main about the files whose kind is still unknown, a few hundred at a time, and
// redraw after each answer: the grid fills in as the check goes (owner 2026-11-07).
function scheduleKindCheck(list, itemOf) {
  if (!window.LibraryKind.needsMotion(KIND.on)) return;
  for (const entry of list) {
    if (entryKind(entry, itemOf) !== null) continue;
    const key = normPathKey(entry.path);
    if (!key || KIND.asking.has(key)) continue;
    KIND.asking.add(key);
    KIND.queue.push(entry.path);
  }
  if (!KIND.pumping && KIND.queue.length) pumpKindCheck();
}
async function pumpKindCheck() {
  KIND.pumping = true;
  try {
    while (KIND.queue.length) {
      const chunk = KIND.queue.splice(0, 400);
      let answers = [];
      try { answers = await window.api.mediaMotionMany(chunk); } catch { answers = []; }
      chunk.forEach((p, i) => {
        const key = normPathKey(p);
        KIND.asking.delete(key);
        if (KIND.staleAsking && KIND.staleAsking.delete(key)) return;
        const answer = Array.isArray(answers) ? answers[i] : null;
        KIND.moving.set(key, typeof answer === 'boolean' ? answer : null);
      });
      KIND.version += 1;
      if (activePage === 'library' && kindFilterActive()) renderLibrary();
    }
  } finally {
    KIND.pumping = false;
  }
}
function renderLibFilterButton() {
  const button = $('#libFilterToggle');
  if (!button) return;
  const applies = kindFilterApplies();
  button.hidden = !applies;
  const popover = $('#libFilterPopover');
  if (!applies && popover && popover.matches(':popover-open')) popover.hidePopover();
  // LIB-033. The dot means "not your usual set", not "something is hidden": a person whose
  // usual set is photos only sees no dot while they are on it.
  const changed = !window.LibraryKind.same(KIND.on, KIND.saved);
  const badge = $('#libFilterCount');
  if (badge) badge.hidden = !changed;
  renderKindFooter(changed);
  const on = new Set(KIND.on);
  document.querySelectorAll('#libKindOptions input[data-kind]').forEach((input) => {
    input.checked = on.has(input.dataset.kind);
    // The last tick cannot be cleared, as with Online's sources.
    input.disabled = input.checked && on.size === 1;
  });
}
// One tick changed in "Filters": new choice, unreadable files asked again, selection cleared.
function setKindTick(kind, checked) {
  KIND.on = window.LibraryKind.toggle(KIND.on, kind, checked);
  retryUnreadKinds();
  clearSelection();
  syncSelectionUI();
  renderLibrary();
}
// LIB-033. "Remember" and "Reset". They show only while the ticks differ from the usual
// set, so a person who never changes anything never sees them. "Remember" holds its
// "Remembered" for a moment before the row folds away: the fold alone reads as "gone".
const KIND_SAVED_HOLD_MS = 900;
let kindSaving = false;
// The wide button is the pointed-at one. Both hints sit in the markup on top of each other,
// so the hint is always as tall as the longer one and changing it never moves the popover.
function setKindActive(act) {
  const footer = $('#libKindFooter');
  if (footer) footer.dataset.active = act;
}
function renderKindFooter(changed) {
  const footer = $('#libKindFooter');
  const open = changed || kindSaving;
  if (footer) {
    // Opening starts with "Remember" wide again, as the more likely press.
    if (open && !footer.classList.contains('open')) setKindActive('save');
    footer.classList.toggle('open', open);
    footer.querySelectorAll('button').forEach((b) => { b.tabIndex = open ? 0 : -1; });
  }
}
async function rememberKinds() {
  if (kindSaving) return;
  kindSaving = true;
  const popover = $('#libFilterPopover');
  popover?.classList.add('lkf-saved');
  try {
    config = await window.api.setConfig({ libraryKinds: KIND.on });
    KIND.saved = window.LibraryKind.normalize(config.libraryKinds);
    renderLibFilterButton(); // the dot goes at once; the row waits for its tick
  } catch (err) {
    console.warn('[LIB-033] remember failed', err);
    kindSaving = false;
    popover?.classList.remove('lkf-saved');
    renderLibFilterButton();
    return;
  }
  await new Promise((resolve) => { setTimeout(resolve, KIND_SAVED_HOLD_MS); });
  kindSaving = false;
  renderLibFilterButton();
  // The class goes once the row has folded, so "Remembered" does not flick back mid-fold.
  setTimeout(() => popover?.classList.remove('lkf-saved'), 320);
}
function resetKinds() {
  if (kindSaving || window.LibraryKind.same(KIND.on, KIND.saved)) return;
  KIND.on = KIND.saved.slice();
  retryUnreadKinds();
  clearSelection();
  syncSelectionUI();
  renderLibrary();
}
function initLibraryFilterMenu() {
  const popover = $('#libFilterPopover');
  if (!popover) return;
  // The window opens on the usual set; nothing a past session changed carries over.
  KIND.saved = window.LibraryKind.normalize(config && config.libraryKinds);
  KIND.on = KIND.saved.slice();
  bindAnchoredPopover(popover, () => $('#libFilterToggle'));
  $('#libKindOptions')?.addEventListener('change', (event) => {
    const kind = event.target && event.target.dataset.kind;
    if (kind) setKindTick(kind, event.target.checked);
  });
  popover.addEventListener('click', (event) => {
    const act = event.target.closest && event.target.closest('[data-act]');
    if (act && act.dataset.act === 'save') rememberKinds();
    else if (act && act.dataset.act === 'reset') resetKinds();
  });
  // Whichever button the pointer or focus is on grows; the other shrinks to its icon and
  // stays so until the pointer reaches it (the owner's sketch, 2026-11-20).
  const footer = $('#libKindFooter');
  const point = (event) => {
    const btn = event.target.closest && event.target.closest('.lkf-btn');
    if (btn && !kindSaving) setKindActive(btn.dataset.act);
  };
  footer?.addEventListener('pointerover', point);
  footer?.addEventListener('focusin', point);
  renderLibFilterButton();
}
let libraryBatchAssignPending = false;
let libraryBatchRemovePending = false;
const folderInfoCache = new Map(); // path key -> shared promise for virtualized folder cards
let folderCardEpoch = 0;           // rebuild visible collages after their directory contents change
let allViewToken = 0;   // guards async folder/All renders against races
let thumbIO = null;     // IntersectionObserver that loads thumbnails on scroll
const deferredLiveRefresh = window.DeferredRefresh.create(['home', 'library']);
let lastLibRenderKey = '';     // view+content the grid was last rendered for; skip rebuild when unchanged
let lastLibViewKey = '';       // view IDENTITY only (filter/folder/query/sort); scroll resets to top only when THIS changes
let activePage = 'home';       // current top-level tab; used to save/restore per-tab scroll

// BUG-041. Куда вернуться, если настройки закрывают той же шестернёй, которой открыли.
// Запоминается вкладка, с которой ушли, а не «главная по умолчанию»: человек нажал
// шестерню из библиотеки и ожидает вернуться в библиотеку, а не в начало.
let pageBeforePrefs = 'home';

// Решение «что делает клик по шестерне» отделено от обработчика, чтобы его можно было
// проверить тестом: сам обработчик трогает DOM, а это — чистый выбор страницы.
function gearTargetPage(current, previous) {
  if (current !== 'prefs') return 'prefs';
  // Возврат в prefs зациклил бы кнопку: она перестала бы закрывать что-либо.
  return previous && previous !== 'prefs' ? previous : 'home';
}
const pageScroll = { home: 0, library: 0, design: 0, prefs: 0 }; // remembered scrollTop per tab
// BUG-040. One position per LIST inside the Library tab — see renderer/view-scroll.js.
const libViewScroll = window.ViewScroll.createViewScrollMemory();
// Where the list being opened should end up once its grid exists. Carried rather than
// applied at once, because a grid that has not been built yet is as tall as the previous
// one and would clamp the number away. `until` bounds the attempt: a list whose content
// never grows back that far must not keep grabbing the scrollbar minutes later.
let pendingLibraryScroll = null;

// What counts as "the same list". The Online feed's own sub-view is part of it: search
// results and cloud favourites are two lists behind one rail button.
function libViewKey() {
  const parts = [LIB.filter, LIB.folderPath || '', LIB.q || '', LIB.sort || '', LibrarySearch.tagKey(LIB.tags), KIND.on.join(',')];
  if (LIB.filter === 'online') parts.push(ONLINE.view || 'search');
  return parts.join('|');
}

// Put the list back where it was, once there is something to scroll. Called after every
// grid mount: the first one may still be short (folders expand asynchronously), so the
// attempt survives until it lands or the window closes.
function applyPendingLibraryScroll() {
  if (!pendingLibraryScroll) return;
  if (Date.now() > pendingLibraryScroll.until) { pendingLibraryScroll = null; return; }
  const root = libScrollRoot();
  if (!root) return;
  const want = pendingLibraryScroll.top;
  root.scrollTop = want;
  pageScroll.library = root.scrollTop;
  // Landed (or as close as this content allows right now) — stop trying.
  if (root.scrollTop >= want - 2) pendingLibraryScroll = null;
}

// The user has taken over. Whatever we were still trying to restore is now wrong.
function cancelPendingLibraryScroll() {
  pendingLibraryScroll = null;
}

// DESIGN-007. Pressing the tab or the Library section that is already open takes the list
// back to the top — the way home after a long scroll. Nothing else changes: not the
// search, sort, filters, the loaded feed or the open folder. Going to ANOTHER tab or list
// and back still restores where the user was (pageScroll and BUG-040's per-list memory);
// only a second press on the open one means "top".
//
// A long way is jumped rather than animated: a smooth scroll through thousands of rows
// makes the virtual grid build every window on the way.
const SCROLL_TOP_SMOOTH_SCREENS = 3;
function scrollOpenViewToTop() {
  const page = document.querySelector('.page');
  if (!page) return;
  cancelPendingLibraryScroll(); // a restore still in flight would pull the list back down
  const far = page.scrollTop > page.clientHeight * SCROLL_TOP_SMOOTH_SCREENS;
  const still = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (far || still || typeof page.scrollTo !== 'function') page.scrollTop = 0;
  else page.scrollTo({ top: 0, behavior: 'smooth' });
  if (Object.prototype.hasOwnProperty.call(pageScroll, activePage)) pageScroll[activePage] = 0;
}

// A press on a top tab: another tab opens as before, the open one goes to the top.
function openPageOrTop(name) {
  if (name === activePage) scrollOpenViewToTop();
  else showPage(name);
}

// Where the list is scrolled RIGHT NOW, asked of the page itself.
//
// `pageScroll.library` looks like the same fact and is not: the grid only reports into it
// when it restores an anchor, and `showPage` only samples it while switching tabs. Between
// those it can sit at 0 through a thousand points of scrolling — which it did, and the
// first version of this fix duly remembered every list's position as "the top". Measured
// on the live app, not reasoned about; every unit test passed over it.
function currentLibraryScrollTop() {
  const root = libScrollRoot();
  return root ? root.scrollTop : pageScroll.library;
}
let justifiedFrame = 0;
const justifiedPending = new Set();
let aspectLayoutTimer = 0;
let libLazyKick = null;
let thumbRequestPriority = 0;
let lastLibraryScrollAt = 0;
const libraryResizeSession = window.ResizeAnchor.createSession();
let libraryViewAnchor = null;
let libraryAnchorFrame = 0;
let libraryResizeFinishTimer = 0;
let libraryResizeLastChangeAt = 0;
let libraryResizeActive = false;
const LIB_RESIZE_SETTLE_MS = 120;
// BUG-020. `sortTouched` is the ONE exception to "an empty search box means the curated
// front page". It is set only when the user changes the ordering while the box is empty
// — at that point the control has to do what it says, or it reads as broken — and it is
// deliberately NOT persisted and NOT remembered past a real search. So the front page
// always comes back curated on the next visit; the ordering the user keeps is the one
// that applies to their searches.
const INTERNET = { q: '', kinds: window.LibraryKind.KINDS.slice(), sort: 'date_added', purity: { sfw: true, sketchy: false, nsfw: false }, resume: null, nsfwAvailable: false, searched: false, statusFetched: false, sortTouched: false, providerNames: {},
  // ONL-004. How many each site found for the current search, and whether the screen filter
  // ran (then no number is honest). Filled from main's reply, shown beside each site in Sources.
  totals: {}, sizeFiltered: false,
  // LIB-014 stage 3. Sites that sat this search out because it has more words than they take
  // ({ id: { max, sortHelps } }), and whether nobody was left to ask because of it.
  paused: {}, allPaused: false };
const INTERNET_TAG_SUGGEST = { timer: 0, seq: 0, cache: new Map(), items: [], index: -1, token: null };
const INTERNET_TAG_SUGGEST_DEBOUNCE_MS = 450;
const INTERNET_TAG_SUGGEST_MIN_LEN = 3;
const GALLERY_MAX_PAYLOAD_ITEMS = 500;
const LIB_THUMB_PRELOAD_PX = 800;
const LIB_THUMB_PRELOAD_MARGIN = `${LIB_THUMB_PRELOAD_PX}px`;
// Virtualized grid: rows within viewport ± this margin stay materialized. Must be
// larger than the thumb preload margin so thumbnails still start loading off-screen.
const LIB_VIRTUAL_OVERSCAN_PX = 1600;
// Cloud C2: capability state (environment/available/reason) fetched once from main.
const CLOUD = { cap: null, fetched: false };
// Unified online feed state. view = 'search' | 'favorites'; loaded gates the initial
// auto-search and is reset when leaving the Online tab (so signed R2 URLs stay fresh).
const ONLINE = {
  view: 'search', loaded: false, loading: false, generation: 0, renderEpoch: 0, entries: [],
};
const onlineVideoMetadata = window.OnlineVideoMetadata.createCache();
window.api.onOnlineVideoMetadata?.(applyOnlineVideoMetadata);

function applyOnlineVideoMetadata({ key, facts }) {
  if (!onlineVideoMetadata.remember(key, facts) || !facts?.durationMs) return;
  for (const card of document.querySelectorAll('.lib-card[data-video]')) {
    const entry = card.__galleryItem;
    if (entry?.kind === 'internet' && window.OnlineVideoMetadata.key(entry.raw) === key) {
      window.MotionBadge.sync(card, window.MotionBadge.fromVideo(onlineVideoMetadata.forItem(entry.raw)), t);
    }
  }
}
// ONL-003. Whether reaching the end of the feed may ask for another page — see
// renderer/auto-load.js for why this is suspicious by design.
const onlineAutoLoad = window.AutoLoad.createAutoLoader();
// BUG-048. The watcher of the feed's end, kept so it can be asked again after a round
// (recheckOnlineAutoLoad), and the one pending "ask again after the gap".
let onlineAutoLoadWatch = null;
let onlineAutoLoadRetry = 0;
// Cloud C4: account/session state (renderer-safe; the token never leaves main).
const CLOUDAUTH = { state: null, fetched: false, signingIn: false };
// ONL-002 stage 4. Favorites sync as main reports it: off, syncing, ok, offline, error,
// paused; `held` = links that did not fit in the account and live only on this computer.
const BOOKMARK_SYNC = { state: 'off', held: 0 };
// Cloud C5: account-synced favorites (ids of catalog items the user has hearted).
const CLOUDFAV = { ids: new Set(), fetched: false };

function setLibCardAspect(card, aspect, opts = {}) {
  if (!card) return;
  const safe = window.JustifiedLayout.normalizeAspect(aspect, 0.65, 3);
  const previous = Number(card.dataset.aspect);
  if (Number.isFinite(previous) && Math.abs(previous - safe) < 0.005) return;
  card.dataset.aspect = String(safe);
  const grid = card.closest('.lib-grid');
  if (grid) {
    // Virtualized grid: the layout is computed from the entries list, so the refined
    // aspect must land in the virtual state too (keyed by combined index) — the card
    // itself may be dematerialized and rebuilt later.
    const virtual = grid.__virtual;
    const gridIndex = Number(card.dataset.virtualIndex);
    if (virtual && typeof virtual.setAspect === 'function'
      && Number.isInteger(gridIndex) && gridIndex >= 0) {
      virtual.setAspect(gridIndex, safe, { relayout: false });
    }
    if (opts.deferred) scheduleDeferredJustifiedLayout(grid);
    else scheduleJustifiedLayout(grid);
  }
}

function knownLibAspect(item, p, fallbackAspect = 0) {
  const direct = item && Number(item.aspect);
  if (Number.isFinite(direct) && direct > 0) return direct;
  if (item && item.width > 0 && item.height > 0) return item.width / item.height;
  const cached = LIB.aspectCache.get(normPathKey(p || (item && item.path))) || 0;
  if (cached) return cached;
  const fallback = Number(fallbackAspect);
  return Number.isFinite(fallback) && fallback > 0 ? fallback : 0;
}

function primeLibCardAspect(card, item, p, fallbackAspect = 0) {
  const aspect = knownLibAspect(item, p, fallbackAspect);
  card.dataset.aspectKnown = aspect > 0 ? 'true' : 'false';
  setLibCardAspect(card, aspect || 1.6);
}

function layoutLibGrid(grid, suppliedAnchor = null) {
  if (!grid || !grid.isConnected) return;
  // Virtualized grid (#libGrid in All/folder views): geometry comes from the full
  // entries list, not from DOM children — delegate and keep the scroll anchor.
  if (grid.__virtual && typeof grid.__virtual.relayout === 'function') {
    const sessionAnchor = suppliedAnchor || currentLibraryResizeAnchor();
    const rememberedAnchor = !sessionAnchor
      && isMaterializedLibraryViewAnchor(libraryViewAnchor, grid) ? libraryViewAnchor : null;
    const scrollAnchor = sessionAnchor
      || rememberedAnchor
      || captureLibraryScrollAnchor(grid);
    const previousWidth = Number(grid.__virtual.layoutWidth) || 0;
    const shrinking = previousWidth > 0 && window.UnifiedGrid.measureWidth(grid) <= previousWidth - window.UnifiedGrid.WIDTH_EPSILON;
    const relayout = grid.__virtual.relayout({
      // Expand keeps the established c23e257 path. Shrink gets a bounded one-pass
      // plan from the logical anchor so it never materializes the false viewport
      // represented by the old pixel scrollTop in the new, taller geometry.
      anchor: shrinking ? scrollAnchor : null,
    });
    if (!relayout || !relayout.anchorRestored) restoreLibraryScrollAnchor(scrollAnchor, grid);
    if (!currentLibraryResizeAnchor()) {
      libraryViewAnchor = scrollAnchor || captureLibraryScrollAnchor(grid);
    }
    return;
  }
  const width = window.UnifiedGrid.measureWidth(grid);
  if (width < 40) return;
  const cards = Array.from(grid.children).filter((el) => el.classList.contains('lib-card'));
  if (!cards.length) return;
  const scrollAnchor = suppliedAnchor
    || currentLibraryResizeAnchor()
    || libraryViewAnchor
    || captureLibraryScrollAnchor(grid);
  const targetHeight = window.VirtualWindow.responsiveTargetHeight(width);
  const boxes = window.JustifiedLayout.layout(
    cards.map((card) => Number(card.dataset.aspect) || 1.6),
    width,
    { gap: 10, targetHeight, minAspect: 0.65, maxAspect: 3 }
  );
  cards.forEach((card, i) => {
    const box = boxes[i];
    card.style.width = `${box.width.toFixed(2)}px`;
    card.style.height = `${box.height.toFixed(2)}px`;
  });
  restoreLibraryScrollAnchor(scrollAnchor, grid);
  if (!currentLibraryResizeAnchor()) {
    libraryViewAnchor = scrollAnchor || captureLibraryScrollAnchor(grid);
  }
}

function scheduleJustifiedLayout(grid) {
  if (grid) justifiedPending.add(grid);
  if (justifiedFrame) return;
  justifiedFrame = requestAnimationFrame(() => {
    justifiedFrame = 0;
    const grids = Array.from(justifiedPending);
    justifiedPending.clear();
    grids.forEach(layoutLibGrid);
  });
}

function scheduleAllLibraryLayouts() {
  scheduleJustifiedLayout(activeLibraryGrid());
}

// ids referenced by any monitor×theme slot (to mark assigned items)
function assignedIds() {
  const set = new Set();
  for (const m of Object.values(config.monitors || {})) {
    for (const th of ['light', 'dark']) {
      const s = m[th];
      if (s && Array.isArray(s.itemIds)) s.itemIds.forEach((id) => set.add(id));
    }
  }
  return set;
}

// The part of the grid that needs a FULL rebuild when it changes: pool items + their
// favorite/type + the sort. Separated from the assigned set so that an assignment-only
// change (which only flips a card's .assigned ring) can be refreshed in place instead
// of flashing the whole grid.
function libraryContentSig() {
  const lib = (config && config.library) || {};
  // LIB-014: with words in the search box, editing a tag can take a photo into the list or
  // out of it, so whether each record answers the search is part of what the grid shows.
  const words = LibrarySearch.parse(LIB.q);
  const items = Object.keys(lib).sort().map((id) => {
    const it = lib[id] || {};
    return id + (it.favorite ? '*' : '') + (it.type === 'folder' ? 'F' : '')
      + (LIB.tags.length && libMatchesTag(it) ? 'T' : '')
      + (words.length && LibrarySearch.matches(words, baseName(it.path || ''), it.tags) ? 'Q' : '');
  }).join(',');
  return `${items}|${(config && config.librarySort) || ''}`;
}

// LIB-014. Did the new config take a record that was already in the pool into the search
// results or out of them (an edited tag, a moved file)? The in-place upgrade in onConfig
// handles only freshly materialized photos; one broadcast can carry both, and then that
// shortcut must not stand in for a rebuild.
function libSearchMembershipChanged(prevLibrary) {
  const words = LibrarySearch.parse(LIB.q);
  if (!words.length) return false;
  const next = (config && config.library) || {};
  return Object.keys(prevLibrary || {}).some((id) => {
    const was = prevLibrary[id];
    const now = next[id];
    if (!was || !now) return false; // a removal already forces the rebuild
    return LibrarySearch.matches(words, baseName(was.path || ''), was.tags)
      !== LibrarySearch.matches(words, baseName(now.path || ''), now.tags);
  });
}

// Which items are assigned to a monitor — affects only the .assigned highlight.
function assignedSig() {
  return [...assignedIds()].sort().join(',');
}

// Cheap fingerprint of everything the Library grid renders from (content + assigned).
// Used to skip a wasteful full re-render on config broadcasts that don't touch the
// library (theme, schedule, viewer background, …) — those were flashing the whole grid.
function librarySignature() {
  return `${libraryContentSig()}|${assignedSig()}`;
}

// Full identity of what the Library grid currently shows (view + filter + folder +
// query + sort + content). When this is unchanged, a tab switch back to Library can
// reuse the existing DOM (and its loaded thumbnails) instead of rebuilding/flashing.
function libRenderKey() {
  return [LIB.filter, LIB.folderPath || '', LIB.q || '', LIB.sort || '', LibrarySearch.tagKey(LIB.tags), KIND.on.join(','), KIND.version, librarySignature()].join('');
}


// Tag → number of pool items carrying it (popularity). Used by the assign-menu autocomplete.
function libTagCounts() {
  const counts = {};
  Object.values(config.library || {}).forEach((it) => (it.tags || []).forEach((tg) => { counts[tg] = (counts[tg] || 0) + 1; }));
  return counts;
}

// Сортировка массива на месте по LIB.sort (added/name/size/shuffle). `get` — аксессоры,
// чтобы одна логика работала и для элементов пула, и для записей плоского «Все» ({path,item,id}).
function sortItems(arr, get) {
  const g = {
    path: (x) => x.path,
    added: (x) => x.addedAt || 0,
    modified: (x) => x.modifiedAt || 0,
    size: (x) => x.size || 0,
    id: (x) => x.id,
    ...(get || {}),
  };
  const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  const byName = (a, b) => baseName(g.path(a)).localeCompare(baseName(g.path(b)));
  if (LIB.sort === 'name') arr.sort((a, b) => baseName(g.path(a)).localeCompare(baseName(g.path(b))));
  else if (LIB.sort === 'size') arr.sort((a, b) => g.size(b) - g.size(a));
  else if (LIB.sort === 'shuffle') {
    arr.forEach((x) => { const id = g.id(x); if (LIB.shuffleRank[id] === undefined) LIB.shuffleRank[id] = Math.random(); });
    arr.sort((a, b) => LIB.shuffleRank[g.id(a)] - LIB.shuffleRank[g.id(b)]);
  } else {
    arr.sort((a, b) => number(g.added(b)) - number(g.added(a))
      || number(g.modified(b)) - number(g.modified(a))
      || byName(a, b));
  }
}

// Load any file sizes missing for a "Largest first" sort: pool items cache theirs in
// config (library-ensure-sizes), ephemeral folder files are statted on demand by main
// and cached in LIB.sizeCache so re-renders don't re-stat. Returns true if it actually
// loaded anything new (so the caller can re-render once). No-op for any other sort.
// `entries` are { path, item } records (item === null = ephemeral).
async function ensureSizesFor(entries) {
  if (LIB.sort !== 'size') return false;
  let loaded = false;
  const needPool = Object.values(config.library || {})
    .some((it) => it && it.type === 'image' && it.path && typeof it.size !== 'number');
  if (needPool) { try { config = await window.api.libraryEnsureSizes(); loaded = true; } catch {} }
  const missing = [];
  const seen = new Set();
  for (const en of entries) {
    if (!en || en.item) continue; // pool items already carry .size
    const key = normPathKey(en.path);
    if (!key || LIB.sizeCache.has(key) || seen.has(key)) continue;
    seen.add(key);
    missing.push(en.path);
  }
  if (missing.length) {
    try {
      const rows = await window.api.libraryPathSizes(missing);
      for (const row of (rows || [])) {
        if (row && row.path) LIB.sizeCache.set(normPathKey(row.path), Number(row.size) || 0);
      }
      loaded = true;
    } catch {}
  }
  return loaded;
}

// Size sort needs file sizes that may not be cached yet. Statting them up front froze
// the app on the first click (sync stat on main + the render awaiting thousands of
// stats). Instead the views render IMMEDIATELY with whatever sizes are cached, then
// this loads the missing ones in the background and re-renders ONCE so the order
// settles. The cache makes the follow-up render's ensureSizesFor a no-op, so it can't
// loop; the token guard drops the re-render if the user navigated away meanwhile.
function scheduleSizeReorder(entries, tok) {
  if (LIB.sort !== 'size') return;
  ensureSizesFor(entries).then((loaded) => {
    if (loaded && tok === allViewToken) renderLibrary();
  }).catch(() => {});
}

// Size accessor shared by folder/All views: pool item → its size, ephemeral → LIB.sizeCache.
// Pool size is re-read from the current config by id, because ensureSizesFor() may have
// refreshed config AFTER the entry captured its (now stale, size-less) item reference.
function entrySize(x) {
  if (!x) return 0;
  if (x.item) {
    const cur = config.library && config.library[x.item.id];
    return (cur && cur.size) || x.item.size || 0;
  }
  return LIB.sizeCache.get(normPathKey(x.path)) || 0;
}

function libMatchesTag(item) {
  return LibrarySearch.matchesTags(LIB.tags, item && item.tags);
}

// LIB-014 stage 1. Every Library view narrows its list HERE and nowhere else: by the words in
// the search box (each must be found in the file name or in a tag — src/library-search.js)
// and by the tag chosen in the side panel. The views used to carry their own copies of both
// checks, four of the one and three of the other.
//
// `itemOf` hands back an entry's pool record, or null for a photo from a watched folder that
// has none yet: it has no tags, so only its name can match. The trash passes `withTag: false`
// — it has no tag panel, so a tag chosen elsewhere must not empty it.
function libNarrow(list, itemOf, options) {
  // MEDIA-004. The kind of file first, so tag suggestions count only what can show.
  if (!(options && options.withTag === false) && kindFilterActive()) {
    scheduleKindCheck(list, itemOf);
    const matches = options?.kindMatches || ((entry, readItem) => window.LibraryKind.matches(KIND.on, entryKind(entry, readItem)));
    list = list.filter((entry) => matches(entry, itemOf));
  }
  if (!(options && options.withTag === false)) {
    // Keep the actual section before narrowing, including photos expanded from folders.
    // Candidate counts must describe adding a tag to this result, not the global pool.
    LIB.queryScope = JSON.stringify([LIB.filter, LIB.folderPath || '']);
    LIB.queryItems = list.map((entry) => ({ name: baseName(entry.path), tags: itemOf(entry)?.tags || [] }));
  }
  const words = LibrarySearch.parse(LIB.q);
  const byTag = !(options && options.withTag === false) && LIB.tags.length > 0;
  if (!words.length && !byTag) return list;
  return list.filter((entry) => {
    const item = itemOf(entry);
    if (byTag && !libMatchesTag(item)) return false;
    return LibrarySearch.matches(words, baseName(entry.path), item && item.tags);
  });
}

function setLibraryTag(tag, action = 'single') {
  if (LIB.filter === 'online' || inRemovedView()) return;
  const next = LibrarySearch.changeTags(LIB.tags, tag, action);
  if (LibrarySearch.tagKey(next) === LibrarySearch.tagKey(LIB.tags)) return;
  LIB.tags = next;
  closeLibPopup();
  clearSelection();
  syncSelectionUI();
  // A filter never exits a folder or changes the selected section.
  renderLibrary();
}

// Why an empty section is empty, when the reason is the section itself.
const LIB_SECTION_EMPTY = { favorite: 'library.emptyFavorites', folder: 'library.emptyFolders' };

// BUG-049. An empty result is not an empty library. When a search or a tag narrowed a
// view that had something in it, say nothing matched; "your library is empty — drop
// images here" over thousands of photos reads like they are gone. `unfiltered` is the
// view's count before the search and the tag, and only views that apply them pass it.
function libEmptyKey(emptyKey, unfiltered) {
  const narrowed = LibrarySearch.parse(LIB.q).length > 0 || LIB.tags.length > 0 || kindFilterActive();
  return narrowed && unfiltered > 0 ? 'library.noMatches' : emptyKey;
}

// The current section before a tag or a search narrows it.
function libSectionItems() {
  const items = Object.values(config.library || {});
  if (LIB.filter === 'favorite') return FAVORITES.entries.map((entry) => entry.item);
  if (LIB.filter === 'folder') return items.filter((it) => it.type === 'folder');
  return items;
}

function libList() {
  const items = libNarrow(libSectionItems(), (it) => it);
  sortItems(items);
  return items;
}

// The section the rail lights as open. Cloud favourites are the Online feed underneath
// but sit behind the Favorites button, so that is the one lit — and the one whose second
// press means "top" rather than "switch to the local favourites".
function libOpenSection() {
  return LIB.filter === 'online' && ONLINE.view === 'favorites' ? 'favorite' : LIB.filter;
}

// A press on a rail section: another section opens as before; the open one — even with a
// folder, search or tag inside it — goes to the top and keeps all of that (DESIGN-007).
function openLibrarySectionOrTop(filter) {
  if (filter === libOpenSection()) { scrollOpenViewToTop(); return; }
  selectLibrarySection(filter);
}

// The same for a tag row: the lit tag pressed again goes to the top (it used to do nothing).
function openLibraryTagOrTop(tag, event) {
  event = event || {};
  const toggle = event.ctrlKey || event.metaKey || event.shiftKey;
  if (!toggle && LIB.tags.length === 1 && LIB.tags[0] === tag) { scrollOpenViewToTop(); return; }
  setLibraryTag(tag, toggle ? 'toggle' : 'single');
}

function updateLibAvailableTags(entries, itemOf) {
  LIB.availableTags = LibrarySearch.availableTags(entries.map(itemOf));
  renderLibRailTags();
}

function libQueryItems() {
  const scope = JSON.stringify([LIB.filter, LIB.folderPath || '']);
  if (LIB.queryScope === scope) return LIB.queryItems;
  // folderEntries() is asynchronous. Until libNarrow() supplies this folder's photos,
  // expose no candidates rather than tags from the previous scope. Setting queryScope
  // earlier would mark stale queryItems as current; navigation must not do that.
  if (LIB.folderPath) return [];
  return libSectionItems().map((item) => ({ name: baseName(item.path), tags: item.tags || [] }));
}

function renderLibQueryChips() {
  const group = $('#libActiveTags');
  if (!group) return;
  const old = new Map(Array.from(group.children, (button) => [button.dataset.tag, button]));
  LIB.tags.forEach((tag) => {
    let button = old.get(tag);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'pill lib-filter-btn done lib-active-tag';
      button.dataset.tag = tag;
      const label = document.createElement('span');
      label.className = 'lib-chip-label';
      label.textContent = tag;
      const close = document.createElement('span');
      close.className = 'lib-chip-close';
      close.textContent = '×';
      close.setAttribute('aria-hidden', 'true');
      button.append(label, close);
      group.appendChild(button);
    }
    button.setAttribute('aria-label', t('library.clearTagFilter') + ': ' + tag);
    button.title = t('library.clearTagFilter');
    old.delete(tag);
  });
  old.forEach((button) => button.remove());
  group.hidden = !LIB.tags.length || inRemovedView();
  group.setAttribute('aria-label', t('library.tags'));
  const clear = $('#libQueryClear');
  if (clear) clear.hidden = !LIB.q && (!LIB.tags.length || inRemovedView());
  const search = $('#libSearch');
  if (search && search.value !== LIB.q) search.value = LIB.q;
}

function positionLibTagPicker() {
  const panel = $('#libTagsPanel');
  if (panel) panel.style.top = 'calc(100% + 6px)';
}

function renderLibRailTags() {
  const box = $('#libTags');
  const section = $('#libTagSection');
  const empty = $('#libTagEmpty');
  const panel = $('#libTagsPanel');
  if (!box || !section || !empty || !panel) return;
  renderLibQueryChips();
  const unsupported = LIB.filter === 'online' || inRemovedView();
  const search = $('#libSearch');
  const candidates = unsupported ? [] : LibrarySearch.tagCandidates(libQueryItems(), LIB.tags, LIB.q, search?.selectionStart);
  const counts = new Map(candidates.map(({ tag, count }) => [tag, count]));
  const matches = candidates.map(({ tag }) => tag);
  section.hidden = unsupported || (!matches.length && !LIB.tags.length);
  if (unsupported) LIB.tagMenu = '';
  panel.hidden = !LIB.tagMenu || section.hidden || !matches.length;
  search?.setAttribute('aria-expanded', String(!panel.hidden));
  const heading = $('#libTagHeading');
  if (heading) heading.textContent = t('library.tagSuggestions');
  // Reuse the actual buttons. Rebuilding them after every selection loses keyboard focus
  // and scroll, which makes choosing several of the owner's hundreds of tags impractical.
  const scroll = box.scrollTop;
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.tag : null;
  const old = new Map(Array.from(box.children, (button) => [button.dataset.tag, button]));
  matches.forEach((tag, index) => {
    let button = old.get(tag);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'lib-railbtn';
      button.dataset.tag = tag;
      const label = document.createElement('span');
      label.textContent = tag;
      button.appendChild(label);
      const count = document.createElement('span');
      count.className = 'lib-tag-count';
      button.appendChild(count);
    }
    button.classList.toggle('unavailable', counts.get(tag) === 0);
    button.title = tag;
    button.children[1].textContent = t('library.photosCount', { n: counts.get(tag) });
    button.setAttribute('aria-label', tag + ', ' + button.children[1].textContent);
    if (box.children[index] !== button) box.insertBefore(button, box.children[index] || null);
    old.delete(tag);
  });
  old.forEach((button) => button.remove());
  box.hidden = !matches.length;
  empty.hidden = !!matches.length;
  box.scrollTop = scroll;
  if (focused && focused !== document.activeElement?.dataset.tag) {
    Array.from(box.children).find((button) => button.dataset.tag === focused)?.focus({ preventScroll: true });
  }
  positionLibTagPicker();
  document.querySelectorAll('#viewLibrary .lib-navigation .lib-railbtn').forEach((button) => {
    button.classList.toggle('active', button.dataset.filter === libOpenSection());
  });
}

function chooseLibTagSuggestion(tag) {
  const search = $('#libSearch');
  const consumed = LibrarySearch.consumeToken(LIB.q, search && search.selectionStart);
  LIB.q = consumed.value;
  LIB.tagMenu = '';
  setLibraryTag(tag, 'add');
  // Selecting an already chosen tag still consumes its token and refreshes the text filter.
  if (search && search.value !== LIB.q) renderLibrary();
  focusLibQuery();
  search?.setSelectionRange(consumed.caret, consumed.caret);
}

function closeLibTagPicker(restoreFocus = false) {
  const source = LIB.tagMenu;
  if (!source) return;
  LIB.tagMenu = '';
  renderLibRailTags();
  if (restoreFocus) focusLibQuery();
}

function focusLibQuery() {
  // Restoring focus after a choice/Escape must not reopen the suggestions immediately.
  LIB.skipQueryFocus = true;
  $('#libSearch')?.focus();
  LIB.skipQueryFocus = false;
}


// The duplicate title/count head above the grid was removed (the rail already names the
// section and the head ate vertical space). The item count now lives in the status bar as
// its idle text — shown whenever the pointer isn't hovering a card.
function setLibViewHeader(count = null) {
  libIdleStatus = (Number.isFinite(count) && count >= 0) ? t('library.itemsCount', { n: count }) : '';
  setLibStatus(''); // refresh the status bar back to the idle text
}

function renderLibrary() {
  setLibrarySidebarCollapsed(!!config?.librarySidebarCollapsed);
  applyFavToggleUI();
  // Budget span #8 (Library full render): thin wrapper measures the synchronous render
  // cost across every branch; lazy branches also emit per-chunk spans (#9).
  const end = diagSpan('renderer', 'library-render');
  try { return renderLibraryCore(); } finally { end({ label: LIB.filter || 'all' }); }
}

function renderLibraryCore() {
  // Record what we're about to render so a later tab switch can detect "nothing
  // changed" and skip a needless rebuild. Online does not consume a pending
  // local-folder refresh because the local grid has not been updated yet.
  if (LIB.filter !== 'online') deferredLiveRefresh.consume('library');
  lastLibRenderKey = libRenderKey();
  // Scroll back to the top ONLY when the view IDENTITY changes (new filter/folder/search/
  // sort) — NOT when content/assignment changes within the same view. Otherwise assigning
  // or favoriting an item in place would yank the window to the top (it changes the
  // signature inside libRenderKey, which is why we key the scroll on view identity only).
  const viewKey = libViewKey();
  const viewChanged = viewKey !== lastLibViewKey;
  const leavingKey = lastLibViewKey;
  lastLibViewKey = viewKey;
  if (viewChanged && activePage === 'library') {
    // BUG-040. The position belongs to the LIST, not to the tab. Put the outgoing list's
    // position away and take out the incoming one's; a list nobody has scrolled yet
    // still opens at the top, exactly as every list did before.
    libViewScroll.remember(leavingKey, currentLibraryScrollTop());
    const resumeAt = libViewScroll.recall(viewKey);
    const page = document.querySelector('.page');
    // Still zero for the moment: the new grid has not been built, so its height is the
    // old one's and any larger number would be clamped away.
    if (page) page.scrollTop = 0;
    pageScroll.library = resumeAt;
    pendingLibraryScroll = resumeAt > 0 ? { top: resumeAt, until: Date.now() + 4000 } : null;
    libraryViewAnchor = null;
    libraryResizeSession.cancel();
    libraryResizeActive = false;
  }
  renderLibRailTags();
  setLibViewHeader();
  const local = $('#libLocal');
  const online = $('#libOnline');
  const canAddLocalSources = !LIB.folderPath;
  const showAddPhotos = canAddLocalSources && LIB.filter === 'all';
  const showAddFolder = canAddLocalSources && (LIB.filter === 'all' || LIB.filter === 'folder');
  const addPhotos = $('#libAddPhotos');
  const addFolder = $('#libAddFolder');
  const recoverCopies = $('#libRecoverCopies');
  if (recoverCopies) recoverCopies.hidden = LIB.filter !== 'removed';
  if (addPhotos) {
    addPhotos.hidden = !showAddPhotos;
  }
  if (addFolder) {
    addFolder.hidden = !showAddFolder;
  }
  renderLibFilterButton();
  if (LIB.filter === 'online') {
    allViewToken += 1; // invalidate any pending local folder/All response
    resetLibObservers($('#libGrid'));
    if (local) local.hidden = true;
    if (online) online.hidden = false;
    exitFolderState(); // leaving the local view drops any folder navigation
    renderBreadcrumbs();
    renderOnline();
    return;
  }
  if (online) online.hidden = true;
  if (local) local.hidden = false;
  destroyUnifiedGrid($('#whGrid'));
  setGridGallerySource($('#whGrid'), []);
  ONLINE.generation += 1;
  ONLINE.renderEpoch += 1;
  ONLINE.loading = false;
  // BUG-040. Leaving the Online rail used to THROW THE FEED AWAY, not merely forget where
  // the user was — so coming back re-fetched page one and there was nothing to return to.
  // The cards themselves are worth keeping: a Wallhaven or booru card carries a permanent
  // address. A card from our own catalogue does not — its preview is a signed link that
  // expires, and this window does not know when — so THOSE cards leave and the rest stay.
  //
  // Dropping the whole feed whenever one was present was the first attempt, and on the
  // owner's own bench it meant "always": the staging catalogue puts two cards in every
  // feed. Measured, not assumed.
  const keepable = ONLINE.entries.filter((entry) => entry && entry.kind !== 'cloud');
  if (keepable.length !== ONLINE.entries.length) ONLINE.entries = keepable;
  // Nothing left worth coming back to — a feed made only of catalogue cards has to be
  // asked for again, and its old position points at results that will not return.
  // `leavingKey` is the feed's own key, captured before the switch; one computed here
  // would be built from the list we have just arrived at.
  if (!ONLINE.entries.length) {
    ONLINE.loaded = false;
    libViewScroll.forget(leavingKey);
  }
  renderBreadcrumbs();
  const tok = ++allViewToken; // invalidate any in-flight async render

  // Mark the grid itself, so the trash's rules hold for cards the virtual grid RECYCLES
  // from another view as well. Deciding at build time is not enough on its own: a card
  // built in "All" and reused here arrived with its star already attached.
  const gridEl = $('#libGrid');
  if (gridEl) gridEl.classList.toggle('removed-view', inRemovedView());

  if (LIB.folderPath) { renderFolderView(tok); return; }
  if (LIB.filter === 'all') { renderAllView(tok); return; }
  if (inRemovedView()) { renderRemovedView(tok); return; }
  if (LIB.filter === 'favorite') { renderUnifiedFavorites(tok); return; }

  // "Папки" / favorite → plain pool-items grid (folders are entities here)
  const sentinel = $('#libSentinel'); if (sentinel) sentinel.hidden = true;
  const grid = $('#libGrid');
  if (!grid) return;
  const items = libList();
  const assigned = assignedIds();
  const empty = $('#libEmpty');
  if (empty) {
    empty.hidden = items.length > 0;
    if (!items.length) setLibEmptyText(libEmptyKey(LIB_SECTION_EMPTY[LIB.filter] || 'library.empty', libSectionItems().length));
  }
  setLibViewHeader(items.length);
  renderEntriesLazily(grid, items, assigned, tok);
  // Favorites/Tags also sort by size: load pool sizes in the background and re-render
  // once (so a cold start with size sort, or any first size sort, isn't blocked).
  scheduleSizeReorder(items.map((it) => ({ item: it, path: it.path, id: it.id })), tok);
}

function buildLibCard(it, isAssigned) {
  const card = document.createElement('div');
  card.className = 'lib-card' + (it.type === 'folder' ? ' folder' : '') + (isAssigned ? ' assigned' : '');
  card.dataset.id = it.id;
  const selectionRecord = localSelectionRecord(it.path, it.type, it.id);
  makeLibCardFocusable(card);
  primeLibCardAspect(card, it, it.path);

  if (it.type === 'folder') {
    fillFolderCollage(card, it.path);
  } else {
    lazyThumb(card, it.path, 320, 200);
    card.__galleryItem = galleryItemFromLibrary(it);
    contentBlur.bind(card, { path: it.path });
  }

  // The star is always BUILT and hidden by CSS in the trash, never omitted. Omitting
  // it looked tidier but broke the other direction: the grid reuses cards between views,
  // so a card first built in the trash was reused in "All" with no star at all and no
  // code path that would add one back.
  const fav = document.createElement('button');
  fav.className = 'lib-fav' + (it.favorite ? ' on' : '');
  fav.textContent = it.favorite ? '★' : '☆';
  fav.title = t('library.favorite');
  fav.addEventListener('click', async (e) => {
    e.stopPropagation();
    await toggleFavoriteForRecord(selectionRecord, card);
  });
  card.appendChild(fav);
  setCardFavorite(card, !!it.favorite);
  syncBookmarkStar(card, { kind: 'local', id: it.id });

  if (isAssigned) {
    const mark = document.createElement('span');
    mark.className = 'lib-assigned';
    mark.title = t('library.assigned');
    card.appendChild(mark);
  }

  appendSelectionToggle(card, selectionRecord);
  bindLocalCardContextMenu(card, selectionRecord);

  card.addEventListener('mouseenter', () => setLibStatus(it.type === 'folder' ? it.path
    : ((window.CardCaption && window.CardCaption.text(it)) || baseName(it.path))));
  card.addEventListener('mouseleave', () => setLibStatus(''));
  card.addEventListener('click', (e) => {
    if (handleSelectionModifierClick(e, selectionRecord)) return;
    if (it.type === 'folder') enterFolder(it.path, baseName(it.path));
    else if (card.__galleryItem) openGalleryFromCard(card, card.__galleryItem);
  });
  return card;
}

// Fill a .lib-card.folder with the 2×2 preview collage + name + count (count shows
// "N · ▸M" when the folder has M subfolders). Shared by pool folders and subfolders.
function fillFolderCollage(card, dirPath) {
  const collage = document.createElement('div');
  collage.className = 'lib-folder-collage';
  collage.innerHTML = '<svg class="lib-ic" viewBox="0 0 64 64" aria-hidden="true"><path class="lib-folder-back" d="M6 18c0-3 2.4-5.5 5.5-5.5h15l6 7H53c3 0 5.5 2.5 5.5 5.5v24c0 3-2.5 5.5-5.5 5.5H11.5C8.4 54.5 6 52 6 49z"/><path class="lib-folder-front" d="M6 25h52.5v24c0 3-2.5 5.5-5.5 5.5H11.5C8.4 54.5 6 52 6 49z"/></svg>';
  card.appendChild(collage);
  const cap = document.createElement('span');
  cap.className = 'lib-card-name';
  cap.textContent = baseName(dirPath);
  card.appendChild(cap);
  const cnt = document.createElement('span');
  cnt.className = 'lib-count';
  cnt.textContent = '0';
  card.appendChild(cnt);
  const infoKey = normPathKey(dirPath);
  let infoPromise = folderInfoCache.get(infoKey);
  if (!infoPromise) {
    infoPromise = window.api.folderInfo(dirPath).catch(() => ({ count: 0, subfolders: 0, previews: [] }));
    folderInfoCache.set(infoKey, infoPromise);
  }
  infoPromise.then((info) => {
    const previews = (info && info.previews) || [];
    const sub = (info && info.subfolders) || 0;
    const n = (info && info.count) || 0;
    cnt.textContent = sub > 0 ? `${n} · +${sub}` : String(n);
    if (!previews.length) return;
    collage.innerHTML = '';
    previews.slice(0, 4).forEach((p) => {
      const tile = document.createElement('div');
      tile.className = 'ff';
      contentBlur.bind(tile, { path: p }, tile, true);
      collage.appendChild(tile);
      window.api.thumb(p, 160, 160).then((u) => { if (u) tile.style.backgroundImage = `url("${u}")`; });
    });
  });
}

function invalidateFolderCards() {
  folderInfoCache.clear();
  folderCardEpoch += 1;
}

// ---------------------------------------------------------------------------
// Folder navigation (open a folder in place, drill into subfolders, breadcrumbs)
// ---------------------------------------------------------------------------
function exitFolderState() { LIB.folderPath = null; LIB.crumbs = []; }

function enterFolder(p, name) {
  clearSelection();
  syncSelectionUI();
  LIB.folderPath = p;
  LIB.crumbs.push({ path: p, name: name || baseName(p) });
  if (LIB.q) { LIB.q = ''; const s = $('#libSearch'); if (s) s.value = ''; }
  renderLibrary();
}
function crumbTo(i) {
  clearSelection();
  syncSelectionUI();
  LIB.crumbs = LIB.crumbs.slice(0, i + 1);
  LIB.folderPath = LIB.crumbs.length ? LIB.crumbs[LIB.crumbs.length - 1].path : null;
  renderLibrary();
}
function exitToFolders() {
  clearSelection();
  syncSelectionUI();
  exitFolderState();
  renderLibrary();
}

function navigateFolderBack() {
  if (!LIB.folderPath) return false;
  if (LIB.crumbs.length > 1) {
    LIB.crumbs = LIB.crumbs.slice(0, -1);
    LIB.folderPath = LIB.crumbs[LIB.crumbs.length - 1].path;
    renderLibrary();
  } else {
    exitToFolders();
  }
  return true;
}

// Render the breadcrumb bar (hidden unless inside a folder). Includes a "‹ all folders"
// back link and an "Assign this folder" action that materializes the current dir + assigns.
function renderBreadcrumbs() {
  const bar = $('#libCrumbs');
  if (!bar) return;
  // The trash is reached from the settings, not from the rail, so nothing in the rail
  // is highlighted while you are in it. Say where you are and offer the way out.
  if (inRemovedView()) {
    bar.hidden = false;
    bar.innerHTML = '';
    const back = document.createElement('button');
    back.className = 'lib-crumb lib-crumb-back';
    // Not library.back — that one says "All folders", which is where folder
    // navigation returns to. Leaving the trash returns to the library itself.
    back.textContent = t('library.all');
    back.addEventListener('click', () => { LIB.filter = 'all'; renderLibrary(); });
    bar.appendChild(back);
    const sep = document.createElement('span');
    sep.className = 'lib-crumb-sep';
    sep.textContent = '›';
    bar.appendChild(sep);
    const here = document.createElement('button');
    here.className = 'lib-crumb current';
    here.textContent = t('library.removedTitle');
    bar.appendChild(here);
    return;
  }
  if (!LIB.folderPath || !LIB.crumbs.length) { bar.hidden = true; bar.innerHTML = ''; return; }
  bar.hidden = false;
  bar.innerHTML = '';
  const back = document.createElement('button');
  back.className = 'lib-crumb lib-crumb-back';
  back.textContent = t('library.back');
  back.addEventListener('click', exitToFolders);
  bar.appendChild(back);
  LIB.crumbs.forEach((c, i) => {
    const sep = document.createElement('span');
    sep.className = 'lib-crumb-sep';
    sep.textContent = '›';
    bar.appendChild(sep);
    const b = document.createElement('button');
    b.className = 'lib-crumb' + (i === LIB.crumbs.length - 1 ? ' current' : '');
    b.textContent = c.name;
    b.addEventListener('click', () => crumbTo(i));
    bar.appendChild(b);
  });
  const assignBtn = document.createElement('button');
  assignBtn.className = 'pill lib-assign-folder';
  assignBtn.textContent = t('library.assignThisFolder');
  assignBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    // Materialize the folder into the pool only once the user picks a slot in the menu.
    const record = localSelectionRecord(LIB.folderPath, 'folder');
    const current = poolItemForRecord(record);
    openAssignMenu(current, assignBtn, async () => {
      const res = await window.api.libraryMaterialize(record.path, 'folder');
      config = (res && res.config) || config;
      return res && res.id ? config.library[res.id] : null;
    }, { assignmentRecord: record, remove: !!current });
  });
  bar.appendChild(assignBtn);
}

// path → pool image item lookup (normalized like library.idFor, minus the hash), so a
// folder image that's already in the pool renders as the real card (favorite/assigned).
function normPathKey(p) {
  return window.ZnadaPathKey.pathKey(p);
}
function poolImageMap() {
  const map = new Map();
  for (const it of Object.values(config.library || {})) {
    if (it && it.type === 'image' && it.path) map.set(normPathKey(it.path), it);
  }
  return map;
}

// ---- lazy thumbnails: fetch a small preview only when the card scrolls into view ----
// Большие сетки «Все» иначе декодировали бы тысячи полноразмерных фото разом → зависания.
function libScrollRoot() {
  return document.querySelector('.page');
}
function activeLibraryGrid() {
  return LIB.filter === 'online' ? $('#whGrid') : $('#libGrid');
}
function libraryCardAnchorKey(card) {
  if (!card) return '';
  if (card.dataset.gridKey) return card.dataset.gridKey;
  if (card.__galleryItem && card.__galleryItem.key) return card.__galleryItem.key;
  if (card.dataset.id) return `id:${card.dataset.id}`;
  if (card.dataset.path) return `path:${normPathKey(card.dataset.path)}`;
  if (card.dataset.galleryIndex) return `index:${card.dataset.galleryIndex}`;
  return '';
}
function captureLibraryScrollAnchor(grid) {
  const root = libScrollRoot();
  if (!root || !grid || grid.offsetParent === null || root.scrollTop <= 0) return null;
  const rootRect = root.getBoundingClientRect();
  const cards = Array.from(grid.children).filter((card) => card.classList && card.classList.contains('lib-card'));
  if (!cards.length) return null;
  // Card tops are monotonic in DOM order. Find the first row intersecting the
  // viewport without forcing layout reads for every card in a large folder.
  let low = 0;
  let high = cards.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cards[middle].getBoundingClientRect().bottom <= rootRect.top) low = middle + 1;
    else high = middle;
  }
  const card = cards[low];
  if (!card) return null;
  const rect = card.getBoundingClientRect();
  if (rect.top >= rootRect.bottom) return null;
  return {
    root,
    card,
    key: libraryCardAnchorKey(card),
    top: rect.top - rootRect.top,
    combinedIndex: Number.isInteger(Number(card.dataset.virtualIndex))
      ? Number(card.dataset.virtualIndex)
      : null,
  };
}
function isMaterializedLibraryViewAnchor(anchor, grid) {
  if (!anchor || !anchor.root || !grid || anchor.root !== libScrollRoot()) return false;
  let card = anchor.card;
  const virtual = grid.__virtual;
  if (virtual && Number.isInteger(anchor.combinedIndex)) {
    card = virtual.cards.get(anchor.combinedIndex);
  }
  if (!card || !card.isConnected) return false;
  const rootRect = anchor.root.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  return cardRect.bottom > rootRect.top && cardRect.top < rootRect.bottom;
}
function restoreLibraryScrollAnchor(anchor, grid) {
  if (!anchor || !anchor.root || !grid || !grid.isConnected) return;
  const virtual = grid.__virtual;
  if (virtual && Number.isInteger(anchor.combinedIndex)
    && window.VirtualWindow && typeof window.VirtualWindow.scrollTopForCardAnchor === 'function') {
    const rootRect = anchor.root.getBoundingClientRect();
    const gridTop = grid.getBoundingClientRect().top - rootRect.top + anchor.root.scrollTop;
    const target = window.VirtualWindow.scrollTopForCardAnchor(
      virtual.rows,
      anchor.combinedIndex,
      gridTop,
      anchor.top
    );
    if (Number.isFinite(target)) {
      anchor.root.scrollTop = target;
      pageScroll.library = anchor.root.scrollTop;
      // relayout initially materializes around the old scroll position. Refresh once
      // more around the restored logical anchor so a resize cannot leave a blank grid.
      if (typeof virtual.updateWindow === 'function') virtual.updateWindow(true);
      return;
    }
  }
  let card = anchor.card;
  if (!card || !card.isConnected) {
    card = Array.from(grid.children).find((candidate) => libraryCardAnchorKey(candidate) === anchor.key);
  }
  if (!card) return;
  const rootRect = anchor.root.getBoundingClientRect();
  const nextTop = card.getBoundingClientRect().top - rootRect.top;
  const delta = nextTop - anchor.top;
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.5) return;
  anchor.root.scrollTop += delta;
  pageScroll.library = anchor.root.scrollTop;
}
function currentLibraryResizeAnchor() {
  return libraryResizeSession.current();
}
function beginLibraryResizeAnchor(grid) {
  if (!grid || !grid.isConnected || grid.offsetParent === null) {
    libraryResizeSession.cancel();
    libraryResizeActive = false;
    return null;
  }
  libraryResizeActive = true;
  libraryResizeLastChangeAt = Date.now();
  // A fast scroll can move the virtual window before the deferred remembered
  // anchor refresh runs. Never turn that stale, off-screen index into a resize
  // session: joining it to the current cards would recreate a huge DOM bridge.
  const activeAnchor = currentLibraryResizeAnchor();
  const candidate = activeAnchor || (isMaterializedLibraryViewAnchor(libraryViewAnchor, grid)
    ? libraryViewAnchor
    : captureLibraryScrollAnchor(grid));
  const snapshot = libraryResizeSession.begin(candidate);
  return snapshot.anchor;
}
function touchLibraryResizeAnchor() {
  if (libraryResizeActive) libraryResizeLastChangeAt = Date.now();
  const snapshot = libraryResizeSession.touch();
  return snapshot.anchor;
}
function scheduleLibraryResizeFinish(grid) {
  if (libraryResizeFinishTimer) clearTimeout(libraryResizeFinishTimer);
  if (!libraryResizeActive && !currentLibraryResizeAnchor()) return;
  const quietFor = Date.now() - libraryResizeLastChangeAt;
  const wait = Math.max(0, LIB_RESIZE_SETTLE_MS - quietFor);
  libraryResizeFinishTimer = setTimeout(() => {
    libraryResizeFinishTimer = 0;
    const pending = libraryResizeSession.snapshot();
    const pendingChangeAt = libraryResizeLastChangeAt;
    requestAnimationFrame(() => {
      const latest = libraryResizeSession.snapshot();
      if (libraryResizeLastChangeAt !== pendingChangeAt
        || latest.anchor !== pending.anchor || latest.revision !== pending.revision) {
        scheduleLibraryResizeFinish(grid);
        return;
      }
      if (!grid || !grid.isConnected || grid.offsetParent === null) {
        libraryResizeSession.cancel();
        libraryResizeActive = false;
        return;
      }
      const virtual = grid.__virtual;
      if (virtual && Math.abs(window.UnifiedGrid.measureWidth(grid) - virtual.layoutWidth) >= window.UnifiedGrid.WIDTH_EPSILON) {
        touchLibraryResizeAnchor();
        layoutLibGrid(grid, pending.anchor);
        scheduleLibraryResizeFinish(grid);
        return;
      }
      // One final correction after the actual grid width (including scrollbar
      // changes) is stable. Keep the ORIGINAL logical card authoritative: a wider
      // row may prepend neighbours, and recapturing its first card here would make
      // the original anchor drop by one row on the next restore/maximize burst.
      if (pending.anchor) restoreLibraryScrollAnchor(pending.anchor, grid);
      if (pending.anchor && libraryResizeSession.finish(pending.revision)) {
        libraryViewAnchor = pending.anchor;
      }
      libraryResizeActive = false;
      // The live resize window is an expanding union so no loaded card blinks.
      // Once geometry is stable, prune only the off-screen overscan boundary.
      if (virtual && typeof virtual.updateWindow === 'function') virtual.updateWindow(true);
    });
  }, wait);
}
function cancelLibraryResizeAnchorForUserInput() {
  // BUG-040. The user has taken hold of the list, so a position we were still trying to
  // restore is no longer wanted — pulling the view out from under a wheel or a keypress
  // would be worse than opening at the top.
  cancelPendingLibraryScroll();
  if (!libraryResizeActive && !currentLibraryResizeAnchor()) return;
  libraryResizeSession.cancel();
  libraryResizeActive = false;
  if (libraryResizeFinishTimer) {
    clearTimeout(libraryResizeFinishTimer);
    libraryResizeFinishTimer = 0;
  }
  const grid = activeLibraryGrid();
  libraryViewAnchor = captureLibraryScrollAnchor(grid);
  const virtual = grid && grid.__virtual;
  if (virtual && typeof virtual.updateWindow === 'function') virtual.updateWindow(true);
}
function rememberLibraryScrollAnchor(grid) {
  if (libraryAnchorFrame || libraryResizeActive || currentLibraryResizeAnchor()) return;
  libraryAnchorFrame = requestAnimationFrame(() => {
    libraryAnchorFrame = 0;
    if (!libraryResizeActive && !currentLibraryResizeAnchor()) libraryViewAnchor = captureLibraryScrollAnchor(grid);
  });
}
function destroyUnifiedGrid(grid) {
  if (!grid) return;
  const virtual = grid.__virtual;
  if (virtual && typeof virtual.destroy === 'function') virtual.destroy();
  else {
    grid.__virtual = null;
    grid.classList.remove('is-virtualized');
    grid.innerHTML = '';
  }
  delete grid.__gridContext;
}
function resetLibObservers(grid = $('#libGrid')) {
  if (thumbIO) { thumbIO.disconnect(); thumbIO = null; }
  if (libraryAnchorFrame) { cancelAnimationFrame(libraryAnchorFrame); libraryAnchorFrame = 0; }
  destroyUnifiedGrid(grid);
  libraryViewAnchor = null;
  libraryResizeSession.cancel();
  libraryResizeActive = false;
  if (libraryResizeFinishTimer) { clearTimeout(libraryResizeFinishTimer); libraryResizeFinishTimer = 0; }
  libLazyKick = null;
}
// Small renderer-side LRU of thumbnail data-URLs. The virtualized grid DESTROYS cards
// that scroll far away; when the user scrolls back, the rebuilt card takes its
// background from here synchronously instead of flashing empty for an IPC round-trip.
// ~300 entries × ~30KB ≈ 10MB — bounded, unlike the unbounded DOM it replaces.
const LIB_THUMB_URL_CACHE_MAX = 320;
const thumbUrlCache = new Map(); // pathKey → { url, width, height }
function cachedThumbUrl(key) {
  const hit = thumbUrlCache.get(key);
  if (hit) { thumbUrlCache.delete(key); thumbUrlCache.set(key, hit); } // LRU bump
  return hit;
}
function rememberThumbUrl(key, info) {
  thumbUrlCache.set(key, info);
  if (thumbUrlCache.size > LIB_THUMB_URL_CACHE_MAX) {
    thumbUrlCache.delete(thumbUrlCache.keys().next().value);
  }
}
function applyThumbInfo(card, p, info) {
  card.dataset.thumbLoaded = 'true';
  card.classList.remove('missing');
  // MEDIA-002: a video Windows has no codec for has no frame; the card stays plain, with ▶.
  card.style.backgroundImage = info.url ? `url("${info.url}")` : '';
  // BUG-035. The thumbnail is a still frame; the chip says the picture itself moves.
  const media = localCardMedia(info);
  window.MotionBadge.sync(card, media.chip, t);
  // LIB-017. ...and it plays while the pointer rests on the card.
  window.MotionHover.mark(card, p, !!media.moving);
  if (info.width > 0 && info.height > 0) {
    const aspect = info.width / info.height;
    LIB.aspectCache.set(normPathKey(p), aspect);
    // A file can be replaced in-place after its aspect was persisted. Matching
    // metadata is a no-op; genuinely changed geometry is corrected once and then
    // main's thumbnail backfill persists the new value for subsequent renders.
    const current = Number(card.dataset.aspect);
    if (card.dataset.aspectKnown !== 'true' || !Number.isFinite(current)
      || Math.abs(current - window.JustifiedLayout.normalizeAspect(aspect, 0.65, 3)) >= 0.005) {
      setLibCardAspect(card, aspect, { deferred: true });
    }
    card.dataset.aspectKnown = 'true';
  }
}
function loadThumbInto(card) {
  if (!card || card.dataset.thumbLoading === 'true' || card.dataset.thumbLoaded === 'true') return;
  const p = card.dataset.thumbPath;
  if (!p) return;
  const cached = cachedThumbUrl(normPathKey(p));
  if (cached && (cached.url || cached.video)) { applyThumbInfo(card, p, cached); return; }
  card.dataset.thumbLoading = 'true';
  const w = +card.dataset.thumbW || 320;
  const h = +card.dataset.thumbH || 200;
  const request = window.api.thumbInfo
    ? window.api.thumbInfo(p, w, h, Number(card.dataset.thumbPriority) || 0)
    : window.api.thumb(p, w, h).then((url) => ({ url, width: 0, height: 0 }));
  request.then((info) => {
    const u = info && info.url;
    const video = (info && info.video) || null;
    if (!u && !video) { card.classList.add('missing'); return; }
    rememberThumbUrl(normPathKey(p), {
      url: u || '', width: info.width || 0, height: info.height || 0, motion: info.motion || null, video,
    });
    applyThumbInfo(card, p, info);
  }).finally(() => { delete card.dataset.thumbLoading; });
}
function lazyThumb(card, p, w, h) {
  card.dataset.thumbPath = p;
  if (w) card.dataset.thumbW = w;
  if (h) card.dataset.thumbH = h;
  // Cache hit → paint synchronously (a rematerialized card must not blink).
  if (thumbUrlCache.has(normPathKey(p))) { loadThumbInto(card); return; }
  if ('IntersectionObserver' in window) {
    if (!thumbIO) {
      thumbIO = new IntersectionObserver((ents) => {
        for (const en of ents) {
          if (en.isIntersecting) { thumbIO.unobserve(en.target); loadThumbInto(en.target); }
        }
      }, { root: libScrollRoot(), rootMargin: LIB_THUMB_PRELOAD_MARGIN });
    }
    thumbIO.observe(card);
  } else {
    loadThumbInto(card); // no observer support → load immediately
  }
}

// Inside-a-folder view: subfolders first (drill in), then images (one level).
async function renderFolderView(tok) {
  const grid = $('#libGrid');
  const empty = $('#libEmpty');
  if (!grid) return;
  const dir = LIB.folderPath;
  let res;
  try { res = await window.api.folderEntries(dir); } catch { res = null; }
  if (tok !== allViewToken) return; // navigated away while awaiting
  const folders = (res && res.folders) || [];
  const images = (res && res.images) || []; // [{ path, addedAt, modifiedAt, aspect }]
  const unfiltered = folders.length + images.length;
  // Same entry shape, sorting and chunked rendering as "All": a folder image already
  // in the pool shows its real card, otherwise an ephemeral one. This applies the
  // chosen sort (newest first / name / size / shuffle) and renders big folders in
  // lazy chunks with batched aspect prefetch (the old code built every card at once).
  const pmap = poolImageMap();
  let entries = images.map((im) => {
    const item = pmap.get(normPathKey(im.path));
    return item
      ? { path: im.path, item, id: item.id, aspect: im.aspect }
      : {
        path: im.path,
        item: null,
        id: im.path,
        addedAt: im.addedAt,
        modifiedAt: im.modifiedAt,
        aspect: im.aspect,
      };
  });
  // Only the photos are narrowed: subfolders stay navigable, and a folder's tags are not
  // inherited by its images.
  entries = libNarrow(entries, (entry) => entry.item);
  updateLibAvailableTags(entries, (entry) => entry.item);
  sortItems(entries, {
    added: (x) => (x.item ? x.item.addedAt : x.addedAt),
    modified: (x) => (x.item ? x.item.modifiedAt : x.modifiedAt),
    size: entrySize,
  });
  const total = folders.length + entries.length;
  setLibViewHeader(total);
  if (empty) { empty.hidden = total > 0; if (!total) setLibEmptyText(libEmptyKey('library.emptyFolder', unfiltered)); }
  const folderEntries = folders.map((folder) => ({ kind: 'subfolder', folder, path: folder.path }));
  renderEntriesLazily(grid, folderEntries.concat(entries), assignedIds(), tok);
  scheduleSizeReorder(entries, tok); // size sort: load missing sizes in bg, re-render once
}

// A subfolder card (not a pool item): click drills in; actions materialize only on commit.
function buildSubfolderCard(f) {
  const card = document.createElement('div');
  card.className = 'lib-card folder';
  card.dataset.path = f.path;
  const selectionRecord = localSelectionRecord(f.path, 'folder');
  makeLibCardFocusable(card);
  setLibCardAspect(card, 1.6);
  fillFolderCollage(card, f.path);
  appendSelectionToggle(card, selectionRecord);
  bindLocalCardContextMenu(card, selectionRecord);
  card.addEventListener('mouseenter', () => setLibStatus(f.path));
  card.addEventListener('mouseleave', () => setLibStatus(''));
  card.addEventListener('click', (e) => {
    if (handleSelectionModifierClick(e, selectionRecord)) return;
    enterFolder(f.path, f.name);
  });
  return card;
}

// Image living inside a folder, not yet in the pool. Preview can open it directly;
// actions that mutate library state first materialize it by reference (no copy).
function buildEphemeralImageCard(p, aspect = 0) {
  const card = document.createElement('div');
  card.className = 'lib-card';
  card.dataset.path = p; // lets onConfig upgrade this exact card in place once it's materialized
  const selectionRecord = localSelectionRecord(p, 'image');
  makeLibCardFocusable(card);
  primeLibCardAspect(card, null, p, aspect);
  lazyThumb(card, p, 320, 200);
  card.__galleryItem = galleryItemFromPath(p);
  contentBlur.bind(card, { path: p });

  // Always built, hidden by CSS in the trash — see buildLibCard.
  const fav = document.createElement('button');
  fav.className = 'lib-fav';
  fav.textContent = '☆';
  fav.title = t('library.favorite');
  fav.addEventListener('click', async (e) => {
    e.stopPropagation();
    await toggleFavoriteForRecord(selectionRecord, card);
  });
  card.appendChild(fav);
  setCardFavorite(card, false);

  appendSelectionToggle(card, selectionRecord);
  bindLocalCardContextMenu(card, selectionRecord);

  card.addEventListener('mouseenter', () => setLibStatus(baseName(p)));
  card.addEventListener('mouseleave', () => setLibStatus(''));
  card.addEventListener('click', (e) => {
    if (handleSelectionModifierClick(e, selectionRecord)) return;
    openGalleryFromCard(card, card.__galleryItem);
  });
  return card;
}

// Flat "All" view: pool images + recursively-expanded folder images, deduped, lazily
// rendered in chunks (folders can hold thousands of files).
async function renderAllView(tok) {
  const grid = $('#libGrid');
  const empty = $('#libEmpty');
  if (!grid) return;
  const poolImgs = Object.values(config.library || {}).filter((it) => it.type === 'image' && it.path);
  let folderImgs = [];
  try { const res = await window.api.expandFolders(); folderImgs = (res && res.images) || []; }
  catch { folderImgs = []; }
  if (tok !== allViewToken || LIB.folderPath || LIB.filter !== 'all') return; // stale
  // entries: pool items (with metadata) + ephemeral folder images (no overlap — expand
  // excludes anything already in the pool by content id)
  let entries = poolImgs.map((it) => ({ path: it.path, item: it, id: it.id }))
    .concat(folderImgs.map((fi) => ({
      path: fi.path,
      item: null,
      id: fi.id,
      addedAt: fi.addedAt,
      modifiedAt: fi.modifiedAt,
      aspect: fi.aspect,
    })));
  const unfiltered = entries.length;
  entries = libNarrow(entries, (en) => en.item);
  updateLibAvailableTags(entries, (en) => en.item);
  sortItems(entries, {
    path: (x) => x.path,
    added: (x) => x.item ? x.item.addedAt : x.addedAt,
    modified: (x) => x.item ? x.item.modifiedAt : x.modifiedAt,
    size: entrySize,
    id: (x) => x.id,
  });
  if (empty) { empty.hidden = entries.length > 0; if (!entries.length) setLibEmptyText(libEmptyKey('library.empty', unfiltered)); }
  setLibViewHeader(entries.length);
  renderEntriesLazily(grid, entries, assignedIds(), tok);
  scheduleSizeReorder(entries, tok); // size sort: load missing sizes in bg, re-render once
}

// The "removed" view: everything the user took out of the library, whatever its origin.
// Being able to get it back is what makes removal safe to offer on every card.
//
// A photo still sitting in a watched folder costs nothing to restore. One whose only
// copy was Znada's own — imported, or downloaded from Online — is listed here too, and
// needs it the most: its record is kept whole, and that record is also what holds the
// wallpaper collector off the file.
async function renderRemovedView(tok) {
  const grid = $('#libGrid');
  const empty = $('#libEmpty');
  if (!grid) return;
  let images = [];
  try { const res = await window.api.libraryHiddenList(); images = (res && res.images) || []; }
  catch { images = []; }
  if (tok !== allViewToken || LIB.filter !== 'removed') return; // stale
  let entries = images.map((im) => ({
    path: im.path, item: null, id: im.path,
    addedAt: im.addedAt, modifiedAt: im.modifiedAt, aspect: im.aspect,
    // Carry the kind through: a removed FOLDER rendered as an image gave a broken
    // thumbnail and a "delete from disk" action that main correctly refused.
    kind: im.type === 'folder' ? 'subfolder' : undefined,
    folder: im.type === 'folder' ? { path: im.path, name: baseName(im.path) } : undefined,
  }));
  const unfiltered = entries.length;
  // The trash lists paths and dates, not records, so only the names can match here.
  entries = libNarrow(entries, () => null, { withTag: false });
  sortItems(entries, {
    path: (x) => x.path,
    added: (x) => x.addedAt,
    modified: (x) => x.modifiedAt,
    size: entrySize,
    id: (x) => x.id,
  });
  if (empty) { empty.hidden = entries.length > 0; if (!entries.length) setLibEmptyText(libEmptyKey('library.removedEmpty', unfiltered)); }
  setLibViewHeader(entries.length);
  renderEntriesLazily(grid, entries, assignedIds(), tok);
}

// LIB-030 / LIB-034. Identical files live in their own window over the app
// (renderer/duplicates-window.js), opened from Settings or from the notification. This is
// its host: main's groups dressed with what the pool knows about each copy, the app's one
// removal path with its Undo, and a refresh whenever the answer may have changed.
const DUPLICATES_PREFS = 'znada.duplicatesWindow';
let duplicatesWindow = null;
let duplicatesRefresh = null;

function duplicatesDate(value) {
  const date = new Date(Number(value));
  if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return '';
  try { return new Intl.DateTimeFormat(detailsLocale(), { dateStyle: 'medium' }).format(date); }
  catch { return ''; }
}

// Main lists paths; the window also needs what the user did with each copy, because
// "smart" keeps the copy on the desktop, with a star or with tags.
async function loadDuplicateGroups() {
  let groups = [];
  try { const res = await window.api.libraryDuplicates(); groups = (res && res.groups) || []; }
  catch { groups = []; }
  const pooled = config.library || {};
  const assigned = assignedIds();
  return groups.map((group) => ({
    size: Number(group.size) || 0,
    files: (group.files || []).map((f) => {
      const item = pooled[f.id] && pooled[f.id].type === 'image' ? pooled[f.id] : null;
      return {
        path: f.path,
        id: item ? item.id : '',
        addedAt: (item && item.addedAt) || f.addedAt || 0,
        modifiedAt: f.modifiedAt || 0,
        aspect: (item && item.aspect) || f.aspect || 0,
        assigned: !!(item && assigned.has(item.id)),
        favorite: !!(item && item.favorite),
        tags: item && Array.isArray(item.tags) ? item.tags.length : 0,
        own: f.own === true,
      };
    }),
  }));
}

// Extra copies leave through the same door as any removal: one batch, one Undo. Deleting
// from disk (offered only while the app's delete switch is on) is the same two steps a
// person takes by hand — out of the library, then from "Removed" into the Recycle Bin —
// so main's own confirmation and guards apply unchanged.
async function removeDuplicateCopies(files, mode) {
  const records = (files || []).map((f) => ({ path: f.path, id: f.id || '', type: 'image' }));
  if (!records.length) return;
  let res;
  try { res = await window.api.libraryRemoveMany(records, { confirm: false }); }
  catch { res = null; }
  if (res && res.cancelled) return;
  if (!res || res.error || !res.affected) { toast(t('library.massDeleteFailed')); return; }
  config = res.config || config;
  clearSelection();
  syncSelectionUI();
  renderLibrary();
  renderPreviews();
  renderHome();
  if (mode === 'disk' && FEATURES.physicalDelete) await deleteForever(records.map((r) => r.path));
  else toastRemoved(res.affected, res.undo && res.undo.token, res.evicted);
  await refreshDuplicatesWindow();
}

function duplicatesWindowApi() {
  if (duplicatesWindow) return duplicatesWindow;
  duplicatesWindow = window.DuplicatesWindow.create({
    document,
    plan: window.DuplicatesPlan,
    t,
    formatSize: formatFileSize,
    formatDate: duplicatesDate,
    thumb: (p, w, h) => window.api.thumb(p, w, h),
    layout: (aspects, width, options) => window.JustifiedLayout.layout(aspects, width, options),
    loadPrefs: () => JSON.parse(localStorage.getItem(DUPLICATES_PREFS) || 'null'),
    savePrefs: (prefs) => { try { localStorage.setItem(DUPLICATES_PREFS, JSON.stringify(prefs)); } catch { /* a convenience */ } },
    diskAvailable: () => FEATURES.physicalDelete,
    removeCopies: removeDuplicateCopies,
    onClose: () => { if (duplicatesRefresh) { clearTimeout(duplicatesRefresh); duplicatesRefresh = null; } },
  });
  return duplicatesWindow;
}

async function openDuplicatesView() {
  const groups = await loadDuplicateGroups();
  duplicatesWindowApi().open({ groups, checks: libraryChecksSummary });
}

async function refreshDuplicatesWindow() {
  if (!duplicatesWindow || !duplicatesWindow.isOpen()) return;
  const groups = await loadDuplicateGroups();
  if (duplicatesWindow.isOpen()) duplicatesWindow.update({ groups, checks: libraryChecksSummary });
}

// A burst of library changes (an Undo restores many records, a pass reports twice) asks
// main once.
function refreshDuplicatesWindowSoon() {
  if (!duplicatesWindow || !duplicatesWindow.isOpen() || duplicatesRefresh) return;
  duplicatesRefresh = setTimeout(() => { duplicatesRefresh = null; refreshDuplicatesWindow(); }, 150);
}

// LIB-030. The background check, as the window shows it: a row in Settings that is always
// there, and a notification that appears when — and only when — new copies were found.
// Nothing about it stays on screen in the Library (owner, 2026-11-02).
let libraryChecksSummary = null;
let duplicatesNoticeTimer = null;

function renderLibraryChecksRow(summary) {
  const row = $('#duplicatesRow');
  const text = $('#duplicatesSummary');
  const open = $('#btnOpenDuplicates');
  if (!row || !text || !open) return;
  const s = summary || {};
  row.hidden = s.enabled === false;
  if (!s.checked) text.textContent = t('libraryChecks.checking');
  else if (s.copies > 0) text.textContent = t('libraryChecks.copiesCount', { n: s.copies });
  else text.textContent = t('libraryChecks.noneFound');
  // The window answers "no copies" itself (LIB-034), so it opens whatever was found.
  open.disabled = false;
}

// Shown once per new find. The window has a single notification slot (see toastAction),
// so a notice never pushes out an Undo that is on screen: it waits for the slot. And it is
// only counted as shown when someone could see it — a find made while Znada sat in the
// tray is announced when the window comes back. `windowShown` comes from main, which knows
// for certain whether the window is on screen; the page's own visibility is a second check,
// not the only one.
function announceDuplicates() {
  if (duplicatesNoticeTimer) { clearTimeout(duplicatesNoticeTimer); duplicatesNoticeTimer = null; }
  const s = libraryChecksSummary;
  if (!s || !s.enabled || !(s.fresh > 0) || s.windowShown === false || document.hidden) return;
  if ($('#toast')?.classList.contains('show')) {
    duplicatesNoticeTimer = setTimeout(announceDuplicates, 3000);
    return;
  }
  toastAction(t('libraryChecks.foundToast', { n: s.fresh }), t('libraryChecks.show'), async () => openDuplicatesView());
  window.api.libraryChecksAck()
    .then((next) => { if (next) applyLibraryChecks(next, { announce: false }); })
    .catch(() => {});
}

function applyLibraryChecks(summary, { announce = true } = {}) {
  const before = libraryChecksSummary;
  libraryChecksSummary = summary || null;
  renderLibraryChecksRow(libraryChecksSummary);
  // A finished pass (or a first answer) changes what the open window lists and says.
  if (!before || before.running !== (summary && summary.running) || before.copies !== (summary && summary.copies)
    || before.checked !== (summary && summary.checked)) refreshDuplicatesWindowSoon();
  if (announce) announceDuplicates();
}

// The only action that touches the user's files. Main asks for confirmation in a
// native dialog and moves them to the Windows Recycle Bin — nothing is destroyed
// outright — so the renderer only reports what came back.
async function deleteForever(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return;
  let res;
  try { res = await window.api.libraryDeleteForever(list); }
  catch { res = null; }
  if (!res || res.error) { if (res && res.error !== 'bad_request') toast(t('library.deleteForeverFailed')); return; }
  if (res.cancelled) return;
  config = res.config || config;
  clearSelection();
  syncSelectionUI();
  renderLibrary();
  renderHome();
  if (res.failed) toast(t('library.deleteForeverFailed'));
  else toast(t('library.deleteForeverDone', { n: res.deleted }));
}

async function restorePaths(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return;
  let res;
  try { res = await window.api.libraryRestore(list); }
  catch { res = null; }
  if (!res) { toast(t('library.undoFailed')); return; }
  config = res.config || config;
  clearSelection();
  syncSelectionUI();
  renderLibrary();
  renderHome();
  toast(t('library.restoredToast', { n: res.restored }));
}

function scheduleDeferredJustifiedLayout(grid) {
  if (grid) justifiedPending.add(grid);
  if (aspectLayoutTimer) clearTimeout(aspectLayoutTimer);
  const flush = () => {
    const scrollQuietFor = Date.now() - lastLibraryScrollAt;
    if (scrollQuietFor < 320) {
      aspectLayoutTimer = setTimeout(flush, 320 - scrollQuietFor);
      return;
    }
    aspectLayoutTimer = 0;
    if (!justifiedPending.size) return;
    scheduleJustifiedLayout();
  };
  aspectLayoutTimer = setTimeout(flush, 240);
}

// Чистая сборка карты «путь → запись пула». Отделена от `poolRecordMap`, потому что тот
// ещё и обновляет общий кеш `LIB`: просмотрщику нужна карта, а не побочный эффект.
function buildPoolRecordMap() {
  const map = new Map();
  for (const item of Object.values((config && config.library) || {})) {
    if (!item || !item.path) continue;
    map.set(window.CardInteraction.localKey(item.path, item.type), item);
  }
  return map;
}

function poolRecordMap() {
  const map = buildPoolRecordMap();
  LIB.poolBySelectionKey = map;
  return map;
}

function localGridDescriptor(entry, pooledByPath = null) {
  if (entry && entry.kind === 'subfolder') {
    const folder = entry.folder || entry.raw || entry;
    const key = window.CardInteraction.localKey(folder.path, 'folder');
    // A directory can be both a child of the currently opened live folder and an
    // existing pool source. Preserve that pool identity so remove/bulk actions do
    // not incorrectly treat it as transient merely because this view called it a
    // subfolder.
    const pooled = pooledByPath ? pooledByPath.get(key) : poolItemForRecord(localSelectionRecord(folder.path, 'folder'));
    return {
      key,
      kind: pooled ? 'pool-folder' : 'subfolder',
      path: folder.path,
      folder,
      item: pooled || null,
      id: pooled ? pooled.id : folder.path,
      aspect: 1.6,
      galleryItem: null,
      selectableId: pooled ? pooled.id : null,
      selectionKey: key,
    };
  }
  const item = entry && entry.type ? entry : entry && entry.item;
  const path = (entry && entry.path) || (item && item.path) || '';
  const isFolder = !!(item && item.type === 'folder');
  const key = window.CardInteraction.localKey(path, isFolder ? 'folder' : 'image');
  return {
    key,
    kind: isFolder ? 'pool-folder' : (item ? 'pool-image' : 'ephemeral-image'),
    path,
    item: item || null,
    id: (item && item.id) || (entry && entry.id) || path,
    aspect: isFolder ? 1.6 : (knownLibAspect(item, path, entry && entry.aspect) || 1.6),
    galleryItem: isFolder ? null : (item ? galleryItemFromLibrary(item) : galleryItemFromPath(path)),
    selectableId: item && item.id ? item.id : null,
    selectionKey: key,
    raw: entry,
  };
}

function localGridVersion(entry) {
  if (entry && (entry.kind === 'subfolder' || entry.kind === 'pool-folder')) {
    return `${entry.kind}:${folderCardEpoch}`;
  }
  return entry && entry.kind;
}

function withUnifiedGalleryIndexes(entries) {
  let galleryIndex = 0;
  return (entries || []).map((entry) => ({
    ...entry,
    galleryIndex: entry && entry.galleryItem ? galleryIndex++ : -1,
  }));
}

function bindUnifiedGalleryCard(card, entry) {
  if (!card) return;
  if (entry && entry.galleryItem) {
    bindCardGalleryItem(card, entry.galleryItem, entry.galleryIndex);
    contentBlur.bind(card, entry.kind === 'cloud' || entry.kind === 'internet' ? { item: entry.item } : { path: entry.path });
  } else {
    delete card.__galleryItem;
    delete card.dataset.galleryIndex;
  }
}

function buildLocalGridCard(entry, grid) {
  if (entry.kind === 'subfolder') return buildSubfolderCard(entry.folder);
  const original = entry.item;
  const fresh = original && config.library && config.library[original.id]
    ? config.library[original.id] : original;
  const assigned = grid.__gridContext && grid.__gridContext.assigned;
  const card = fresh
    ? buildLibCard(fresh, !!(assigned && assigned.has(fresh.id)))
    : buildEphemeralImageCard(entry.path, entry.aspect);
  if (fresh && knownLibAspect(fresh, entry.path) <= 0 && Number(entry.aspect) > 0) {
    card.dataset.aspectKnown = 'true';
    setLibCardAspect(card, entry.aspect);
  }
  const record = selectionRecordFromEntry(entry, fresh);
  bindSelectionCard(card, record);
  return card;
}

function bindLocalGridCard(card, entry, grid) {
  bindUnifiedGalleryCard(card, entry);
  const original = entry && entry.item;
  const fresh = original && config.library && config.library[original.id]
    ? config.library[original.id] : original;
  const record = selectionRecordFromEntry(entry, fresh);
  bindSelectionCard(card, record);
  if (!fresh || !fresh.id) return;
  card.dataset.id = fresh.id;
  const assigned = grid.__gridContext && grid.__gridContext.assigned;
  setCardAssigned(card, !!(assigned && assigned.has(fresh.id)));
  setCardFavorite(card, !!fresh.favorite);
  syncBookmarkStar(card, { kind: 'local', id: fresh.id });
}

function mountUnifiedGrid(grid, entries, adapter, opts = {}) {
  if (!grid || !window.UnifiedGrid) return null;
  const prepared = withUnifiedGalleryIndexes(entries);
  setGridGallerySource(grid, prepared.map((entry) => entry.galleryItem).filter(Boolean));

  let virtual = grid.__virtual;
  if (virtual && (typeof virtual.destroy !== 'function' || virtual.adapterKind !== adapter.kind)) {
    destroyUnifiedGrid(grid);
    virtual = null;
  }
  // destroyUnifiedGrid deliberately drops controller-owned context. Reattach the
  // new adapter context afterwards so a future adapter switch on one DOM grid is safe.
  grid.__gridContext = { assigned: opts.assigned || new Set() };
  if (!virtual) {
    virtual = window.UnifiedGrid.create({
      grid,
      scrollRoot: libScrollRoot(),
      entries: prepared,
      overscanPx: LIB_VIRTUAL_OVERSCAN_PX,
      getKey: (entry) => entry.key,
      getVersion: (entry, index) => (typeof adapter.getVersion === 'function'
        ? adapter.getVersion(entry, index) : entry.kind),
      getAspect: (entry) => entry.aspect,
      buildCard: (entry, index) => adapter.buildCard(entry, index, grid),
      bindCard: (card, entry, index) => adapter.bindCard(card, entry, index, grid),
      dropCard: (card) => { if (thumbIO) thumbIO.unobserve(card); },
      nextPriority: () => ++thumbRequestPriority,
      captureAnchor: captureLibraryScrollAnchor,
      keepMaterialized: () => libraryResizeActive,
      onScrollTop: (top) => { pageScroll.library = top; },
      onScroll: () => {
        lastLibraryScrollAt = Date.now();
        rememberLibraryScrollAnchor(grid);
      },
      onUserInput: cancelLibraryResizeAnchorForUserInput,
      onWidthChange: () => {
        if (libraryResizeActive) touchLibraryResizeAnchor();
        layoutLibGrid(grid);
        if (libraryResizeActive) scheduleLibraryResizeFinish(grid);
        else rememberLibraryScrollAnchor(grid);
      },
      onWindow: (metrics) => {
        const end = diagSpan('renderer', 'lazy-chunk');
        end({ count: metrics.added, active: metrics.active, dropped: metrics.dropped,
          inserted: metrics.inserted, moved: metrics.moved, removed: metrics.removed });
      },
    });
    virtual.adapterKind = adapter.kind;
  } else {
    virtual.replace(prepared, { preserveAnchor: opts.preserveAnchor !== false });
  }
  virtual.assigned = grid.__gridContext.assigned;
  const kick = () => virtual.updateWindow(true);
  libLazyKick = kick;
  // BUG-040. There is finally something to scroll, so this is where a remembered
  // position can be honoured. Every mount tries: the first one after switching lists is
  // often still short, and a later one — folders finish expanding, a page is appended —
  // is what finally makes room.
  applyPendingLibraryScroll();
  rememberLibraryScrollAnchor(grid);
  return virtual;
}

const LOCAL_GRID_ADAPTER = {
  kind: 'local',
  getVersion: (entry) => localGridVersion(entry),
  buildCard: (entry, index, grid) => buildLocalGridCard(entry, grid),
  bindCard: (card, entry, index, grid) => bindLocalGridCard(card, entry, grid),
};

function renderEntriesLazily(grid, entries, assigned) {
  const sentinel = $('#libSentinel');
  if (sentinel) sentinel.hidden = true;
  // Resolve pool-backed subfolders in one O(library + entries) pass. Looking up
  // every subfolder with a fresh Object.values(...).find() made large folder views
  // do quadratic work before virtualization even had a chance to mount a window.
  const pooledByPath = poolRecordMap();
  const descriptors = (entries || []).map((entry) => localGridDescriptor(entry, pooledByPath));
  reconcileSelectionRecords(descriptors.map((entry) => selectionRecordFromEntry(entry)).filter(Boolean));
  return mountUnifiedGrid(grid, descriptors, LOCAL_GRID_ADAPTER, { assigned, preserveAnchor: true });
}

// Faint Explorer-style status line: shows the hovered item's name at the bottom.
// Idle status-bar text (the Library item count). Hovering a card overrides it with the
// file name; leaving the card (empty text) restores this.
let libIdleStatus = '';
function setLibStatus(text) {
  const el = $('#libStatus');
  if (el) el.textContent = text || libIdleStatus || '';
}

// Stable local descriptors in display order for Shift-range selection. Most cards may
// be outside the DOM, so virtual entries — not mounted nodes — are the source of truth.
function orderedSelectionRecords() {
  const grid = $('#libGrid');
  const virtual = grid && grid.__virtual;
  if (virtual) {
    return virtual.entries.map((entry) => selectionRecordFromEntry(entry)).filter(Boolean);
  }
  return Array.from(document.querySelectorAll('#libGrid .lib-card[data-selection-key]'))
    .map((card) => card.__selectionRecord).filter(Boolean);
}

function makeLibCardFocusable(card) {
  card.tabIndex = 0;
  card.addEventListener('keydown', (e) => {
    if (e.target !== card || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    card.click();
  });
}

// ---- Gallery viewer helpers ----
function gallerySubtitle(parts) {
  return parts.filter(Boolean).join(' - ');
}

function setGridGallerySource(grid, items) {
  if (!grid) return;
  const list = (items || []).filter(Boolean);
  grid.__galleryItems = list;
  grid.__galleryIndexByKey = new Map();
  list.forEach((item, index) => {
    if (item && item.key && !grid.__galleryIndexByKey.has(item.key)) {
      grid.__galleryIndexByKey.set(item.key, index);
    }
  });
}

function bindCardGalleryItem(card, item, index) {
  if (!card || !item) return;
  card.__galleryItem = item;
  if (Number.isFinite(index) && index >= 0) card.dataset.galleryIndex = String(index);
  else delete card.dataset.galleryIndex;
}


function galleryItemFromLibrary(it) {
  return {
    kind: 'library',
    key: `library:${it.id}`,
    title: (window.CardCaption && window.CardCaption.text(it)) || baseName(it.path),
    subtitle: t(window.MediaKind.isVideoPath(it.path) ? 'video.local' : 'viewer.local'),
    path: it.path,
    raw: it,
  };
}

function galleryItemFromPath(p) {
  return {
    kind: 'path',
    key: `path:${normPathKey(p)}`,
    title: baseName(p),
    subtitle: t(window.MediaKind.isVideoPath(p) ? 'video.localFolder' : 'viewer.localFolder'),
    path: p,
    raw: { path: p },
  };
}

// Search cards arrive in the shared provider shape (`thumb`/`purity`), while the
// account-favorites endpoint still returns the Cloud API shape (`thumb_url`/`rating`).
// Keep the compatibility at this one renderer boundary instead of making either feed
// pretend it speaks the other's contract.
function cloudThumbUrl(item) {
  return String((item && (item.thumb || item.thumb_url)) || '');
}

function cloudRating(item) {
  const direct = String((item && item.rating) || '').trim().toLowerCase();
  if (['general', 'suggestive', 'explicit'].includes(direct)) return direct;
  const purity = String((item && item.purity) || '').trim().toLowerCase();
  return ({ sfw: 'general', sketchy: 'suggestive', nsfw: 'explicit' })[purity] || '';
}

function galleryItemFromCloud(item) {
  const resolution = item.width && item.height ? `${item.width}x${item.height}` : '';
  const rating = cloudRating(item);
  return {
    kind: 'cloud',
    key: `cloud:${item.id}`,
    title: item.title || t('online.sourceLumina'),
    subtitle: gallerySubtitle([t('online.sourceLumina'), resolution, rating && t(`online.rating${rating[0].toUpperCase()}${rating.slice(1)}`)]),
    previewUrl: cloudThumbUrl(item),
    raw: item,
  };
}

function galleryItemFromInternet(item) {
  return {
    kind: 'internet',
    key: `internet:${item.provider || 'source'}:${item.id || item.page || item.full || item.thumb}`,
    title: (window.CardCaption && window.CardCaption.text(item)) || item.id || t('online.source'),
    subtitle: gallerySubtitle([t('online.source'), item.category, item.purity]),
    previewUrl: item.thumb || '',
    raw: item,
    query: INTERNET.q,
  };
}

function openGalleryFromCard(card, fallbackItem) {
  const grid = card && card.closest('.lib-grid');
  const fallback = fallbackItem || (card && card.__galleryItem);
  const source = grid && Array.isArray(grid.__galleryItems) ? grid.__galleryItems : [];
  if (source.length) {
    const explicitIndex = Number(card && card.dataset.galleryIndex);
    let index = Number.isInteger(explicitIndex) && explicitIndex >= 0 && explicitIndex < source.length
      ? explicitIndex
      : -1;
    if (index < 0 && fallback && fallback.key && grid.__galleryIndexByKey) {
      const keyed = grid.__galleryIndexByKey.get(fallback.key);
      if (Number.isInteger(keyed)) index = keyed;
    }
    if (index >= 0) {
      openGalleryViewer(source, index);
      return;
    }
  }
  const cards = grid
    ? Array.from(grid.querySelectorAll('.lib-card')).filter((c) => c.__galleryItem)
    : [card].filter(Boolean);
  const items = cards.map((c) => c.__galleryItem).filter(Boolean);
  const domIndex = Math.max(0, cards.indexOf(card));
  openGalleryViewer(items.length ? items : [fallback].filter(Boolean), domIndex);
}

function openGalleryViewer(items, index = 0) {
  const all = (items || []).filter(Boolean);
  // MEDIA-003. Preserve mixed photo/GIF/video order and the clicked item's index.
  const clicked = all[index];
  const list = all;
  if (!list.length) return;
  index = Math.max(0, list.indexOf(clicked));
  closeLibPopup();
  hideOnlineTagSuggest();
  // Окно берётся ДО поиска записей в пуле, а не после. Ограничение в 500 элементов
  // существует ради размера payload, но раньше весь список сначала обходился целиком:
  // на вкладках «Усі» и «Папки» живые папки разворачиваются в тысячи фотографий, и клик
  // по любой из них замораживал окно на секунды ещё до открытия просмотрщика.
  const pooledByPath = buildPoolRecordMap();
  const payload = window.ZnadaGalleryPayload.windowThenMap(list, index, (entry) => {
    const pooled = galleryPoolRecord(entry, pooledByPath);
    return {
      ...entry,
      added: entry.added || !!pooled,
      // Which library record this online photo already has, if any. The viewer window
      // has no pool of its own, so without this it could only ever add (ONL-008).
      pooled: pooled ? { id: pooled.id || '', path: pooled.path || '', type: pooled.type || 'image' } : null,
    };
  }, GALLERY_MAX_PAYLOAD_ITEMS);
  window.api.openGalleryViewer({
    items: payload.items,
    index: payload.index,
  }).catch(() => toast(t('viewer.loadError')));
}

function galleryPoolRecord(entry, pooledByPath = null) {
  if (!entry || !entry.raw) return null;
  if (entry.kind === 'cloud' || entry.kind === 'internet') {
    return OnlineAdd.pooledItem((config && config.library) || {}, entry.kind, entry.raw, ONLINE_HAVE);
  }
  // A local picture is not a different kind of thing because the viewer is showing it.
  // Without this every local entry crossed the window boundary as added:false/pooled:null
  // EVEN WHEN IT HAD A RECORD, and the viewer's menu then behaved as if the photo were an
  // un-added online card: "find tags" and "remove" did nothing and said nothing, and
  // assign asked main to download a file already sitting on the disk.
  if (entry.kind !== 'library' && entry.kind !== 'path') return null;
  // `key` даёт поиску готовую карту вместо перебора всего пула. Без него каждый элемент
  // строил свежий `Object.values(library)` и сканировал его целиком — терпимо однажды,
  // разорительно в цикле по списку фотографий.
  return poolItemForRecord({
    id: (entry.raw && entry.raw.id) || null,
    key: entry.path ? window.CardInteraction.localKey(entry.path, 'image') : '',
    path: entry.path,
    type: 'image',
  }, pooledByPath);
}

// ---- Multi-selection helpers ----
function localSelectionRecord(path, type, id = null) {
  const safeType = type === 'folder' ? 'folder' : 'image';
  return {
    key: window.CardInteraction.localKey(path, safeType),
    path,
    type: safeType,
    id: id || null,
  };
}

function selectionRecordFromEntry(entry, freshItem = null) {
  if (!entry || !entry.path) return null;
  const item = freshItem || (entry.item && config.library && config.library[entry.item.id]) || entry.item;
  const type = (item && item.type === 'folder') || entry.kind === 'subfolder' || entry.kind === 'pool-folder'
    ? 'folder' : 'image';
  const record = localSelectionRecord(entry.path, type, item && item.id);
  if (entry.selectionKey) record.key = entry.selectionKey;
  return record;
}

function selectionControlLabel(record, selected) {
  const name = baseName(record && record.path) || '';
  return t(selected ? 'library.deselectItem' : 'library.selectItem', { name });
}

function librarySelectionBatchPending() {
  return libraryBatchAssignPending || libraryBatchRemovePending;
}

function removeSelectionSnapshot(records) {
  for (const record of records || []) {
    if (record && record.key) LIB.selection.delete(record.key);
  }
}

function bindSelectionCard(card, record) {
  if (!card || !record) return;
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', t('library.openItem', { name: baseName(record.path) }));
  card.__selectionRecord = record;
  card.dataset.selectionKey = record.key;
  LIB.selection.refresh(record);
  const selected = LIB.selection.has(record.key);
  card.classList.toggle('selected', selected);
  const toggle = card.querySelector(':scope > .lib-select-toggle');
  if (toggle) {
    toggle.disabled = librarySelectionBatchPending();
    toggle.setAttribute('aria-checked', selected ? 'true' : 'false');
    const label = selectionControlLabel(record, selected);
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  }
}

function appendSelectionToggle(card, record) {
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'lib-select-toggle';
  toggle.setAttribute('role', 'checkbox');
  toggle.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.2 8.2 3 3 6.6-7"/></svg>';
  toggle.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (librarySelectionBatchPending()) return;
    const current = card.__selectionRecord || record;
    LIB.selection.toggle(current, e.shiftKey ? orderedSelectionRecords() : [], e.shiftKey);
    syncSelectionUI();
  });
  card.appendChild(toggle);
  bindSelectionCard(card, record);
}

function handleSelectionModifierClick(e, record) {
  if (!e.shiftKey && !e.ctrlKey && !e.metaKey) return false;
  e.preventDefault();
  e.stopPropagation();
  if (librarySelectionBatchPending()) return true;
  LIB.selection.toggle(record, e.shiftKey ? orderedSelectionRecords() : [], e.shiftKey);
  syncSelectionUI();
  return true;
}

function reconcileSelectionRecords(records) {
  const current = new Map(records.map((record) => [record.key, record]));
  let changed = false;
  for (const key of LIB.selection.keys()) {
    if (!current.has(key)) { LIB.selection.delete(key); changed = true; }
    else LIB.selection.refresh(current.get(key));
  }
  // A stable path may have acquired a pool id without changing selection keys.
  // Refresh the action bar even when no selected key disappeared.
  if (changed || LIB.selection.size > 0) syncSelectionUI();
}

function clearSelection() {
  LIB.selection.clear();
}

function syncSelectionUI() {
  // Sync every mounted local card; virtualized cards receive the same state in bindCard.
  document.querySelectorAll('#libGrid .lib-card[data-selection-key]').forEach((card) => {
    bindSelectionCard(card, card.__selectionRecord);
  });
  // Show/hide selection bar
  const bar = $('#libSelectionBar');
  if (!bar) return;
  const batchPending = librarySelectionBatchPending();
  bar.setAttribute('aria-label', t('library.selectionActions'));
  bar.toggleAttribute('aria-busy', batchPending);
  const clear = $('#libSelClear');
  if (clear) {
    clear.setAttribute('aria-label', t('library.clearSelection'));
    clear.title = t('library.clearSelection');
    clear.disabled = batchPending;
  }
  if (LIB.selection.size === 0) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const n = LIB.selection.size;
  $('#libSelCount').textContent = t('library.selected', { n });
  // In the "removed" view the only sensible bulk action is putting things back, so
  // the destructive slot becomes the restore action instead of offering to remove
  // what is already removed.
  const restoring = inRemovedView();
  const assign = $('#libSelAssign');
  // Assigning from the trash put the photo on a monitor while its card still sat in
  // the trash — an implicit restore the user never asked for, and the exact state the
  // removal work exists to make impossible. Restore first, then assign.
  assign.hidden = restoring;
  assign.textContent = t('library.massAssign');
  assign.disabled = batchPending;
  const remove = $('#libSelDelete');
  remove.classList.toggle('destructive', !restoring);
  remove.classList.toggle('suggested', restoring);
  remove.textContent = t(restoring ? 'library.massRestore' : 'library.massDelete');
  // LIB-004: removal works for every card. It used to be blocked unless every
  // selected photo already had its own pool record, which in a folder-backed library
  // meant the button was greyed out for ~98% of what the user could see — and the
  // rule behind it (an implementation detail of where the photo is stored) was
  // invisible on screen. Removing now means "stop showing this in Znada" for all of
  // them; files on disk are still never deleted.
  remove.disabled = batchPending;
  remove.title = '';
  remove.setAttribute('aria-label', t(restoring ? 'library.massRestore' : 'library.massDelete'));
  // Deleting the file itself is offered only where the user has already decided to
  // remove it, never alongside the everyday action (LIB-007).
  const purge = $('#libSelPurge');
  if (purge) {
    // Folders are out of scope for deleting from disk, so a selection with no image in
    // it would open a dialog that deletes nothing.
    const hasImage = LIB.selection.values().some((r) => r.type !== 'folder');
    purge.hidden = !restoring || !hasImage || !FEATURES.physicalDelete;
    purge.textContent = t('library.deleteForever');
    purge.disabled = batchPending;
    purge.setAttribute('aria-label', t('library.deleteForever'));
  }
}

// Set a card's assigned state in place — both the `.assigned` class AND the corner
// badge element. buildLibCard only appends the <span class="lib-assigned"> when the
// card is built assigned, so toggling the class alone left the badge missing.
function setCardAssigned(card, on) {
  card.classList.toggle('assigned', on);
  let mark = card.querySelector(':scope > .lib-assigned');
  if (on && !mark) {
    mark = document.createElement('span');
    mark.className = 'lib-assigned';
    mark.title = t('library.assigned');
    card.appendChild(mark);
  } else if (!on && mark) {
    mark.remove();
  }
}

function setCardFavorite(card, on) {
  if (!card) return;
  const fav = card.querySelector(':scope > .lib-fav');
  if (!fav) return;
  fav.classList.toggle('on', !!on);
  fav.textContent = on ? '★' : '☆';
  fav.setAttribute('aria-pressed', on ? 'true' : 'false');
  const label = t(on ? 'library.favoriteRemove' : 'library.favoriteAdd');
  fav.setAttribute('aria-label', label);
  fav.title = label;
}

function poolCardById(id) {
  for (const c of document.querySelectorAll('#libGrid .lib-card[data-id]')) {
    if (c.dataset.id === id) return c;
  }
  return null;
}

function poolItemForRecord(record, pooledByPath = null) {
  const lib = (config && config.library) || {};
  if (record && record.id && lib[record.id]) return lib[record.id];
  if (pooledByPath && record && record.key) return pooledByPath.get(record.key) || null;
  const key = normPathKey(record && record.path);
  if (!key) return null;
  return Object.values(lib).find((item) => item && item.type === record.type
    && normPathKey(item.path) === key) || null;
}

async function ensurePoolItemForRecord(record) {
  const existing = poolItemForRecord(record);
  if (existing) {
    LIB.selection.refresh(localSelectionRecord(existing.path, existing.type, existing.id));
    syncSelectionUI();
    return existing;
  }
  if (!record || !record.path) return null;
  let res;
  try { res = await window.api.libraryMaterialize(record.path, record.type); }
  catch { return null; }
  config = (res && res.config) || config;
  const item = res && res.id && config.library ? config.library[res.id] : poolItemForRecord(record);
  if (item) {
    LIB.selection.refresh(localSelectionRecord(item.path, item.type, item.id));
    syncSelectionUI();
  }
  return item || null;
}

function replaceLocalCardWithPoolItem(card, item) {
  if (!card || !card.isConnected || !item) return poolCardById(item && item.id);
  if (card.dataset.id === item.id) {
    bindSelectionCard(card, localSelectionRecord(item.path, item.type, item.id));
    syncSelectionUI();
    return card;
  }
  const oldIndex = Number(card.dataset.galleryIndex);
  const galleryItem = item.type === 'image' ? galleryItemFromLibrary(item) : null;
  const replacement = buildLibCard(item, assignedIds().has(item.id));
  if (galleryItem) bindCardGalleryItem(replacement, galleryItem, oldIndex);
  syncVirtualCardReplacement(card, replacement, item);
  card.replaceWith(replacement);
  syncSelectionUI();
  scheduleJustifiedLayout($('#libGrid'));
  return replacement;
}

// A star in the Removed view would quietly bring the photo back into the pool while
// its card still sits in the trash — active and removed at once. Restoring is the
// explicit action for that. The star is not drawn there at all (buildLibCard); this
// stays as the last line of defence for the keyboard/context paths.
async function toggleFavoriteForRecord(record, preferredCard = null) {
  if (inRemovedView()) { toast(t('library.restoreFirst')); return null; }
  const owner = (await window.api.favoriteState({ kind: 'local', id: record?.id || '' })).owner;
  const item = await ensurePoolItemForRecord(record);
  if (!item) return null;
  try { config = await window.api.libraryToggleFavorite(item.id, owner); }
  catch { toast(t('bookmarks.writeFailed')); return null; }
  const fresh = config.library && config.library[item.id];
  if (!fresh) return null;
  if (LIB.filter === 'favorite' && !fresh.favorite) {
    renderLibrary();
    return fresh;
  }
  let current = poolCardById(fresh.id) || ephemeralCardByPath(fresh.path) || preferredCard;
  if (current && current.dataset.id !== fresh.id) current = replaceLocalCardWithPoolItem(current, fresh);
  setCardFavorite(current, !!fresh.favorite);
  if (current) bindSelectionCard(current, localSelectionRecord(fresh.path, fresh.type, fresh.id));
  lastLibRenderKey = libRenderKey();
  return fresh;
}

// Update the "assigned" badge on existing cards in place — assignment changes which
// monitors use an item but NOT the grid's contents or order, so a full renderLibrary()
// rebuild is wasteful and (in the lazy "All"/folder views) collapses the grid height,
// yanking the window scroll to the top. Mirrors syncSelectionUI's in-place toggle.
function refreshAssignedHighlights() {
  const assigned = assignedIds();
  document.querySelectorAll('#libGrid .lib-card[data-id]').forEach((card) => {
    setCardAssigned(card, assigned.has(card.dataset.id));
  });
  // Virtual grid: cards rebuilt on a later scroll-back must use the NEW assigned set,
  // not the one captured at render time.
  const grid = $('#libGrid');
  if (grid) {
    grid.__gridContext = { ...(grid.__gridContext || {}), assigned };
    if (grid.__virtual) grid.__virtual.assigned = assigned;
  }
  // The grid now matches the new assigned state, so record the key — a later tab
  // switch back to Library reuses this DOM (and its scroll) instead of rebuilding.
  lastLibRenderKey = libRenderKey();
}

function refreshFavoriteHighlights() {
  const lib = config.library || {};
  document.querySelectorAll('#libGrid .lib-card[data-id]').forEach((card) => {
    const it = lib[card.dataset.id];
    if (it) {
      setCardFavorite(card, !!it.favorite);
      syncBookmarkStar(card, { kind: 'local', id: it.id });
    }
  });
  lastLibRenderKey = libRenderKey();
}

function handleFavoritesChanged() {
  if (LIB.filter === 'favorite') { renderLibrary(); return; }
  refreshFavoriteHighlights();
  document.querySelectorAll('#whGrid .lib-card').forEach((card) => {
    const entry = card.__galleryItem;
    if (entry && ['internet', 'cloud'].includes(entry.kind)) syncBookmarkStar(card, { kind: entry.kind, item: entry.raw });
  });
}

function sameTags(a, b) {
  const aa = Array.isArray(a) ? a : [];
  const bb = Array.isArray(b) ? b : [];
  if (aa.length !== bb.length) return false;
  for (let i = 0; i < aa.length; i++) if (aa[i] !== bb[i]) return false;
  return true;
}

function isFavoriteOnlyLibraryChange(prevLib, nextLib) {
  const prev = prevLib || {};
  const next = nextLib || {};
  const prevIds = Object.keys(prev).sort();
  const nextIds = Object.keys(next).sort();
  if (prevIds.length !== nextIds.length) return false;
  let changed = false;
  for (let i = 0; i < prevIds.length; i++) {
    const id = prevIds[i];
    if (id !== nextIds[i]) return false;
    const a = prev[id] || {};
    const b = next[id] || {};
    if (a.type !== b.type || a.path !== b.path || a.addedAt !== b.addedAt || a.modifiedAt !== b.modifiedAt) return false;
    if (!sameTags(a.tags, b.tags)) return false;
    if (!!a.favorite !== !!b.favorite) changed = true;
  }
  return changed;
}

// Find the on-screen ephemeral card (folder image not yet in the pool) for a path.
function ephemeralCardByPath(path) {
  const key = normPathKey(path);
  for (const c of document.querySelectorAll('#libGrid .lib-card[data-path]')) {
    if (!c.dataset.id && normPathKey(c.dataset.path) === key) return c;
  }
  return null;
}

// After an in-place card.replaceWith(...), the virtual grid's index→element map (and
// the upgraded entry, if any) must follow the swap — otherwise the next window update
// re-appends the detached OLD node and the grid shows a stale card.
function syncVirtualCardReplacement(oldCard, newCard, upgradedItem = null, deferGalleryRefresh = false) {
  const grid = $('#libGrid');
  const virtual = grid && grid.__virtual;
  if (!virtual) return;
  const gridIndex = Number(oldCard && oldCard.dataset ? oldCard.dataset.virtualIndex : NaN);
  if (Number.isInteger(gridIndex) && virtual.cards.get(gridIndex) === oldCard) {
    virtual.cards.set(gridIndex, newCard);
    newCard.dataset.virtualIndex = String(gridIndex);
    if (oldCard.dataset.gridKey) newCard.dataset.gridKey = oldCard.dataset.gridKey;
    if (oldCard.dataset.thumbPriority) newCard.dataset.thumbPriority = oldCard.dataset.thumbPriority;
  }
  if (upgradedItem && Number.isInteger(gridIndex) && virtual.entries[gridIndex]) {
    const entry = virtual.entries[gridIndex];
    const galleryItem = upgradedItem.type === 'image' ? galleryItemFromLibrary(upgradedItem) : null;
    entry.item = upgradedItem;
    entry.id = upgradedItem.id;
    entry.kind = upgradedItem.type === 'folder' ? 'pool-folder' : 'pool-image';
    entry.selectableId = upgradedItem.id;
    entry.selectionKey = entry.key;
    entry.galleryItem = galleryItem;
    if (galleryItem && Number.isInteger(entry.galleryIndex) && entry.galleryIndex >= 0
        && Array.isArray(grid.__galleryItems)) {
      grid.__galleryItems[entry.galleryIndex] = galleryItem;
      if (!deferGalleryRefresh) setGridGallerySource(grid, grid.__galleryItems);
    }
    if (Array.isArray(virtual.versions)) virtual.versions[gridIndex] = localGridVersion(entry);
    bindLocalGridCard(newCard, entry, grid);
  }
}

// When the ONLY content change is pool image(s) added whose path is already shown as an
// ephemeral folder card — i.e. a materialize, e.g. from assigning a folder photo — upgrade
// those exact cards to real pool cards in place instead of rebuilding/flashing the whole
// grid. Returns true if it fully handled the change; false → the caller should rebuild.
function tryUpgradeMaterializedCards(prevPoolIds) {
  const lib = config.library || {};
  for (const id of prevPoolIds) if (!lib[id]) return false; // something removed → real rebuild
  const addedItems = Object.values(lib).filter((it) => it && it.path && !prevPoolIds.has(it.id));
  // A mixed batch can add images and a folder in one config broadcast. The image-only
  // in-place path cannot honestly claim that it handled the new pool-folder too.
  if (addedItems.some((it) => it.type !== 'image')) return false;
  const added = addedItems;
  if (!added.length) return false; // favorite/sort/other change → real rebuild
  const pairs = [];
  for (const it of added) {
    const card = ephemeralCardByPath(it.path);
    if (!card) return false; // a genuinely new item the grid doesn't show yet → rebuild
    pairs.push({ it, card });
  }
  const assigned = assignedIds();
  const grid = $('#libGrid');
  for (const { it, card } of pairs) {
    const replacement = buildLibCard(it, assigned.has(it.id));
    bindCardGalleryItem(replacement, galleryItemFromLibrary(it), Number(card.dataset.galleryIndex));
    syncVirtualCardReplacement(card, replacement, it, true);
    card.replaceWith(replacement);
  }
  if (grid && Array.isArray(grid.__galleryItems)) setGridGallerySource(grid, grid.__galleryItems);
  scheduleJustifiedLayout(grid);
  lastLibRenderKey = libRenderKey();
  return true;
}

// Shared monitor×theme grid for both the single- and multi-assign popups.
// onPick(monitorId, theme) performs the actual assignment.
function consumeAssignResult(res) {
  if (res && res.config) {
    config = res.config;
    return { ok: res.ok !== false && !res.error, error: res.error || null };
  }
  // Backward-compatible with older mock/preload shapes that returned config directly.
  if (res && res.library) {
    config = res;
    return { ok: true, error: null };
  }
  return { ok: false, error: 'unknown' };
}

async function assignLibraryItem(id, monitorId, th) {
  let res;
  try { res = await window.api.libraryAssign(id, monitorId, th); }
  catch { res = { config, ok: false, error: 'assign_failed' }; }
  return consumeAssignResult(res);
}

async function assignLibraryRecord(record, monitorId, th) {
  let res;
  try { res = await window.api.libraryAssignRecord(record, monitorId, th); }
  catch { res = { config, ok: false, error: 'assign_failed' }; }
  const status = consumeAssignResult(res);
  const item = res && res.id && config.library ? config.library[res.id] : poolItemForRecord(record);
  if (status.ok && item) {
    LIB.selection.refresh(localSelectionRecord(item.path, item.type, item.id));
    syncSelectionUI();
  }
  return { ...status, item: item || null, warning: (res && res.warning) || null };
}

async function assignLibraryRecords(records, monitorId, th) {
  let res;
  try { res = await window.api.libraryAssignRecords(records, monitorId, th); }
  catch { res = { config, ok: false, error: 'assign_failed', assigned: 0, failed: records.length }; }
  if (res && res.config) config = res.config;
  return {
    ok: !!(res && res.ok),
    assigned: Number(res && res.assigned) || 0,
    failed: Number(res && res.failed) || 0,
    videos: Number(res && res.videos) || 0, // MEDIA-002: skipped, never assigned
    error: (res && res.error) || null,
    warning: (res && res.warning) || null,
  };
}

// The rows themselves now live in renderer/assign-rows.js so the fullscreen viewer
// draws exactly the same chooser. This supplies the wording and this window's data.
// Единый режим (separateThemes off): у монитора один слот — одна кнопка «Назначить».
// BUG-037. What each monitor×theme slot currently holds, in the one shape both the
// count and the "is this picture already here" question are answered from.
function slotOccupancy(itemId) {
  const slots = {};
  for (const [id, monitor] of Object.entries((config && config.monitors) || {})) {
    slots[id] = {
      light: slotItemIds(monitor, 'light'),
      dark: slotItemIds(monitor, 'dark'),
    };
  }
  return { slots, itemId: itemId || '' };
}

function slotItemIds(monitor, theme) {
  const slot = monitor && monitor[theme];
  return slot && Array.isArray(slot.itemIds) ? slot.itemIds.slice() : [];
}

function slotCountFor(monitorId, theme) {
  const monitor = (config && config.monitors && config.monitors[monitorId]) || null;
  return slotItemIds(monitor, theme === 'dark' ? 'dark' : 'light').length;
}

function appendAssignRows(pop, onPick, options = {}) {
  const title = document.createElement('div');
  title.className = 'lib-popup-title';
  title.textContent = t('library.assignTo');
  pop.appendChild(title);

  AssignRows.build(pop, monitorList, config && config.separateThemes, {
    icons: THEME_ICON_SVG,
    idPrefix: `libAssignMonitor-${Date.now()}`,
    monitorLabel: (row) => t('monitor.label', { n: row.number }),
    slotLabel: (slot) => (slot.themeIcon
      ? t(slot.theme === 'dark' ? 'design.darkTheme' : 'design.lightTheme')
      : t('library.assignAction')),
    // A bulk assignment has no single picture, so "this one is already here" has no
    // meaning there and `itemId` is left empty; the counts still apply.
    occupancy: slotOccupancy(options.itemId),
    slotHint: (slot) => {
      if (slot.hasThis) return t('library.slotHasThis');
      return slot.count > 0 ? t('library.slotFilled', { n: slot.count }) : '';
    },
    onPick,
  });
}

// The owner's decision, 2026-09-03. Assigning ADDS to a slot rather than replacing it,
// and that is the right default — a slot is a playlist. But the common wish is to see it
// at once, which previously meant assigning, then going to Appearance and clicking the
// thumbnail. One tick does both, and leaves the meaning of the buttons alone.
function appendApplyNowToggle(pop) {
  const label = document.createElement('label');
  label.className = 'lib-popup-check';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.addEventListener('click', (e) => e.stopPropagation());
  label.append(input, document.createTextNode(t('library.applyNow')));
  pop.appendChild(label);
  return input;
}

// Bulk assign: apply the chosen monitor×theme to every selected item. Anchored above the
// "assign" button in the selection bar (which sits at the bottom of the window).
function openMassAssignMenu(anchor) {
  if (librarySelectionBatchPending()) return;
  // The button is hidden in the trash; this covers the keyboard route to it.
  if (inRemovedView()) { toast(t('library.restoreFirst')); return; }
  closeLibPopup();
  const pop = document.createElement('div');
  pop.className = 'lib-popup';
  pop.id = 'libPopup';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', t('library.assignTo'));

  appendAssignRows(pop, async (monitorId, th) => {
    if (librarySelectionBatchPending()) return;
    // Keep a stable snapshot: if the user navigates while validation is running,
    // completion must never clear a later selection or close a newer popup.
    const records = LIB.selection.values();
    if (!records.length) return;
    libraryBatchAssignPending = true;
    pop.setAttribute('aria-busy', 'true');
    pop.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    syncSelectionUI();
    // Snapshot before the first IPC result can rebuild/upgrade cards. Selecting a
    // transient path is harmless; materialization starts only after this slot pick.
    try {
      const result = await assignLibraryRecords(records, monitorId, th);
      const { assigned, failed, videos } = result;
      if (pop.isConnected && $('#libPopup') === pop) closeLibPopup();
      if (!failed && assigned === records.length) removeSelectionSnapshot(records);
      syncSelectionUI();
      refreshAssignedHighlights(); // in place — don't rebuild the grid / reset scroll
      renderPreviews();
      renderHome();
      if (videos && !failed) toast(t(assigned ? 'video.skippedOnAssign' : 'video.notWallpaper'));
      else toast(failed ? t(assigned ? 'library.assignPartialToast' : 'library.assignMissingToast') : t('library.assignedToast'));
    } finally {
      libraryBatchAssignPending = false;
      pop.removeAttribute('aria-busy');
      syncSelectionUI();
    }
  });

  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  let left = r.left + r.width / 2 - pop.offsetWidth / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - pop.offsetWidth - 8));
  let top = r.top - pop.offsetHeight - 8;
  if (top < 8) top = r.bottom + 8; // not enough room above → drop below
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  armLibPopupDismiss(anchor);
  requestAnimationFrame(() => {
    const first = pop.querySelector('.lib-popup-btn');
    if (first && first.isConnected) first.focus();
  });
}

// Set the empty-state caption (different wording inside an empty folder vs empty library).
function setLibEmptyText(key) {
  const empty = $('#libEmpty');
  if (!empty) return;
  const sp = empty.querySelector('span') || empty;
  sp.textContent = t(key);
}

let libPopupAnchor = null;
let libPopupDismissTimer = 0;
let libPopupResizeObserver = null;
let libPopupViewportSize = null;

function closeLibPopup(opts = {}) {
  const p = $('#libPopup');
  if (p) p.remove();
  if (libPopupDismissTimer) clearTimeout(libPopupDismissTimer);
  libPopupDismissTimer = 0;
  if (libPopupResizeObserver) libPopupResizeObserver.disconnect();
  libPopupResizeObserver = null;
  libPopupViewportSize = null;
  document.removeEventListener('click', onDocClosePopup, true);
  document.removeEventListener('scroll', onLibPopupViewportChange, true);
  window.removeEventListener('resize', onLibPopupViewportChange);
  window.removeEventListener('blur', onLibPopupViewportChange);
  if (libPopupAnchor) {
    libPopupAnchor.setAttribute('aria-expanded', 'false');
    libPopupAnchor.removeAttribute('aria-controls');
    if (opts.restoreFocus && libPopupAnchor.isConnected) libPopupAnchor.focus({ preventScroll: true });
  }
  libPopupAnchor = null;
}
function onDocClosePopup(e) {
  const p = $('#libPopup');
  if (p && !p.contains(e.target)) closeLibPopup();
}

function onLibPopupViewportChange(e) {
  const p = $('#libPopup');
  if (p && e && e.target instanceof Node && p.contains(e.target)) return;
  closeLibPopup();
}

function armLibPopupDismiss(anchor = null) {
  libPopupAnchor = anchor && anchor.isConnected ? anchor : null;
  if (libPopupAnchor) {
    libPopupAnchor.setAttribute('aria-expanded', 'true');
    libPopupAnchor.setAttribute('aria-controls', 'libPopup');
  }
  libPopupDismissTimer = setTimeout(() => {
    libPopupDismissTimer = 0;
    if (!$('#libPopup')) return;
    document.addEventListener('click', onDocClosePopup, true);
    document.addEventListener('scroll', onLibPopupViewportChange, true);
    window.addEventListener('resize', onLibPopupViewportChange);
    window.addEventListener('blur', onLibPopupViewportChange);
    if (typeof ResizeObserver === 'function') {
      libPopupViewportSize = [document.documentElement.clientWidth, document.documentElement.clientHeight];
      libPopupResizeObserver = new ResizeObserver(() => {
        const next = [document.documentElement.clientWidth, document.documentElement.clientHeight];
        if (!libPopupViewportSize || next[0] !== libPopupViewportSize[0] || next[1] !== libPopupViewportSize[1]) {
          closeLibPopup();
        }
      });
      libPopupResizeObserver.observe(document.documentElement);
    }
  }, 0);
}

function appendTagEditor(pop, state, ensureItem, tagPort = null) {
  const tagBox = document.createElement('div');
  tagBox.className = 'lib-popup-tags';
  const tagHdr = document.createElement('div');
  tagHdr.className = 'lib-popup-title';
  tagHdr.textContent = t('library.tags');
  tagBox.appendChild(tagHdr);
  const chips = document.createElement('div');
  chips.className = 'lib-chips';
  tagBox.appendChild(chips);
  const tagInput = document.createElement('input');
  tagInput.className = 'lib-tag-input';
  tagInput.placeholder = t('library.addTagPh');
  tagInput.addEventListener('click', (e) => e.stopPropagation());
  tagBox.appendChild(tagInput);
  const suggest = document.createElement('div');
  suggest.className = 'lib-tag-suggest';
  suggest.hidden = true;
  suggest.addEventListener('mousedown', (e) => e.preventDefault());
  tagBox.appendChild(suggest);
  pop.appendChild(tagBox);

  const curTags = () => {
    if (tagPort) return tagPort.get();
    const item = state.item && config.library && config.library[state.item.id];
    return (item && item.tags) || [];
  };
  const renderChips = () => {
    chips.innerHTML = '';
    curTags().forEach((tag) => {
      const chip = document.createElement('span');
      chip.className = 'lib-chip';
      chip.textContent = tag;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'lib-chip-x';
      remove.textContent = '×';
      remove.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!state.item) return;
        if (tagPort) { if (!await tagPort.set(curTags().filter((value) => value !== tag))) return; }
        else config = await window.api.libraryRemoveTag(state.item.id, tag);
        renderChips();
        renderSuggest();
        renderLibrary();
      });
      chip.appendChild(remove);
      chips.appendChild(chip);
    });
  };

  const tagFreq = libTagCounts();
  const applyTag = async (raw) => {
    const value = String(raw || '').trim();
    if (!value) return;
    const item = await ensureItem();
    if (!item) return;
    if (tagPort) { if (!await tagPort.set([...new Set([...curTags(), value])])) return; }
    else {
      config = await window.api.libraryAddTag(item.id, value);
      state.item = config.library && config.library[item.id] ? config.library[item.id] : item;
    }
    tagInput.value = '';
    renderChips();
    renderSuggest();
    renderLibrary();
    tagInput.focus();
  };
  function renderSuggest() {
    const q = tagInput.value.trim().toLowerCase();
    const have = new Set(curTags());
    const list = Object.keys(tagFreq)
      .filter((tag) => !have.has(tag) && (!q || tag.includes(q)))
      .sort((a, b) => (tagFreq[b] - tagFreq[a]) || a.localeCompare(b))
      .slice(0, 40);
    suggest.innerHTML = '';
    if (!list.length) { suggest.hidden = true; return; }
    list.forEach((tag) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'lib-tag-sug';
      const name = document.createElement('span');
      name.textContent = tag;
      const count = document.createElement('span');
      count.className = 'lib-tag-cnt';
      count.textContent = tagFreq[tag];
      button.append(name, count);
      button.addEventListener('click', (e) => { e.stopPropagation(); applyTag(tag); });
      suggest.appendChild(button);
    });
    suggest.hidden = false;
  }

  renderChips();
  tagInput.addEventListener('focus', renderSuggest);
  tagInput.addEventListener('input', renderSuggest);
  tagInput.addEventListener('blur', () => setTimeout(() => { suggest.hidden = true; }, 100));
  tagInput.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' && tagInput.value.trim()) { e.stopPropagation(); await applyTag(tagInput.value); }
    else if (e.key === 'Escape' && !suggest.hidden) {
      e.preventDefault();
      e.stopPropagation();
      suggest.hidden = true;
    }
  });
  return tagInput;
}

// Floating popup: assign this item to a monitor×theme, or remove it from the library.
function openAssignMenu(it, anchor, materializeFn, options = {}) {
  closeLibPopup();
  // `it` may be null: an ephemeral folder image not yet in the pool. We add it to
  // the pool (materialize, by reference) ONLY when the user commits an action here
  // — assign / add tag / remove — never just for opening the menu. Opening it used
  // to materialize immediately, which jumped the card to the top under "newest
  // first" and left stray pool items behind after the folder was removed.
  const lazyItem = window.CardInteraction.createLazyPoolItem(it, materializeFn);
  const state = { item: lazyItem.current() };
  const ensureItem = async () => {
    if (!state.item) state.item = await lazyItem.ensure();
    return state.item;
  };
  const pop = document.createElement('div');
  pop.className = 'lib-popup';
  pop.id = 'libPopup';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', options.assign === false ? t('library.editTags') : t('library.assignTo'));
  let sections = 0;
  const addSeparator = () => {
    if (!sections) return;
    const sep = document.createElement('div');
    sep.className = 'lib-popup-sep';
    pop.appendChild(sep);
  };
  let applyNowInput = null;
  if (options.assign !== false) {
    appendAssignRows(pop, async (monitorId, th) => {
      // Read the tick BEFORE the popup goes away, and remember what was in the slot
      // before we touch it — afterwards there is no way to tell "added a second one"
      // from "it was already there and nothing happened".
      const setNow = !!(applyNowInput && applyNowInput.checked);
      const idsBefore = slotItemIds((config.monitors || {})[monitorId], th);
      // Close BEFORE doing the work, not after. For a photo that is already on disk
      // everything below is instant, so this never showed; for an online one the
      // picture still has to be downloaded, and the menu sat on screen for seconds
      // looking stuck. The removal button next door has always closed first.
      closeLibPopup();
      // `options.pending` marks a source that has to be fetched: it names the message
      // to show while waiting, AND says the producer reports its own failures, so we
      // do not talk over it with a second, vaguer one.
      const remote = !!options.pending && !state.item;
      if (remote) toast(t(options.pending));
      let res;
      if (!state.item && options.assignmentRecord) {
        res = await assignLibraryRecord(options.assignmentRecord, monitorId, th);
        if (res.item) state.item = res.item;
      } else {
        const item = await ensureItem();
        if (!item) {
          // Silence here used to leave the menu open with no explanation at all.
          if (!remote) toast(t('library.assignMissingToast'));
          return;
        }
        res = await assignLibraryItem(item.id, monitorId, th);
      }
      if (!res.ok) {
        refreshAssignedHighlights();
        renderPreviews();
        renderHome();
        toast(t('library.assignMissingToast'));
        return;
      }
      // "Set it now" is the SAME operation the Appearance strip performs when a
      // thumbnail is clicked — move the slideshow to this frame — so the two cannot
      // mean different things. For a theme that is not showing, it is stored and takes
      // effect when that theme comes round.
      let appliedNow = false;
      if (setNow && state.item && state.item.path) {
        const moved = await window.api.setSlideshowToPath(monitorId, th, state.item.path);
        config = (moved && moved.config) || config;
        appliedNow = !!(moved && moved.apply && moved.apply.ok !== false);
      }
      refreshAssignedHighlights();
      renderPreviews();
      renderHome();
      const outcome = AssignRows.outcomeKey({
        appliedNow,
        alreadyThere: !!(state.item && idsBefore.indexOf(state.item.id) !== -1),
        countAfter: slotCountFor(monitorId, th),
      });
      toast(t(outcome.key, outcome.params || undefined));
    }, { itemId: state.item && state.item.id });
    applyNowInput = appendApplyNowToggle(pop);
    // BUG-035. A moving picture becomes its first frame on the desktop. Said here, where
    // the choice is made, and only when the card this window came from moves.
    if (window.MotionBadge.marksMotion(anchor)) window.MotionBadge.appendFirstFrameNote(pop, t);
    sections++;
  }

  let tagInput = null;
  if (options.tags !== false) {
    addSeparator();
    tagInput = appendTagEditor(pop, state, ensureItem, options.tagPort || null);
    sections++;
  }

  if (options.remove !== false) {
    addSeparator();
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'lib-popup-btn danger';
    remove.textContent = t('library.remove');
    remove.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!state.item) { closeLibPopup(); return; }
      // One removal path for the whole app. This button used to call an older IPC
      // that skipped the trash and the removed-marker entirely, so removing from
      // here lost a downloaded photo's only copy and left a folder photo on screen
      // under a "removed" toast (BUG-007).
      const item = state.item;
      closeLibPopup();
      await removeRecordFromLibrary(localSelectionRecord(item.path, item.type, item.id));
    });
    pop.appendChild(remove);
  }

  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  let left = r.right - pop.offsetWidth;
  if (left < 8) left = 8;
  // BUG-038. SLIDE the window up until it fits, do not flip it to the other side of the
  // card. Flipping is what turned a small height difference into a large one: measured on
  // the owner's profile, a photo with no tags and one with 25 put the red "remove from
  // library" button 264 points apart on screen, because the taller window jumped above
  // the card. Sliding keeps that difference down to the height difference itself.
  let top = r.bottom + 6;
  const lowest = window.innerHeight - 8 - pop.offsetHeight;
  if (top > lowest) top = lowest;
  pop.style.left = `${left}px`;
  pop.style.top = `${Math.max(8, top)}px`;
  armLibPopupDismiss(anchor);
  requestAnimationFrame(() => {
    const first = options.focusTags && tagInput ? tagInput : pop.querySelector('button, input');
    if (first && first.isConnected) first.focus();
  });
}


// One card, same meaning as the multi-select button: stop showing this in Znada.
// Goes through the same path so a photo without a pool record is removable too.
// LIB-018. A single removal needs only Undo, except in a menu that also offers
// "Remove from slot". That menu opts in below; assignment popups and ordinary
// library cards keep the default. Main still owns the same trash/Undo operation.
async function removeRecordFromLibrary(record, { confirm = false } = {}) {
  if (!record) return;
  const item = poolItemForRecord(record);
  const payload = [{ path: (item && item.path) || record.path, id: (item && item.id) || '', type: record.type }];
  if (!payload[0].path && !payload[0].id) return;
  let res;
  try { res = await window.api.libraryRemoveMany(payload, { confirm }); }
  catch { res = null; }
  // Отказ — не ошибка. Человек нажал «Отмена», и всё должно выглядеть так, будто он не
  // нажимал ничего: ни тоста, ни перерисовки, ни снятого выделения.
  if (res && res.cancelled) return;
  if (!res || res.error) { toast(t('library.massDeleteFailed')); return; }
  config = res.config || config;
  const affected = res.affected || 0;
  if (!affected) { toast(t('library.massDeleteFailed')); return; }
  LIB.selection.delete(record.key);
  syncSelectionUI();
  renderLibrary();
  renderPreviews();
  renderHome();
  toastRemoved(affected, res.undo && res.undo.token, res.evicted);
}

// --- Details view (UX1 step C) -------------------------------------------
// Read-only properties sheet for a card. Everything shown is either already in the
// pool item or fetched once per open through `item-details`; the view never writes
// to the library, so it works for transient live-folder cards without materializing
// them. Actions are limited to reveal / copy path / open source page.
let detailsCloseHandler = null;

function detailsLocale() {
  return document.documentElement.lang || undefined;
}

function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '';
  const units = [t('details.unitB'), t('details.unitKb'), t('details.unitMb'), t('details.unitGb')];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  const rounded = unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded.toLocaleString(detailsLocale(), { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${units[unit]}`;
}

function formatDetailsDate(value) {
  const date = new Date(Number(value));
  if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return '';
  try {
    return new Intl.DateTimeFormat(detailsLocale(), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return date.toLocaleString(detailsLocale());
  }
}

// ONL-016. Which sites exist and what they are called is the registry's answer, sent
// once by `internet-status`. A malformed entry is dropped rather than shown, so a bad
// answer costs a missing row and not a broken sheet.
function providerNameMap(list) {
  const out = {};
  for (const entry of Array.isArray(list) ? list : []) {
    const id = entry && typeof entry.id === 'string' ? entry.id : '';
    const name = entry && typeof entry.name === 'string' ? entry.name : '';
    if (id && name) out[id] = name;
  }
  return out;
}

// ONL-016. Rating vocabulary, source-marker spelling and every "does this card have a
// fact worth a row" decision now live in renderer/card-details.js, where they are pure
// and tested. What is left here is the drawing.

// ONL-016. The sheet's picture, fetched the way that card's kind requires. A local file
// goes to the thumbnail helper; an online card either loads straight from the window or
// has to come through main, and the card itself says which — the same single question
// the grid asks when it draws that card, answered by the same field.
async function detailsPreviewUrl(preview) {
  if (!preview) return '';
  if (preview.kind === 'local') {
    const info = await window.api.thumbInfo(preview.path, 360, 360);
    return (info && info.url) || '';
  }
  if (preview.loadsDirectly) return String(preview.item.thumb || '');
  // PERF-008. Раньше здесь ждали, пока главный процесс скачает файл целиком и вернёт его
  // строкой base64. Теперь окно получает адрес и рисует с первых байт; маршрут и все
  // проверки остались прежними, изменилась только форма отдачи.
  return internetThumbUrl(preview.item);
}

// PERF-008. Адрес потокового прокси для миниатюры карточки. Сам модуль один на всё
// приложение и живёт в `src/media-proxy.js`; здесь только выбор поля карточки.
// BUG-046: a site the window loads itself is never asked through the proxy, whoever calls.
function internetThumbUrl(item) {
  if (!item || !item.provider || !item.thumb || item.loadsDirectly) return '';
  return ZnadaMediaProxy.buildUrl({ provider: item.provider, tier: 'thumb', url: String(item.thumb) }) || '';
}

function closeCardDetails() {
  const backdrop = $('#detailsBackdrop');
  if (!backdrop) return;
  if (detailsCloseHandler) {
    document.removeEventListener('keydown', detailsCloseHandler, true);
    detailsCloseHandler = null;
  }
  const restore = backdrop.__restoreFocus;
  backdrop.remove();
  if (restore && restore.isConnected) restore.focus({ preventScroll: true });
}

function detailsRow(label, value, opts = {}) {
  const row = document.createElement('div');
  row.className = 'details-row' + (opts.wide ? ' wide' : '');
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  if (opts.node) dd.appendChild(opts.node);
  else {
    dd.textContent = value;
    if (opts.mono) dd.className = 'mono';
  }
  row.append(dt, dd);
  return row;
}

async function openCardDetails(subject, record = null) {
  closeCardDetails();
  const item = subject && subject.kind === 'local' ? poolItemForRecord(record) : null;
  // ONL-016. WHAT this sheet contains is decided in one pure, tested place; this
  // function only draws it. A local card must still have a file — its half of the sheet
  // IS the file — while an online card has none by definition and is complete without.
  const model = CardDetails.buildDetailsModel(subject, {
    item,
    providerNames: INTERNET.providerNames,
    videoMetadata: subject?.kind === 'internet' && subject.video ? onlineVideoMetadata.forItem(subject.raw) : null,
  });
  if (!model) return;
  if (model.readsDisk && !model.path) return;
  const filePath = model.path;
  const descriptor = CardActions.descriptorFor(subject);

  const backdrop = document.createElement('div');
  backdrop.className = 'lib-modal-backdrop';
  backdrop.id = 'detailsBackdrop';
  backdrop.__restoreFocus = document.activeElement;

  const modal = document.createElement('div');
  modal.className = 'lib-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'detailsTitle');
  modal.tabIndex = -1;

  const head = document.createElement('div');
  head.className = 'lib-modal-head';
  const title = document.createElement('strong');
  title.id = 'detailsTitle';
  title.textContent = model.title;
  title.title = model.title;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'lib-modal-close';
  close.setAttribute('aria-label', t('details.close'));
  close.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  close.addEventListener('click', closeCardDetails);
  head.append(title, close);

  const body = document.createElement('div');
  body.className = 'lib-modal-body';

  const preview = document.createElement('div');
  preview.className = 'details-preview';
  preview.hidden = !model.preview;
  if (model.preview) {
    preview.classList.add('loading');
    preview.setAttribute('aria-busy', 'true');
  }
  body.appendChild(preview);

  const rows = document.createElement('dl');
  rows.className = 'details-rows';
  body.appendChild(rows);

  const foot = document.createElement('div');
  foot.className = 'lib-modal-foot';
  const runAction = async (button, handler, failureKey) => {
    if (button.disabled) return;
    button.disabled = true;
    let ok = false;
    try { ok = (await handler()) !== false; } catch { ok = false; }
    if (!ok && failureKey) toast(t(failureKey));
    if (button.isConnected) button.disabled = false;
  };
  const addAction = (label, handler, failureKey) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pill ghost';
    b.textContent = label;
    b.addEventListener('click', () => runAction(b, handler, failureKey));
    foot.appendChild(b);
    return b;
  };
  // Wire the link and file actions selected by the model.
  const DETAILS_ACTIONS = {
    openFolder: { failureKey: 'details.revealFailed', run: () => window.api.itemReveal(filePath) },
    copyPath: {
      failureKey: 'details.copyFailed',
      run: async () => {
        const ok = await window.api.itemCopyPath(filePath);
        if (ok) toast(t('details.copied'));
        return ok;
      },
    },
    // A local record opens the source stored ON the record; an online card goes through
    // the shared card transfer, which is exactly what its own menu does.
    openSource: model.kind === 'local'
      ? { failureKey: 'details.openFailed', run: () => (item ? window.api.itemOpenSource(item.id) : false) }
      : { run: () => runCardTransfer('openSource', descriptor) },
    copyLink: { run: () => runCardTransfer('copyLink', descriptor) },
  };
  const runDetailsAction = (button, id) => {
    const wired = DETAILS_ACTIONS[id];
    if (wired) runAction(button, wired.run, wired.failureKey);
  };
  for (const action of model.actions) {
    if (!DETAILS_ACTIONS[action.id]) continue;
    addAction(t(action.labelKey), DETAILS_ACTIONS[action.id].run, DETAILS_ACTIONS[action.id].failureKey);
  }
  const cloudId = CardDetails.cloudContentId(subject);
  const initialRows = model.rows.slice();
  const visibleRows = new Set(initialRows.map((row) => row.id));
  if (cloudId && subject.raw.catalogDetails) {
    for (const row of CardDetails.cloudFileRows(subject.raw.catalogDetails)) {
      if (visibleRows.has(row.id)) continue;
      initialRows.push(row);
      visibleRows.add(row.id);
    }
  }
  if (cloudId && window.api.cloudCardDetails) {
    backdrop.dataset.cloudDetails = 'true';
    const status = document.createElement('span');
    status.className = 'details-cloud-status';
    status.setAttribute('role', 'status');
    const button = addAction(t('details.cloudLoad'), async () => {
      status.textContent = t('details.cloudLoading');
      let response;
      try { response = await window.api.cloudCardDetails(cloudId); } catch { /* a failed IPC can be retried */ }
      if (!backdrop.isConnected) return;
      if (!response?.details) {
        status.textContent = t(response?.error === '404' ? 'details.cloudUnavailable'
          : response?.error === '401' || response?.error === '403' ? 'details.cloudAccess' : 'details.cloudFailed');
        return;
      }
      const extraRows = CardDetails.cloudRows(response.details, t).filter((row) => !visibleRows.has(row.id));
      extraRows.forEach(addRow);
      if (foot.contains(document.activeElement) || document.activeElement === document.body) {
        close.focus({ preventScroll: true });
      }
      button.remove();
      status.textContent = extraRows.length ? '' : t('details.cloudEmpty');
      if (extraRows.length) status.remove();
      foot.hidden = !foot.childElementCount;
    });
    foot.appendChild(status);
  }
  // META-001. The sheet is where the user is already looking at the empty author, the
  // missing source and the missing tags, so it is where the button to go and find them
  // belongs. WHICH photos may be looked up is the registry's answer and not a second one
  // written here: asking "is it already in the pool" hid the button for every photo
  // inside a watched folder — precisely the population the action exists for, and the
  // population the card menu one click away already serves. To the owner it looked as if
  // the button vanished for photos without tags, because tags can only live on a pool
  // record, so having tags looked like the rule while pool membership was.
  const lookupSubject = record
    ? CardActions.localSubject({ ...record, removedView: inRemovedView() }, item)
    : null;
  if (lookupSubject && CardActions.actionsFor(lookupSubject,
    { physicalDelete: FEATURES.physicalDelete, only: ['lookupMeta'] }).length) {
    // No failureKey: runAction would toast on a falsy return, and CardMetadata.run
    // answers null when a lookup for this photo is already running. "Could not check"
    // for "already checking" would be a new lie.
    addAction(t('details.lookupMeta'), () => runDetailsLookup(record, () => {
      if (backdrop.isConnected) openCardDetails(subject, record);
    }));
  }

  // An empty bar reads as a broken sheet, so it is not drawn at all.
  foot.hidden = !foot.childElementCount;

  modal.append(head, body, foot);
  backdrop.appendChild(modal);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeCardDetails(); });
  document.body.appendChild(backdrop);

  detailsCloseHandler = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeCardDetails();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusable = Array.from(modal.querySelectorAll(
      'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    )).filter((el) => !el.hidden && el.getClientRects().length);
    if (!focusable.length) {
      e.preventDefault();
      modal.focus({ preventScroll: true });
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
      e.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!e.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
      e.preventDefault();
      first.focus({ preventScroll: true });
    }
  };
  document.addEventListener('keydown', detailsCloseHandler, true);
  requestAnimationFrame(() => close.focus({ preventScroll: true }));

  // Every row the model asked for, drawn. An online card's rows are complete the moment
  // the sheet opens. Only a local card has `pending` rows, because only a local
  // card has a disk to read.
  const unknown = t('details.unknown');
  const pendingRows = {};
  function addRow(row) {
    const label = t(row.labelKey);
    if (row.kind === 'pending') {
      const node = detailsRow(label, unknown);
      pendingRows[row.fill] = node;
      rows.appendChild(node);
      return;
    }
    if (row.kind === 'link') {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'details-link';
      link.textContent = row.value;
      link.addEventListener('click', () => runDetailsAction(link, row.action));
      rows.appendChild(detailsRow(label, '', { node: link, wide: row.wide }));
      return;
    }
    if (row.kind === 'tags') {
      const chips = document.createElement('div');
      chips.className = 'details-tags';
      for (const tag of row.values) {
        // META-005. The chip copies this tag and nothing else: no search, no edit.
        // A button is what the keyboard already knows how to press (Enter and Space).
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'details-tag';
        chip.textContent = tag;
        chip.setAttribute('aria-label', t('details.copyTag', { tag }));
        chip.addEventListener('click', (event) => {
          event.stopPropagation();
          copyDetailsTag(chip, tag);
        });
        chips.appendChild(chip);
      }
      if (row.hidden > 0) {
        const more = document.createElement('span');
        more.className = 'details-tag more';
        more.textContent = t('library.moreTags', { n: row.hidden });
        chips.appendChild(more);
      }
      rows.appendChild(detailsRow(label, '', { node: chips, wide: true }));
      return;
    }
    // META-001. The content rating is SHOWN and nothing more: Znada never hides, filters
    // or reorders a photo because a catalogue put a label on it. It says where the
    // picture came from; it is not permission to act on the user's library.
    let value = '';
    if (row.kind === 'i18n') value = t(row.valueKey);
    else if (row.kind === 'bytes') value = formatFileSize(row.value);
    else if (row.kind === 'duration') value = window.MotionBadge.formatDuration(row.value);
    else if (row.kind === 'date') value = formatDetailsDate(row.value);
    else if (row.kind === 'motion') value = window.MotionBadge.describe(t, { format: row.format, frames: 0 });
    else value = row.value;
    const node = detailsRow(label, value, { mono: row.kind === 'mono', wide: row.wide });
    // BUG-035. A local picture is known to move only once its bytes are read (below).
    if (row.id === 'type') pendingRows.type = node;
    rows.appendChild(node);
  }
  initialRows.forEach(addRow);

  if (model.preview) {
    const finishPreview = () => {
      preview.setAttribute('aria-busy', 'false');
      preview.classList.remove('loading');
    };
    detailsPreviewUrl(model.preview).then((url) => {
      if (!backdrop.isConnected) return;
      if (!url) {
        finishPreview();
        return;
      }
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.addEventListener('load', finishPreview, { once: true });
      img.addEventListener('error', finishPreview, { once: true });
      img.src = url;
      preview.appendChild(img);
    }).catch(() => {
      if (!backdrop.isConnected) return;
      finishPreview();
    });
  }

  // Only a local card has anything left to learn; an online sheet is already finished.
  if (!model.readsDisk) return;
  try {
    const meta = await window.api.itemDetails(filePath);
    if (!backdrop.isConnected) return;
    const fill = (name, text) => {
      const node = pendingRows[name];
      if (node && text) node.querySelector('dd').textContent = text;
    };
    if (!meta || !meta.exists) {
      fill('modified', t('details.missing'));
      return;
    }
    if (meta.width > 0 && meta.height > 0) {
      fill('resolution', CardDetails.resolutionText(meta.width, meta.height));
    }
    const moving = window.MotionBadge.fromLocal(meta.motion);
    if (moving) fill('type', window.MotionBadge.describe(t, moving));
    // MEDIA-002. A video's length, or no row at all when Windows could not say.
    if (pendingRows.duration) {
      const length = meta.video ? window.MotionBadge.formatDuration(meta.video.durationMs) : '';
      if (length) fill('duration', length);
      else pendingRows.duration.remove();
    }
    fill('size', formatFileSize(meta.size));
    fill('modified', formatDetailsDate(meta.modifiedAt));
  } catch { /* metadata is optional; the sheet stays usable without it */ }
}

// META-005. The chip keeps its text. A failed write says so; a second click copies again.
// The button is not disabled: disabling the focused control would drop the keyboard
// out of the sheet.
function copyDetailsTag(chip, tag) {
  Promise.resolve(window.api.detailsCopyTag(tag)).then((ok) => {
    if (!chip.isConnected) return;
    toast(t(ok ? 'details.tagCopied' : 'details.tagCopyFailed'));
  }).catch(() => {
    if (chip.isConnected) toast(t('details.tagCopyFailed'));
  });
}

// ONL-009. One menu for every card in this window, and the same one the fullscreen
// viewer draws. The split is deliberate and the owner asked for it explicitly:
//   WHICH actions apply  → renderer/card-actions.js (pure, tested)
//   HOW a menu behaves   → renderer/card-menu.js (shared with the viewer)
//   WHAT an action means → here, where the rest of this window's machinery lives.
// Adding an action later means one registry entry plus one handler, not a fourth menu.

// Everything that needs the actual picture goes through main's single "get the file"
// path, and what each action MEANS lives in card-transfer.js so the viewer runs the
// same code. This window only supplies its bridge and its way of speaking.
function runCardTransfer(action, descriptor) {
  if (!descriptor) return Promise.resolve();
  return CardTransfer.run(action, {
    bridge: window.api,
    descriptor,
    t,
    notify: ({ message, actionLabel, onAction }) => {
      if (!message) return;
      if (actionLabel && onAction) toastAction(message, actionLabel, onAction);
      else toast(message);
    },
    // The owner's decision: an export is an export, so nothing was added to the
    // library. Offering it as one explicit click keeps that honest and still handy.
    onAddToLibrary: () => addCardToLibrary(descriptor),
  });
}

// The one place an online card becomes a library record, whichever menu asked for it.
// META-001. Ask an online catalogue about one photo the user already has. The whole
// operation, including which ending deserves which words, lives in card-metadata.js so
// that the viewer performs the identical action rather than a similar one.
function runMetadataLookup(id, opts) {
  const options = opts || {};
  const item = config && config.library ? config.library[id] : null;
  const visual = typeof options.visual === 'boolean'
    ? options.visual
    : !(item && window.MediaKind && window.MediaKind.isVideoPath(item.path));
  return CardMetadata.run({
    bridge: window.api,
    id,
    t,
    notify: (message) => { if (message) toast(message); },
    onBusy: options.onBusy,
    onApplied: options.onApplied,
    visual,
  });
}

// META-001 from the details sheet. The record is made only now, when the user has
// actually asked — the same moment "change tags" makes one, and exactly what the card
// menu does at `lookupMeta` below. Deliberately OUTSIDE openCardDetails: merely OPENING
// the sheet must still write nothing to the pool, and test/item-details-integration
// proves that by scanning that function's body for this very call.
async function runDetailsLookup(record, redraw) {
  const item = await ensurePoolItemForRecord(record);
  if (!item) { toast(t('card.lookupFailed')); return false; }
  const res = await runMetadataLookup(item.id, {
    onApplied: async () => {
      // Ask for the config the lookup just wrote instead of waiting on the broadcast.
      // savePoolOnly -> broadcastConfig is COALESCED (leading edge, 120 ms), and the
      // materialize immediately above stamps that window — so the arrival order this
      // redraw would otherwise depend on is not guaranteed, and a redraw that lost the
      // race would say "added N tags" over a sheet showing none.
      try { config = await window.api.getConfig(); } catch { /* keep what we have */ }
      if (typeof redraw === 'function') redraw();
    },
  });
  return !!res;
}

// The card menu's "Add" and the download behind its "Assign". The same tracked add as
// the "+" on the card (DESIGN-008), so a picture already on its way is not fetched twice.
async function addCardToLibrary(descriptor) {
  if (!descriptor || descriptor.kind === 'local') return null;
  return addOnlineItem(descriptor.kind, descriptor.item, () => (descriptor.kind === 'cloud'
    ? window.api.cloudAdd(descriptor.item)
    : downloadInternetCard(descriptor.item, INTERNET.q)));
}

function openCardMenu(subject, card, point = null) {
  if (!subject) return;
  closeLibPopup();
  const descriptor = CardActions.descriptorFor(subject);
  const groups = CardActions.menuGroupsFor(subject, { physicalDelete: FEATURES.physicalDelete });
  if (!groups.length) return;

  // Local actions still speak the record/pool-item language the rest of this file
  // uses; resolving it once here keeps the handlers below thin.
  const record = subject.kind === 'local'
    ? localSelectionRecord(subject.path, subject.type, subject.id) : null;
  const current = record ? poolItemForRecord(record) : null;

  const handlers = {
    open: () => enterFolder(subject.path, baseName(subject.path)),
    assign: () => {
      if (subject.kind === 'local') {
        openAssignMenu(current, card, () => ensurePoolItemForRecord(record), {
          assign: true, tags: false, remove: false, assignmentRecord: record,
        });
        return;
      }
      // LIB-031. The user already has this picture — downloaded earlier, or the same
      // file in one of their folders. It is that photo, so it is assigned like one: from
      // the file on their disk, with no download.
      if (subject.inLibrary && subject.path) {
        const own = localSelectionRecord(subject.path, 'image', subject.id || null);
        openAssignMenu(poolItemForRecord(own), card, () => ensurePoolItemForRecord(own), {
          assign: true, tags: false, remove: false, assignmentRecord: own,
        });
        return;
      }
      // An online picture has to be downloaded before a monitor can show it. The
      // assign menu already takes a "produce the pool item" callback and only calls
      // it once the user commits to a monitor, so the download happens then and not
      // merely because the menu was opened.
      openAssignMenu(null, card, async () => {
        const id = await addCardToLibrary(descriptor);
        return id && config.library ? config.library[id] : null;
      }, { assign: true, tags: false, remove: false, pending: 'card.downloading' });
    },
    favorite: () => subject.kind === 'local' ? toggleFavoriteForRecord(record, card)
      : toggleOnlineFavorite(subject.kind, subject.raw),
    tags: () => openCardTags(subject, current, record, card),
    details: () => openCardDetails(subject, record),
    // The record is made only now, when the user has actually asked — the same moment
    // "change tags" makes one.
    lookupMeta: async () => {
      const item = await ensurePoolItemForRecord(record);
      if (item) runMetadataLookup(item.id);
      else toast(t('card.lookupFailed'));
    },
    add: () => addCardToLibrary(descriptor),
    // DESIGN-004. Takes the picture out of one monitor-and-theme spot; the library keeps
    // it. The same call the × on the tile makes, so the two cannot drift apart.
    removeFromSlot: () => (subject.slot
      ? takeOutOfSlot(subject.slot.theme, subject.slot)
      : undefined),
    remove: () => (subject.kind === 'local'
      ? removeRecordFromLibrary(record, {
        // Check the actions actually drawn, including on the large preview: a
        // folder's current photo can have no removable placement of its own.
        confirm: groups.some((group) => group.some((action) => action.id === 'removeFromSlot')),
      })
      // LIB-031. A photo found in the user's folder has a path and maybe no record yet;
      // the removal line takes either, as it does for the same photo in the Library.
      : removeOnlineFromLibrary({ id: subject.id, path: subject.path, type: 'image' })),
    restore: () => restorePaths([subject.path]),
    deleteForever: () => deleteForever([subject.path]),
    saveAs: () => runCardTransfer('saveAs', descriptor),
    copyFile: () => runCardTransfer('copyFile', descriptor),
    copyLink: () => runCardTransfer('copyLink', descriptor),
    openSource: () => runCardTransfer('openSource', descriptor),
  };

  CardMenu.openMenu({
    groups,
    point,
    anchor: card,
    ariaLabel: t('library.cardActions'),
    // The star reads "add" or "remove" depending on the photo, so the label is asked
    // for at draw time rather than baked into the registry.
    labelFor: (action) => (action.id === 'favorite' && (subject.favorite || (current && current.favorite))
      ? t('library.favoriteRemove') : t(action.labelKey)),
    onPick: (action) => {
      const run = handlers[action.id];
      if (run) run();
    },
  });
}

function bindLocalCardContextMenu(card, record) {
  CardMenu.bind(card, (point) => {
    const source = card.__selectionRecord || record;
    const current = poolItemForRecord(source);
    const fresh = current ? localSelectionRecord(current.path, current.type, current.id) : source;
    // A removed photo is not part of the library, so the menu must not offer to
    // assign or tag it — that would quietly revive it through a side door.
    openCardMenu(CardActions.localSubject({ ...fresh, removedView: inRemovedView() }, current), card, point);
  }, () => librarySelectionBatchPending());
}

// `kind` is 'internet' or 'cloud' — they are NOT interchangeable: a catalogue card has
// no source page and only a short-lived signed link, so it must never be offered the
// two link actions: there is no page, and the link it does have expires.
function bindOnlineCardContextMenu(card, kind, item) {
  CardMenu.bind(card, async (point) => {
    const pooled = OnlineAdd.pooledItem((config && config.library) || {}, kind, item, ONLINE_HAVE);
    const subject = kind === 'cloud'
      ? CardActions.cloudSubject(item, pooled)
      : CardActions.internetSubject(item, pooled);
    try { subject.favorite = (await window.api.favoriteState({ kind, item })).on; } catch { return; }
    if (!card.isConnected) return;
    openCardMenu(subject, card, point);
  });
}

// ---------------------------------------------------------------------------
// Smart Panel
// ---------------------------------------------------------------------------
let currentSmartTipIndex = -1;

function showSmartTip() {
  const tips = tPath(I18N.dict, 'smart.tips') || tPath(I18N.fallback, 'smart.tips') || [];
  if (!tips || !tips.length) return;
  const panel = $('#smartPanel');
  if (!panel) return;
  panel.className = 'smart-panel';
  $('#spIcon').innerHTML = PANEL_ICON_SVG.tip;
  $('#spTitle').hidden = true; // No title for tips, looks cleaner
  $('#spText').textContent = tips[currentSmartTipIndex % tips.length];
  $('#btnSpAction').hidden = true;
  panel.hidden = false;
  
  panel.style.animation = 'none';
  panel.offsetHeight; // trigger reflow
  panel.style.animation = 'fadeSlideIn 0.3s ease';
}

// Smart panel = an "update ready" notice (if one is downloaded) or a random tip of the day.
async function renderSmartPanel() {
  const panel = $('#smartPanel');
  if (!panel) return;

  // update ready → "restart to update" with an action button
  const up = await window.api.getUpdateState();
  if (up && up.state === 'ready') {
    panel.className = 'smart-panel update';
    $('#spIcon').innerHTML = PANEL_ICON_SVG.update;
    $('#spTitle').hidden = false;
    $('#spTitle').textContent = t('smart.updateTitle');
    $('#spText').textContent = t('smart.updateText');
    const btn = $('#btnSpAction');
    btn.textContent = t('smart.updateBtn');
    btn.className = 'pill suggested';
    btn.hidden = false;
    btn.onclick = () => window.api.installUpdate();
    panel.hidden = false;
    return;
  }

  // otherwise → tip of the day (random, picked once per session)
  const tips = tPath(I18N.dict, 'smart.tips') || tPath(I18N.fallback, 'smart.tips') || [];
  if (tips && tips.length) {
    if (currentSmartTipIndex === -1) currentSmartTipIndex = Math.floor(Math.random() * tips.length);
    showSmartTip();
  }
}

function initSmartPanel() {
  window.api.onUpdate(() => renderSmartPanel());
  renderSmartPanel();
}

function setLibrarySidebarCollapsed(collapsed, { persist = false, animate = false } = {}) {
  const value = !!collapsed;
  const view = $('#viewLibrary');
  const changed = view && view.classList.contains('sidebar-collapsed') !== value;
  const candidate = changed ? activeLibraryGrid() : null;
  const grid = candidate && candidate.isConnected && candidate.offsetParent !== null ? candidate : null;
  // A sidebar changes available width without a window resize event. Preserve the
  // old card anchor BEFORE CSS can wrap rows, then use the existing resize lifecycle.
  if (grid) beginLibraryResizeAnchor(grid);
  // Only the button animates; a restored preference is simply there at start-up.
  if (!(animate && changed && startRailAnimation(view, value))) {
    view?.classList.toggle('sidebar-collapsed', value);
  }
  if (grid) {
    layoutLibGrid(grid);
    scheduleLibraryResizeFinish(grid);
  }
  const toggle = $('#libSidebarToggle');
  if (toggle) {
    const label = value ? t('library.expandSidebar') : t('library.collapseSidebar');
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-expanded', String(!value));
    toggle.dataset.i18nTitle = value ? 'library.expandSidebar' : 'library.collapseSidebar';
  }
  if (!persist || !config || config.librarySidebarCollapsed === value) return;
  config.librarySidebarCollapsed = value;
  // Persist only the preference; keep the current feed and search untouched.
  Promise.resolve(window.api.setConfig({ librarySidebarCollapsed: value })).catch(() => {});
}

// DESIGN-009. How long the panel takes to narrow or widen: long enough to see where the
// labels went, too short to wait for. The same value is the CSS `--rail-motion`.
const RAIL_ANIMATION_MS = 200;
let railAnimationTimer = null;

// DESIGN-009. The panel moves instead of jumping, and the gallery beside it is NOT
// re-packed on every frame: the main column takes its final width at once (one layout,
// through the usual resize lifecycle) and simply rides along with the panel's edge;
// `overflow-x: clip` hides what is briefly past the right edge. Returns false when it
// does not animate (reduced motion asked, the view not laid out, the narrow layout where
// the panel is a strip on top) and the caller switches instantly, as before.
function startRailAnimation(view, collapsed) {
  const lib = view && typeof view.querySelector === 'function' ? view.querySelector('.lib') : null;
  const main = lib ? lib.querySelector('.lib-main') : null;
  if (!main || typeof window.matchMedia !== 'function') return false;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  const box = lib.getBoundingClientRect();
  const libStyle = getComputedStyle(lib);
  if (!(box.width > 0) || libStyle.flexDirection !== 'row') return false;
  clearTimeout(railAnimationTimer);
  view.classList.add('rail-animating');
  view.classList.toggle('sidebar-collapsed', collapsed);
  const rail = parseFloat(getComputedStyle(view).getPropertyValue('--rail-width'));
  const gap = parseFloat(libStyle.columnGap) || 0;
  if (rail > 0) main.style.flex = `0 0 ${Math.max(0, box.width - gap - rail)}px`;
  railAnimationTimer = setTimeout(() => {
    railAnimationTimer = null;
    main.style.flex = '';
    view.classList.remove('rail-animating');
  }, RAIL_ANIMATION_MS + 40);
  return true;
}

function initLibQueryPicker() {
  LIB.tagMenu = '';
  const search = $('#libSearch');
  const panel = $('#libTagsPanel');
  const group = $('#libActiveTags');
  if (!search || !panel || !group) return;
  const applySearch = () => {
    if (LIB.q === search.value) return;
    LIB.q = search.value;
    LIB.tagMenu = 'suggest';
    closeLibPopup();
    clearSelection();
    syncSelectionUI();
    renderLibrary();
  };
  search.addEventListener('input', applySearch);
  search.addEventListener('search', applySearch);
  search.addEventListener('focus', () => {
    if (LIB.skipQueryFocus) return;
    LIB.tagMenu = 'suggest';
    renderLibRailTags();
  });
  search.addEventListener('click', () => {
    LIB.tagMenu = 'suggest';
    renderLibRailTags();
  });
  search.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && LIB.tagMenu) {
      event.preventDefault(); event.stopPropagation(); closeLibTagPicker(true); return;
    }
    // Text search is live. Enter confirms that text, never an unchosen suggestion:
    // a filename may match even when the first offered exact tag would exclude it.
    if (event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation();
      applySearch(); closeLibTagPicker(true); return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (LIB.tagMenu !== 'suggest') { LIB.tagMenu = 'suggest'; renderLibRailTags(); }
    const buttons = Array.from($('#libTags').children);
    if (panel.hidden || !buttons.length) return;
    event.preventDefault();
    buttons[event.key === 'ArrowDown' ? 0 : buttons.length - 1].focus();
  });
  panel.addEventListener('keydown', (event) => {
    const button = event.target.closest('button[data-tag]');
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); closeLibTagPicker(true); return;
    }
    if (!button) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const buttons = Array.from($('#libTags').children);
      const next = buttons.indexOf(button) + (event.key === 'ArrowDown' ? 1 : -1);
      event.preventDefault();
      if (next < 0) search.focus();
      else buttons[Math.min(next, buttons.length - 1)].focus();
    } else if ((event.key === 'Enter' || event.key === ' ') && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      // Chromium's synthesized button click does not reliably retain modifiers.
      event.preventDefault();
      if (LIB.tagMenu === 'suggest') chooseLibTagSuggestion(button.dataset.tag);
      else openLibraryTagOrTop(button.dataset.tag, event);
    }
  });
  group.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-tag]');
    if (!button) return;
    event.stopPropagation();
    const index = LIB.tags.indexOf(button.dataset.tag);
    const focused = document.activeElement === button;
    setLibraryTag(button.dataset.tag, 'remove');
    if (focused) {
      const remaining = Array.from(group.children);
      (remaining[Math.min(index, remaining.length - 1)] || search).focus();
    }
  });
  $('#libQueryClear')?.addEventListener('click', () => {
    LIB.q = ''; LIB.tags = []; LIB.tagMenu = '';
    closeLibPopup(); clearSelection(); syncSelectionUI();
    renderLibrary(); focusLibQuery();
  });
  $('#libQueryBox')?.addEventListener('click', (event) => {
    if (!event.target.closest('button') && event.target !== search) search.focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('#libQueryBox, #libTagsPanel')) closeLibTagPicker();
  });
  window.addEventListener('resize', positionLibTagPicker);
}

function initLibrary() {
  initLibraryAccountPopover();
  refreshLibraryAccount();
  // Tags live by the search now; delegate at the common Library root.
  const rail = document.querySelector('#viewLibrary');
  if (rail) rail.addEventListener('click', (e) => {
    const btn = e.target.closest('.lib-railbtn');
    if (!btn) return;
    if (btn.dataset.tag !== undefined) {
      if (btn.closest('#libActiveTags')) return;
      if (LIB.tagMenu === 'suggest') chooseLibTagSuggestion(btn.dataset.tag);
      else openLibraryTagOrTop(btn.dataset.tag, e);
      return;
    }
    openLibrarySectionOrTop(btn.dataset.filter);
  });
  $('#libSidebarToggle')?.addEventListener('click', () => {
    setLibrarySidebarCollapsed(!config.librarySidebarCollapsed, { persist: true, animate: true });
  });

  // Click on empty space in library clears selection
  const libView = $('#viewLibrary');
  if (libView) libView.addEventListener('click', (e) => {
    if (LIB.selection.size === 0) return;
    if (e.target.closest('.lib-card') || e.target.closest('.lib-popup') || e.target.closest('.lib-selection-bar') || e.target.closest('button') || e.target.closest('input') || e.target.closest('select')) return;
    clearSelection();
    syncSelectionUI();
  });

  let lastLibraryMouseBackAt = 0;
  function onLibraryMouseBack(e) {
    if (e.button !== 3 || activePage !== 'library' || !LIB.folderPath) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'mousedown') return;
    const now = Date.now();
    if (now - lastLibraryMouseBackAt < 120) return;
    lastLibraryMouseBackAt = now;
    closeLibPopup();
    clearSelection();
    syncSelectionUI();
    navigateFolderBack();
  }
  document.addEventListener('mousedown', onLibraryMouseBack, true);
  document.addEventListener('mouseup', onLibraryMouseBack, true);
  document.addEventListener('auxclick', onLibraryMouseBack, true);

  // Escape key clears selection
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('#libPopup')) {
      closeLibPopup({ restoreFocus: true });
      return;
    }
    if (LIB.selection.size > 0 && !librarySelectionBatchPending()) {
      clearSelection();
      syncSelectionUI();
    }
  });

  // Selection bar buttons
  const selClear = $('#libSelClear');
  if (selClear) selClear.addEventListener('click', () => {
    if (librarySelectionBatchPending()) return;
    clearSelection();
    syncSelectionUI();
  });
  const selPurge = $('#libSelPurge');
  if (selPurge) selPurge.addEventListener('click', async () => {
    if (librarySelectionBatchPending()) return;
    // Folders are out of scope for deleting from disk — erasing a tree is a different
    // question. The context menu already skips them; a mixed selection would
    // otherwise leave the folder silently selected and untouched.
    await deleteForever(LIB.selection.values().filter((r) => r.type !== 'folder').map((r) => r.path));
  });
  const selAssign = $('#libSelAssign');
  if (selAssign) selAssign.addEventListener('click', () => openMassAssignMenu(selAssign));
  const selDelete = $('#libSelDelete');
  if (selDelete) selDelete.addEventListener('click', async () => {
    if (librarySelectionBatchPending()) return;
    const selected = LIB.selection.values();
    if (!selected.length) return;
    if (inRemovedView()) { await restorePaths(selected.map((r) => r.path)); return; }
    // Send what every card actually has: its path, plus a pool id when there is one.
    // Main decides per photo whether that means dropping a record, marking it removed
    // in the folder index, or both — the user just asked for it to go away.
    const records = selected.map((record) => {
      const item = poolItemForRecord(record, LIB.poolBySelectionKey);
      return { path: (item && item.path) || record.path, id: (item && item.id) || '', type: record.type };
    }).filter((r) => r.path || r.id);
    if (!records.length) { syncSelectionUI(); return; }
    libraryBatchRemovePending = true;
    syncSelectionUI();
    try {
      let res;
      // LIB-020: ask about the selected cards, including folders, before main removes them.
      try { res = await window.api.libraryRemoveMany(records, { confirm: selected.length >= 2 }); }
      catch { res = { config, removed: 0, error: 'remove_failed' }; }
      config = (res && res.config) || config;
      if (res && res.cancelled) return;
      if (!res || res.error) {
        toast(t('library.massDeleteFailed'));
        return;
      }
      // Report what main actually did, not what we asked for. A card can be on
      // screen before it reaches the folder index (fresh file, or a partial scan),
      // and then nothing was removed — saying "removed" would be a lie about a
      // destructive action, and the card stays visible after the re-render.
      // `affected` counts CARDS: summing main's internal row counts said "2" for a
      // single photo that was both a library record and a file in a watched folder.
      const affected = res.affected || 0;
      if (!affected) { toast(t('library.massDeleteFailed')); return; }
      removeSelectionSnapshot(selected);
      syncSelectionUI();
      renderLibrary();
      renderPreviews();
      renderHome();
      toastRemoved(affected, res.undo && res.undo.token, res.evicted);
    } finally {
      libraryBatchRemovePending = false;
      syncSelectionUI();
    }
  });
  const sortEl = $('#libSort');
  if (sortEl) {
    LIB.sort = config.librarySort || 'added';
    sortEl.value = LIB.sort;
    sortEl.addEventListener('change', async () => {
      LIB.sort = sortEl.value;
      if (LIB.sort === 'shuffle') LIB.shuffleRank = {}; // новый случайный порядок при каждом выборе
      // Note: size sort no longer pre-loads sizes synchronously here (that froze the app
      // on first click). renderLibrary paints now; missing sizes load in the background
      // and trigger one re-sort (see scheduleSizeReorder).
      config = await window.api.setConfig({ librarySort: LIB.sort });
      renderLibrary();
    });
  }
  initLibQueryPicker();
  const refreshBtn = $('#libRefresh');
  if (refreshBtn) refreshBtn.addEventListener('click', async () => {
    if (refreshBtn.classList.contains('spinning')) return;
    refreshBtn.classList.add('spinning');
    try {
      const res = await window.api.libraryRefresh();
      if (res && res.config) config = res.config;
      invalidateFolderCards();
      renderLibrary();
      renderPreviews();
      renderHome();
    } finally {
      setTimeout(() => refreshBtn.classList.remove('spinning'), 600);
    }
  });
  const addP = $('#libAddPhotos');
  if (addP) addP.addEventListener('click', async () => {
    const res = await window.api.libraryAddImages();
    config = (res && res.config) || config;
    renderLibrary();
    if (res && res.added > 0) toast(t('toast.photosAdded', { n: res.added }));
  });
  const addF = $('#libAddFolder');
  if (addF) addF.addEventListener('click', async () => {
    const res = await window.api.libraryAddFolder();
    config = (res && res.config) || config;
    renderLibrary();
    if (res && res.added > 0) toast(t('toast.folderAdded'));
  });
  const recoverCopies = $('#libRecoverCopies');
  if (recoverCopies) recoverCopies.addEventListener('click', async () => {
    recoverCopies.disabled = true;
    try {
      const res = await window.api.libraryAddImages(true);
      config = res?.config || config;
      if (res?.added) renderLibrary();
      if (res?.error === 'media_root_unavailable') toast(t('library.recoverStorageUnavailable'));
      else if (res?.error === 'recovery_save_failed') toast(t('library.recoverSaveFailed'));
      else if (res?.error) toast(t('library.recoverFailed'));
      else if (res?.added) toast(t('library.recoveredFiles', { n: res.added }));
    } catch { toast(t('library.recoverFailed')); }
    finally { recoverCopies.disabled = false; }
  });

  // One listener set for the lifetime of the window; renders only update the rows.
  $('#onlineSourceOptions')?.addEventListener('change', (event) => {
    const id = event.target.dataset.provider;
    if (id) toggleOnlineSource(id);
  });
  watchRailSectionHeads();

  $('#libFavoriteLocal')?.addEventListener('click', () => selectLibrarySection('favorite'));
  $('#libFavoriteCloud')?.addEventListener('click', () => selectLibrarySection('favorite', 'cloud'));

  // Unified online search. The wh* DOM ids are retained for compatibility.
  const whSearchBtn = $('#whSearch');
  if (whSearchBtn) whSearchBtn.addEventListener('click', () => { hideOnlineTagSuggest(); doOnlineSearch(true); });
  const whQ = $('#whQuery');
  const whSuggest = $('#whSuggest');
  if (whSuggest) whSuggest.addEventListener('mousedown', (e) => e.preventDefault());
  if (whQ) {
    whQ.addEventListener('input', scheduleOnlineTagSuggest);
    whQ.addEventListener('focus', scheduleOnlineTagSuggest);
    whQ.addEventListener('blur', () => setTimeout(hideOnlineTagSuggest, 120));
    whQ.addEventListener('keydown', (e) => {
      if (handleOnlineTagSuggestKeydown(e)) return;
      if (e.key === 'Enter') {
        hideOnlineTagSuggest();
        doOnlineSearch(true);
      }
    });
  }
  const whSortEl = $('#whSort');
  if (whSortEl) whSortEl.addEventListener('change', () => {
    INTERNET.sort = whSortEl.value;
    // Changing the ordering with nothing typed is itself a request, so honour it —
    // for this visit only.
    const qEl = $('#whQuery');
    INTERNET.sortTouched = OnlineBrowse.sortTouchedAfterChange(qEl && qEl.value, INTERNET.sortTouched);
    persistOnlineParams();
    if (ONLINE.loaded) doOnlineSearch(true);
  });
  // ONL-010. Switch, mode, and — in manual mode — the list of screen sizes to accept.
  // DESIGN-002: these, the content purity and the sources now live in one "Filters"
  // menu, with quick buttons for them under the search.
  bindSizeFilterControls();
  initOnlineFilterMenu();
  initLibraryFilterMenu();

  document.querySelectorAll('.wh-purity-cb').forEach(cb => {
    cb.addEventListener('change', () => {
      const p = cb.dataset.purity;
      if (p === 'nsfw' && !INTERNET.nsfwAvailable) {
        cb.checked = false;
        toast(t('online.nsfwNeedsKey'));
        return;
      }
      INTERNET.purity[p] = cb.checked;
      // Don't allow unchecking the last category — keep at least one purity on.
      if (!INTERNET.purity.sfw && !INTERNET.purity.sketchy && !INTERNET.purity.nsfw) {
        cb.checked = true;
        INTERNET.purity[p] = true;
        return;
      }
      contentBlur.reset();
      renderOnlineQuickFilters();
      persistOnlineParams();
      if (ONLINE.loaded) doOnlineSearch(true);
    });
  });
  const whMoreBtn = $('#whMore');
  if (whMoreBtn) whMoreBtn.addEventListener('click', loadMoreOnline);
  // ONL-003. Reaching the end of the feed asks for the next page by itself.
  setupOnlineAutoLoad();

  initLibraryDragDrop();
}

function initLibraryDragDrop() {
  const view = $('#viewLibrary');
  const grid = $('#libGrid');
  if (!view || !grid) return;
  let dc = 0;
  ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((ev) => {
    view.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); }, false);
  });
  // The empty-library card is a SIBLING of the grid, so with nothing in the library the
  // grid has no height and its outline collapsed into a hairline strip floating above the
  // card the user is actually aiming at. Both get the class; the stylesheet decides which
  // one is visible, because only it knows the grid is empty.
  const empty = $('#libEmpty');
  const setDragOver = (on) => {
    grid.classList.toggle('drag-over', on);
    if (empty) empty.classList.toggle('drag-over', on);
  };
  view.addEventListener('dragenter', () => { dc++; setDragOver(true); });
  view.addEventListener('dragover', (e) => { e.dataTransfer.dropEffect = 'copy'; });
  view.addEventListener('dragleave', () => { dc--; if (dc <= 0) { dc = 0; setDragOver(false); } });
  view.addEventListener('drop', async (e) => {
    dc = 0;
    setDragOver(false);
    const files = e.dataTransfer.files;
    if (!files || !files.length) return;
    const paths = [];
    for (let i = 0; i < files.length; i++) {
      try { const p = window.api.getPathForFile(files[i]); if (p) paths.push(p); }
      catch (err) { console.error('lib drop path:', err); }
    }
    if (!paths.length) return;
    const res = await window.api.libraryAddPaths(paths);
    config = (res && res.config) || config;
    renderLibrary();
    if (res && res.added > 0) toast(t('toast.photosAdded', { n: res.added }));
  });
}

// ---- External online providers ----
// ONL-010. The user's own answer to "only show me what would fit my screen".
//
// `auto` needs nothing typed: the targets are the monitors that exist, so plugging in a
// second screen changes what the feed shows without anybody editing a list. `manual` is
// for the case automatic cannot cover — wanting wallpapers for a screen you do not have
// in front of you right now.
function sizeFilterState() {
  const raw = (config && config.onlineSizeFilter) || {};
  return SizeFilter.normalizeFilter(raw);
}

function renderSizeFilterControls() {
  const on = $('#whSizeOn');
  const modeWrap = $('#whSizeModeWrap');
  const mode = $('#whSizeMode');
  const targets = $('#whSizeTargets');
  const note = $('#whSizeNote');
  if (!on) return;
  const state = sizeFilterState();
  on.checked = state.enabled;
  if (modeWrap) modeWrap.hidden = !state.enabled;
  if (mode) mode.value = state.mode;
  if (targets) {
    targets.hidden = !state.enabled || state.mode !== 'manual';
    if (document.activeElement !== targets) targets.value = SizeFilter.formatTargets(state.targets);
  }
  if (note) {
    // Say what is actually being asked for. In automatic mode that is the monitors, and
    // naming them is the difference between a switch you trust and one you guess at.
    const list = SizeFilter.effectiveTargets(state, monitorList);
    note.textContent = state.enabled && list.length
      ? SizeFilter.formatTargets(list)
      : (state.enabled ? t('online.sizeNoTargets') : '');
  }
  renderOnlineQuickFilters();
}

async function saveSizeFilter(patch) {
  const next = SizeFilter.normalizeFilter({ ...sizeFilterState(), ...patch });
  config = await window.api.setConfig({ onlineSizeFilter: next });
  renderSizeFilterControls();
  // The feed already on screen was chosen under the old rule, so it has to be asked for
  // again — this is the user's setting, and it applies to a search exactly as it applies
  // to the front page.
  if (LIB.filter === 'online' && ONLINE.view === 'search') doOnlineSearch(true);
}

function bindSizeFilterControls() {
  const on = $('#whSizeOn');
  const mode = $('#whSizeMode');
  const targets = $('#whSizeTargets');
  if (on) on.addEventListener('change', () => saveSizeFilter({ enabled: on.checked }));
  if (mode) mode.addEventListener('change', () => saveSizeFilter({ mode: mode.value }));
  if (targets) {
    // On commit rather than on every keystroke: a half-typed "384" is a target too, and
    // re-running the search for it would be a request per character.
    const commit = () => saveSizeFilter({ targets: SizeFilter.parseTargets(targets.value) });
    targets.addEventListener('change', commit);
    targets.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); });
  }
  renderSizeFilterControls();
}

function updatePurityToggle() {
  document.querySelectorAll('.wh-purity-cb').forEach(cb => {
    const p = cb.dataset.purity;
    cb.checked = !!INTERNET.purity[p];
    if (p === 'nsfw') {
      cb.disabled = !INTERNET.nsfwAvailable;
      const lbl = $('#lblPurityNsfw');
      if (lbl) {
        lbl.style.opacity = INTERNET.nsfwAvailable ? '1' : '0.5';
        lbl.title = INTERNET.nsfwAvailable ? '' : t('online.nsfwNeedsKey');
      }
    }
  });
  renderOnlineQuickFilters();
}

// ---- DESIGN-002: quick buttons for the existing online filters, and one menu ----
// The owner chose the buttons on 2026-09-23: "fits my screen", content purity and
// sources, each of which the user pins or unpins. Every button and "Filters" open the
// SAME popover: "Filters" shows every section, a quick button only its own. The
// controls inside keep their ids and handlers, so nothing about what a filter does
// changes here — only where it is reached from.
const ONLINE_FILTER_MENU = { invoker: null };

function initOnlineFilterMenu() {
  const popover = $('#onlineFilterPopover');
  if (!popover) return;
  bindAnchoredPopover(popover, () => ONLINE_FILTER_MENU.invoker || $('#whFilterToggle'));
  // ONL-004. The numbers beside the sites are read from the state at the moment the menu opens,
  // so a view that is not a search (favourites) never shows the last search's counts.
  popover.addEventListener('toggle', (event) => { if (event.newState === 'open') renderOnlineSourceCounts(); });
  document.querySelectorAll('[popovertarget="onlineFilterPopover"]').forEach((button) => {
    button.addEventListener('click', (event) => {
      const open = popover.matches(':popover-open');
      if (open && ONLINE_FILTER_MENU.invoker === button) return; // the native toggle closes it
      ONLINE_FILTER_MENU.invoker = button;
      popover.dataset.scope = button.dataset.scope || 'all';
      if (!open) return; // the native toggle opens it next, already scoped
      // Another button of the same menu while it is open: switch in place. Closing it
      // instead would make the second button need two clicks.
      event.preventDefault();
      placeAnchoredPopover(popover, button);
    });
  });
  $('#onlineKindOptions')?.addEventListener('change', (event) => {
    const input = event.target;
    if (!input.dataset.kind) return;
    const next = window.LibraryKind.toggle(INTERNET.kinds, input.dataset.kind, input.checked);
    input.checked = next.includes(input.dataset.kind);
    if (next.join() === INTERNET.kinds.join()) return;
    INTERNET.kinds = next;
    renderOnlineQuickFilters();
    void doOnlineSearch(true);
  });
  $('#onlineQuickScreen')?.addEventListener('click', () => saveSizeFilter({ enabled: !sizeFilterState().enabled }));
  $('#onlineQuickPins')?.addEventListener('change', (event) => {
    const key = event.target.dataset.pin;
    if (key) toggleOnlineQuickPin(key, event.target.checked);
  });
  // A narrower row pushes buttons into "Filters"; a wider one brings them back.
  const row = $('#onlineQuickFilters');
  if (row && typeof ResizeObserver === 'function') new ResizeObserver(() => fitOnlineQuickFilters()).observe(row);
  renderOnlineQuickFilters();
}

function onlineQuickFilterState() {
  const sources = config && config.onlineSources;
  const external = OnlineSources.available(INTERNET.providers || []).filter((p) => !OnlineSources.isCloud(p));
  return {
    sizeEnabled: sizeFilterState().enabled,
    purity: INTERNET.purity,
    sourcesNarrowed: external.some((p) => !OnlineSources.enabled(sources, p)),
  };
}

function renderOnlineQuickFilters() {
  const pins = OnlineQuickFilters.normalizePins(config && config.onlineQuickFilters);
  const active = OnlineQuickFilters.activeKeys(onlineQuickFilterState());
  const label = $('#onlineQuickPurityLabel');
  if (label) label.textContent = OnlineQuickFilters.purityLabel(INTERNET.purity);
  document.querySelectorAll('#onlineQuickFilters [data-quick]').forEach((button) => {
    const key = button.dataset.quick;
    button.dataset.pinned = String(pins.includes(key));
    button.classList.toggle('active', active.includes(key));
    if (key === 'screen') button.setAttribute('aria-pressed', String(active.includes(key)));
  });
  document.querySelectorAll('#onlineQuickPins input[data-pin]').forEach((input) => {
    input.checked = pins.includes(input.dataset.pin);
  });
  fitOnlineQuickFilters(active);
}

// Pinned buttons that do not fit the row leave it, last first; "Filters" then counts
// the changed settings the row no longer shows, pinned or not.
function fitOnlineQuickFilters(active = OnlineQuickFilters.activeKeys(onlineQuickFilterState())) {
  const row = $('#onlineQuickFilters');
  if (!row) return;
  const buttons = Array.from(row.querySelectorAll('[data-quick]'));
  const pinned = buttons.filter((button) => button.dataset.pinned !== 'false');
  buttons.forEach((button) => { button.hidden = button.dataset.pinned === 'false'; });
  let shown = pinned;
  // A row out of sight (another section is open) has no width to measure; it keeps
  // every pinned button and is measured again when it appears.
  if (row.clientWidth > 0) {
    const style = getComputedStyle(row);
    const gap = parseFloat(style.columnGap) || 0;
    // The padding only holds the focus ring; buttons get the width inside it.
    const room = row.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    const fit = OnlineQuickFilters.fitCount(pinned.map((button) => button.getBoundingClientRect().width), room, gap);
    shown = pinned.slice(0, fit);
    pinned.slice(fit).forEach((button) => { button.hidden = true; });
  }
  const count = OnlineQuickFilters.hiddenActiveCount(active, shown.map((button) => button.dataset.quick))
    + Number(window.LibraryKind.isNarrowed(INTERNET.kinds));
  const badge = $('#onlineFilterCount');
  if (badge) { badge.hidden = !count; badge.textContent = String(count); }
  const toggle = $('#whFilterToggle');
  if (toggle) toggle.title = count ? t('online.filtersHidden', { n: count }) : '';
}

async function toggleOnlineQuickPin(key, on) {
  const current = OnlineQuickFilters.normalizePins(config && config.onlineQuickFilters);
  const next = OnlineQuickFilters.normalizePins(on ? current.concat(key) : current.filter((k) => k !== key));
  try { config = await window.api.setConfig({ onlineQuickFilters: next }); }
  catch { /* refused or not written: the row below goes back to what is stored */ }
  renderOnlineQuickFilters();
}

function onlineTagToken(input) {
  if (!input) return null;
  const value = String(input.value || '');
  const caret = Number.isFinite(input.selectionStart) ? input.selectionStart : value.length;
  return TagSuggest.currentTokenRange(value, caret);
}

function onlineTagSuggestAllowed(token) {
  return !!(token
    && token.prefix.length >= INTERNET_TAG_SUGGEST_MIN_LEN
    && !TagSuggest.hasMetatag(token.raw));
}

function compactOnlineTagCount(value) {
  const n = Number(value) || 0;
  if (!n) return '';
  try {
    return new Intl.NumberFormat(document.documentElement.lang || undefined, {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(n);
  } catch {
    return String(n);
  }
}

function hideOnlineTagSuggest() {
  const box = $('#whSuggest');
  const input = $('#whQuery');
  INTERNET_TAG_SUGGEST.seq += 1;
  clearTimeout(INTERNET_TAG_SUGGEST.timer);
  INTERNET_TAG_SUGGEST.items = [];
  INTERNET_TAG_SUGGEST.index = -1;
  INTERNET_TAG_SUGGEST.token = null;
  if (box) {
    box.innerHTML = '';
    box.hidden = true;
  }
  if (input) {
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
}

function setOnlineTagSuggestIndex(index) {
  const box = $('#whSuggest');
  const input = $('#whQuery');
  const items = INTERNET_TAG_SUGGEST.items;
  if (!box || !items.length) return;
  const next = ((index % items.length) + items.length) % items.length;
  INTERNET_TAG_SUGGEST.index = next;
  Array.from(box.children).forEach((el, i) => {
    const selected = i === next;
    el.classList.toggle('active', selected);
    el.setAttribute('aria-selected', selected ? 'true' : 'false');
    if (selected) {
      el.scrollIntoView({ block: 'nearest' });
      if (input) input.setAttribute('aria-activedescendant', el.id);
    }
  });
}

function renderOnlineTagSuggest(items, token) {
  const box = $('#whSuggest');
  const input = $('#whQuery');
  if (!box || !input || !items || !items.length) {
    hideOnlineTagSuggest();
    return;
  }

  INTERNET_TAG_SUGGEST.items = items;
  INTERNET_TAG_SUGGEST.token = token;
  INTERNET_TAG_SUGGEST.index = -1; // nothing pre-selected: Enter searches what was typed, not the top suggestion
  box.innerHTML = '';
  items.forEach((item, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'online-tag-sug';
    btn.id = `whSuggestOpt${index}`;
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', 'false');

    const name = document.createElement('span');
    name.className = 'online-tag-name';
    name.textContent = item.name;
    const meta = document.createElement('span');
    meta.className = 'online-tag-meta';
    const count = compactOnlineTagCount(item.count);
    meta.textContent = [count, item.category].filter(Boolean).join(' · ');
    btn.append(name, meta);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      applyOnlineTagSuggestion(item);
    });
    box.appendChild(btn);
  });
  input.setAttribute('aria-expanded', 'true');
  input.removeAttribute('aria-activedescendant');
  box.hidden = false;
}

async function loadOnlineTagSuggestions(token) {
  if (!onlineTagSuggestAllowed(token)) {
    hideOnlineTagSuggest();
    return;
  }
  const key = token.prefix;
  if (INTERNET_TAG_SUGGEST.cache.has(key)) {
    renderOnlineTagSuggest(INTERNET_TAG_SUGGEST.cache.get(key), token);
    return;
  }

  const seq = ++INTERNET_TAG_SUGGEST.seq;
  let res;
  try { res = await window.api.internetTagSuggest({ q: token.prefix, limit: 10 }); }
  catch { res = { items: [] }; }
  if (seq !== INTERNET_TAG_SUGGEST.seq) return;
  const items = (res && Array.isArray(res.items)) ? res.items : [];
  INTERNET_TAG_SUGGEST.cache.set(key, items);
  renderOnlineTagSuggest(items, token);
}

function scheduleOnlineTagSuggest() {
  const input = $('#whQuery');
  const token = onlineTagToken(input);
  clearTimeout(INTERNET_TAG_SUGGEST.timer);
  if (!onlineTagSuggestAllowed(token)) {
    hideOnlineTagSuggest();
    return;
  }
  if (INTERNET_TAG_SUGGEST.cache.has(token.prefix)) {
    renderOnlineTagSuggest(INTERNET_TAG_SUGGEST.cache.get(token.prefix), token);
    return;
  }
  INTERNET_TAG_SUGGEST.timer = setTimeout(() => loadOnlineTagSuggestions(token), INTERNET_TAG_SUGGEST_DEBOUNCE_MS);
}

function applyOnlineTagSuggestion(item) {
  const input = $('#whQuery');
  const token = onlineTagToken(input);
  if (!input || !token || !item || !item.name) return;

  const value = String(input.value || '');
  const marker = token.raw.startsWith('-') || token.raw.startsWith('~') ? token.raw[0] : '';
  const before = value.slice(0, token.start);
  let after = value.slice(token.end);
  let inserted = marker + item.name;
  if (!after) inserted += ' ';
  else if (!/^[\s,]/.test(after)) after = ` ${after}`;
  input.value = before + inserted + after;
  const caret = (before + inserted).length;
  input.setSelectionRange(caret, caret);
  hideOnlineTagSuggest();
  input.focus();
}

function handleOnlineTagSuggestKeydown(e) {
  const box = $('#whSuggest');
  const open = !!(box && !box.hidden && INTERNET_TAG_SUGGEST.items.length);
  if (!open) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') scheduleOnlineTagSuggest();
    return false;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    setOnlineTagSuggestIndex(INTERNET_TAG_SUGGEST.index + 1);
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    setOnlineTagSuggestIndex(INTERNET_TAG_SUGGEST.index - 1);
    return true;
  }
  if (e.key === 'Enter') {
    // Apply a suggestion ONLY if the user explicitly highlighted one (arrow keys).
    // Otherwise let Enter fall through and search exactly what was typed — don't
    // silently swap e.g. "loli" for the most popular "lolipop".
    if (INTERNET_TAG_SUGGEST.index < 0) return false;
    const item = INTERNET_TAG_SUGGEST.items[INTERNET_TAG_SUGGEST.index];
    if (!item) return false;
    e.preventDefault();
    applyOnlineTagSuggestion(item);
    return true;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    hideOnlineTagSuggest();
    return true;
  }
  return false;
}

// Active online content sources (Cloud C2). Defaults to external-only and never
// returns both off, so the Online tab is never empty.
function onlineSources() {
  const s = (config && config.onlineSources) || {};
  // Ключ настроек `onlineSources.lumina` НЕ переименован намеренно: он лежит
  // в config.json у пользователей, и менять его значило бы писать миграцию ради
  // одного флажка. Список совместимости плана переименования это разрешает.
  const lumina = !!s.lumina;
  let internet = s.internet !== false;
  if (!lumina && !internet) internet = true;
  return { ...s, lumina, internet };
}

// Restore persisted Online search params (sort + purity) into INTERNET at startup.
// Sources are read live from config.onlineSources; sort/purity live in INTERNET.
function hydrateOnlineFromConfig() {
  const sort = config && config.onlineSort;
  if (['date_added', 'toplist', 'random', 'views'].includes(sort)) INTERNET.sort = sort;
  const p = config && config.onlinePurity;
  if (p && typeof p === 'object') {
    INTERNET.purity = { sfw: !!p.sfw, sketchy: !!p.sketchy, nsfw: !!p.nsfw };
    if (!INTERNET.purity.sfw && !INTERNET.purity.sketchy && !INTERNET.purity.nsfw) INTERNET.purity.sfw = true;
  }
}

// Persist the current sort + purity so they survive a restart.
function persistOnlineParams() {
  if (!config) return;
  config.onlineSort = INTERNET.sort;
  config.onlinePurity = { sfw: !!INTERNET.purity.sfw, sketchy: !!INTERNET.purity.sketchy, nsfw: !!INTERNET.purity.nsfw };
  window.api.setConfig({ onlineSort: config.onlineSort, onlinePurity: config.onlinePurity });
}

// Fetch the cloud capability once from main (safe subset: no URL/token).
async function ensureCloudCapability() {
  if (CLOUD.fetched) return;
  try { CLOUD.cap = await window.api.getCloudCapability(); }
  catch { CLOUD.cap = { environment: 'unavailable', available: false, authAvailable: false, reason: 'coming_soon' }; }
  CLOUD.fetched = true;
}

// Reflect the source selection in the Filters menu: rows, the keep-one rule, and which sites are on.
function applyOnlineSourceUI(sources) {
  const host = $('#onlineSourceOptions');
  const providers = OnlineSources.available(INTERNET.providers || []);
  const selected = providers.filter((p) => OnlineSources.enabled(sources, p)).length;
  if (host) {
    // Keep focused native checkboxes alive while a save/search is in flight.
    const ids = JSON.stringify(providers.map((p) => [p.id, p.name]));
    if (host.dataset.providers !== ids) {
      host.replaceChildren();
      for (const p of providers) {
        const row = document.createElement('label');
        row.className = 'online-source-option';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.dataset.provider = p.id;
        const label = document.createElement('span');
        label.className = 'online-source-name';
        label.textContent = p.name;
        // ONL-004: how many this site found for the current search; filled by
        // renderOnlineSourceCounts, empty when there is no honest number.
        const count = document.createElement('span');
        count.className = 'online-source-count';
        count.dataset.countFor = p.id;
        row.append(input, label, count);
        host.append(row);
      }
      host.dataset.providers = ids;
    }
    const lastOne = selected === 1;
    host.querySelectorAll('input').forEach((input) => {
      const provider = providers.find((p) => p.id === input.dataset.provider);
      input.checked = OnlineSources.enabled(sources, provider);
      input.disabled = !!INTERNET.sourcePending || (input.checked && lastOne);
      // The locked row says why it cannot be unticked.
      const row = input.closest ? input.closest('label') : null;
      if (row) row.title = input.checked && lastOne ? t('online.sourcesHint') : '';
    });
  }
  // The rule is shown only while it actually holds something back.
  const hint = $('#onlineSourcesHint');
  if (hint) hint.hidden = selected !== 1;
  const toggle = $('#onlineQuickSources');
  if (toggle) {
    toggle.disabled = !providers.length;
    // The button names the sites that are on. It shows no count: "3/4" was the normal
    // state (the Znada catalogue is off by default) and told the user nothing.
    toggle.title = providers.filter((p) => OnlineSources.enabled(sources, p)).map((p) => p.name).join(', ');
  }
  renderOnlineQuickFilters();
  if (!sources.internet) hideOnlineTagSuggest();
}

// ONL-004. One short number beside each site in Sources: how many it found for the search on
// screen. Nothing for the front page, the favourites, a site that failed or keeps no count, and
// nothing at all while "Fits my screen" is on — see renderer/online-found.js for why.
// LIB-014 stage 3. A site that sat the search out shows a pause mark in the number's place, its
// name goes quiet, and hovering either says why (owner, 2026-10-02: a mark with a tooltip, no
// words on screen). The checkbox is not touched: the user's choice of sites stays.
const ONLINE_PAUSE_MARK = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">'
  + '<rect x="4" y="3" width="2.6" height="10" rx="1"/><rect x="9.4" y="3" width="2.6" height="10" rx="1"/></svg>';
// BUG-070. The same place for a site that did not answer: a small warning sign, the reason on hover.
const ONLINE_FAIL_MARK = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">'
  + '<path d="M8 1.5a1 1 0 0 1 .87.5l6 10.5A1 1 0 0 1 14 14H2a1 1 0 0 1-.87-1.5l6-10.5A1 1 0 0 1 8 1.5Zm0 4a.8.8 0 0 0-.8.8v3a.8.8 0 0 0 1.6 0v-3A.8.8 0 0 0 8 5.5Zm0 6a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z"/></svg>';
function renderOnlineSourceCounts() {
  const host = $('#onlineSourceOptions');
  if (!host) return;
  const searching = LIB.filter === 'online' && ONLINE.view === 'search';
  let anyFailed = false;
  host.querySelectorAll('.online-source-count').forEach((el) => {
    const state = searching ? OnlineFound.sourceState({
      totals: INTERNET.totals, paused: INTERNET.paused, id: el.dataset.countFor,
      sizeFiltered: INTERNET.sizeFiltered, locale: detailsLocale(),
    }) : null;
    const paused = !!(state && state.paused);
    // BUG-070. A paused site was not asked, so it cannot also have failed.
    const failed = searching && !paused && !!(INTERNET.failed && INTERNET.failed[el.dataset.countFor]);
    if (failed) anyFailed = true;
    // Two texts: two tags and "Top" are not "too many tags" — the sort is the extra word.
    const why = paused ? t(state.sortHelps ? 'online.sourcePausedSort' : 'online.sourcePaused')
      : (failed ? t('online.sourceFailed') : '');
    if (paused) el.innerHTML = ONLINE_PAUSE_MARK;
    else if (failed) el.innerHTML = ONLINE_FAIL_MARK;
    else el.textContent = state ? state.text : '';
    el.title = why || (state ? state.exact : '');
    if (typeof el.setAttribute === 'function') {
      if (why) { el.setAttribute('role', 'img'); el.setAttribute('aria-label', why); }
      else { el.removeAttribute('role'); el.removeAttribute('aria-label'); }
    }
    const row = typeof el.closest === 'function' ? el.closest('.online-source-option') : null;
    if (row) {
      row.classList.toggle('paused', paused);
      row.classList.toggle('failed', failed);
      const name = row.querySelector('.online-source-name');
      if (name) name.title = why;
    }
  });
  // BUG-070. A dot on the button that opens Sources, so the mark is findable with the menu
  // closed. On the row, not on one button: CSS puts it on "Sources" while that button is
  // shown, and on "Filters" when the user has taken "Sources" off the row.
  const bar = $('#whFilterToggle');
  if (bar && bar.parentElement) bar.parentElement.classList.toggle('online-sources-failed', anyFailed);
}

// A rail section's title is never cut. Measured first as it would normally sit — one line,
// arrow beside it; if it does not fit, the head goes `tight` and the title wraps (styles.css).
// Longest real title 2026-09-17: Bulgarian "Източници", 69px — it fits the 156px rail now
// that heads carry no count, so this guards longer future titles.
function fitRailSectionHeads(root = document) {
  root.querySelectorAll('.lib-rail-section-head').forEach((head) => {
    const title = head.querySelector('.lib-rail-section-title');
    if (!title) return;
    head.classList.remove('tight');
    if (title.scrollWidth > title.clientWidth + 1) head.classList.add('tight');
  });
}

// Refit whenever a head or its title changes size. Both are watched: the title catches a
// language switch and the section being shown, the head catches the rail getting WIDER —
// a tight title keeps its own width then, so watching it alone never put it back on one
// line. The measured result does not depend on the previous state, so this settles.
function watchRailSectionHeads() {
  if (typeof ResizeObserver !== 'function') return;
  const observer = new ResizeObserver(() => fitRailSectionHeads());
  document.querySelectorAll('.lib-rail-section-head, .lib-rail-section-title').forEach((el) => observer.observe(el));
}

// --- Cloud account (C4) ---
async function ensureCloudSession(force) {
  if (CLOUDAUTH.fetched && !force) return CLOUDAUTH.state;
  try { CLOUDAUTH.state = await window.api.cloudSession(); }
  catch { CLOUDAUTH.state = { available: false, signedIn: false, user: null, entitlements: [] }; }
  CLOUDAUTH.fetched = true;
  return CLOUDAUTH.state;
}


// A native popover attached to the control that opened it: the account menu and the
// online "Filters" menu. Reuses the select menu's tested edge/flip geometry. Native
// popover still owns Escape, outside clicks and focus return.
function placeAnchoredPopover(popover, trigger) {
  if (!popover?.matches(':popover-open')) return;
  // Leaving the section hides the trigger; a detached top-layer surface must go too.
  if (!trigger?.isConnected || trigger.offsetParent === null) { popover.hidePopover(); return; }
  const height = popover.scrollHeight + 2; // include the existing one-pixel borders
  const placement = window.SelectPopup.placeMenu(trigger.getBoundingClientRect(),
    { width: popover.offsetWidth, height },
    { width: document.documentElement.clientWidth, height: window.innerHeight },
    { gap: 8, minRoom: height });
  popover.style.left = `${placement.left}px`;
  popover.style.top = `${placement.top}px`;
  popover.style.maxHeight = `${placement.maxHeight}px`;
}

// Resize/scroll/observer listeners exist only while the popover is open.
function bindAnchoredPopover(popover, getTrigger) {
  const reposition = () => placeAnchoredPopover(popover, getTrigger());
  const onScroll = (event) => { if (!popover.contains(event.target)) reposition(); };
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reposition) : null;
  popover.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') {
      // Do not flash at the UA's default location before the first measurement.
      popover.style.visibility = 'hidden';
    } else {
      window.removeEventListener('resize', reposition);
      document.removeEventListener('scroll', onScroll, true);
      observer?.disconnect();
      popover.style.visibility = '';
    }
  });
  popover.addEventListener('toggle', () => {
    if (!popover.matches(':popover-open')) return;
    window.addEventListener('resize', reposition);
    document.addEventListener('scroll', onScroll, true);
    const trigger = getTrigger();
    if (trigger) observer?.observe(trigger);
    observer?.observe(popover);
    reposition();
    popover.style.visibility = '';
  });
}

function initLibraryAccountPopover() {
  const popover = $('#libAccountPopover');
  if (!popover || !$('#libAccountToggle')) return;
  bindAnchoredPopover(popover, () => $('#libAccountToggle'));
}

// Initials for an account without a picture, like GNOME's AdwAvatar: first letters
// of the first and last word. Letters/digits only, so no punctuation becomes a badge.
function accountInitials(name) {
  const letters = String(name || '').split(/\s+/)
    .map((word) => (word.match(/[\p{L}\p{N}]/u) || [''])[0])
    .filter(Boolean);
  if (!letters.length) return '';
  const picked = letters.length > 1 ? [letters[0], letters[letters.length - 1]] : letters;
  return picked.join('').toLocaleUpperCase();
}

function paintAccountAvatar(el, initials) {
  if (!el) return;
  el.classList.toggle('is-guest', !initials);
  if (initials) el.textContent = initials;
  else el.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="5.6" r="2.6"/><path d="M3.2 13.2a4.8 4.8 0 0 1 9.6 0"/></svg>';
}

function renderLibraryAccountTrigger() {
  const state = CLOUDAUTH.state || {};
  const user = state.signedIn ? (state.user || {}) : null;
  const signingIn = !!(CLOUDAUTH.signingIn || state.signingIn);
  const name = $('#libAccountName');
  const status = $('#libAccountStatus');
  if (name) name.textContent = user
    ? (user.display_name || user.email || t('online.account')) : t('online.account');
  // Being signed in is shown by the avatar; a second line appears only while something runs
  // or the favorites cannot reach the account. "All synced" has nothing to say here.
  const syncCaption = user && !signingIn ? bookmarkSyncCaption() : '';
  if (status) {
    status.textContent = signingIn ? t('online.signingIn') : syncCaption;
    status.hidden = !signingIn && !syncCaption;
  }
  // The same red dot as an expired session: the one other account state worth noticing.
  $('#libAccountToggle')?.classList.toggle('sync-error', !!user && BOOKMARK_SYNC.state === 'error');
  paintAccountAvatar($('#libAccountAvatar'), user ? accountInitials(user.display_name || user.email) : '');
  $('#libAccountToggle')?.classList.toggle('needs-attention', !user && !!state.expired);
}

function bookmarkSyncCaption() {
  return { syncing: t('online.syncingCaption'), offline: t('online.syncOfflineCaption'),
    error: t('online.syncErrorCaption') }[BOOKMARK_SYNC.state] || '';
}

// One row in the account popover; nothing at all while sync is off.
function bookmarkSyncRows() {
  const rows = [];
  const text = { ok: 'online.syncOk', syncing: 'online.syncing', offline: 'online.syncOffline',
    error: 'online.syncError', paused: 'online.syncPaused' }[BOOKMARK_SYNC.state];
  const icons = {
    ok: '<path d="M4.5 12.5h7a3 3 0 0 0 .4-5.97A4 4 0 0 0 4.2 7.6 2.5 2.5 0 0 0 4.5 12.5z"/><path d="m6.4 9.6 1.3 1.3 2.6-2.7"/>',
    syncing: '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2.5v3h-3"/>',
    offline: '<path d="M4.5 12.5h7a3 3 0 0 0 .4-5.97A4 4 0 0 0 4.2 7.6 2.5 2.5 0 0 0 4.5 12.5z"/><path d="m2.5 2.5 11 11"/>',
    error: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8v3.6M8 10.9v.1"/>',
    paused: '<circle cx="8" cy="8" r="6"/><path d="M8 5v3l2 1.5"/>',
    held: '<rect x="2" y="3" width="12" height="8" rx="1.2"/><path d="M6 13.5h4M8 11v2.5"/>',
  };
  const row = (kind, message) => {
    const el = document.createElement('div');
    el.className = 'lib-sync-row' + (kind === 'ok' || kind === 'error' ? ' ' + kind : '');
    el.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[kind] + '</svg>';
    const span = document.createElement('span');
    span.textContent = message;
    el.append(span);
    return el;
  };
  if (text) rows.push(row(BOOKMARK_SYNC.state, t(text)));
  if (BOOKMARK_SYNC.state === 'error') {
    const retry = document.createElement('button');
    retry.className = 'menu-item';
    retry.textContent = t('online.syncRetry');
    retry.addEventListener('click', async () => {
      if (retry.disabled) return;
      retry.disabled = true;
      try { applyBookmarkSync(await window.api.bookmarkSyncRetry()); } catch { retry.disabled = false; }
    });
    rows.push(retry);
  }
  if (BOOKMARK_SYNC.state !== 'off' && BOOKMARK_SYNC.held > 0) {
    rows.push(row('held', t('online.syncHeld', { n: BOOKMARK_SYNC.held })));
  }
  return rows;
}

function applyBookmarkSync(status) {
  if (!status || typeof status.state !== 'string') return;
  BOOKMARK_SYNC.state = status.state;
  BOOKMARK_SYNC.held = Number.isInteger(status.held) && status.held > 0 ? status.held : 0;
  renderCloudAccount();
  // Said once, right after the silent move; the popover keeps the line afterwards.
  if (status.notice > 0) toast(t('online.syncHeldToast', { n: status.notice }));
}

async function refreshLibraryAccount() {
  await ensureCloudCapability();
  if (cloudAvailable()) await ensureCloudSession();
  renderCloudAccount();
  applyFavToggleUI();
}

function handleCloudSessionChange(state) {
  const previous = CLOUDAUTH.state;
  CLOUDAUTH.state = state;
  CLOUDAUTH.fetched = true;
  if ($('#detailsBackdrop')?.dataset.cloudDetails
    && (previous?.signedIn !== state?.signedIn || previous?.user?.id !== state?.user?.id
      || previous?.user?.explicit_opt_in !== state?.user?.explicit_opt_in)) {
    closeCardDetails();
  }
  if (!state?.signedIn || previous?.user?.id !== state.user?.id) {
    CLOUDFAV.ids = new Set();
    CLOUDFAV.fetched = false;
  }
  renderCloudAccount();
  applyFavToggleUI();
  FAVORITES.generation++;
  FAVORITES.entries = [];
  closeLibPopup();
  refreshFavoriteHighlights();
  if (LIB.filter === 'favorite') { destroyUnifiedGrid($('#libGrid')); renderLibrary(); }
  // Incrementing the loader generation also prevents an old account's response
  // from painting after expiry/sign-out or after switching to another account.
  if (LIB.filter === 'online' && ONLINE.view === 'favorites') loadFavoritesFeed();
}

// Existing auth actions live in a native popover, independently of the search sources.
function renderCloudAccount() {
  renderLibraryAccountTrigger();
  const host = $('#libCloudAccount');
  if (!host) return;
  host.hidden = false;
  host.innerHTML = '';
  const s = CLOUDAUTH.state || { signedIn: false };
  if (!cloudAvailable()) {
    const msg = document.createElement('p');
    msg.className = 'lib-cloud-acc-msg';
    msg.textContent = t('online.accountUnavailable');
    host.append(msg);
    return;
  }

  // BUG-031. Main's answer counts, not only this window's own press: a window created
  // during a sign-in pressed nothing, and drew a Sign in button beside the running one.
  if (CLOUDAUTH.signingIn || s.signingIn) {
    const msg = document.createElement('span');
    msg.className = 'lib-cloud-acc-msg';
    msg.textContent = t('online.signingIn');
    host.append(msg);
    // Only while main says it still works. Past the browser redirect the exchange cannot
    // be called back, and a Cancel there silently did nothing.
    if (!s.signinCancellable) return;
    // The way out. Abandoning the browser tab sends nothing back, so without this the
    // strip sat here for five minutes with no control on it at all, and the only cure
    // was quitting the app.
    const cancel = document.createElement('button');
    cancel.className = 'menu-item';
    cancel.textContent = t('online.signinCancel');
    cancel.addEventListener('click', async () => {
      if (cancel.disabled) return;
      cancel.disabled = true;
      // Deliberately does NOT clear CLOUDAUTH.signingIn: the single await in
      // doCloudSignin owns that flag, and clearing it here would let a code that is
      // still in flight resolve into a window that already believes it is signed out.
      try { await window.api.cloudSigninCancel(); } catch { /* the flag clears anyway */ }
    });
    host.append(cancel);
    return;
  }

  if (s.signedIn && s.user) {
    const info = document.createElement('div');
    info.className = 'lib-cloud-acc-user';
    const avatar = document.createElement('span');
    avatar.className = 'lib-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    paintAccountAvatar(avatar, accountInitials(s.user.display_name || s.user.email));
    const text = document.createElement('div');
    text.className = 'lib-cloud-acc-text';
    const name = document.createElement('strong'); name.className = 'row-title'; name.textContent = s.user.display_name || s.user.email || '';
    text.append(name);
    // Without a display name the email is already the title; do not print it twice.
    if (s.user.display_name && s.user.email) {
      const email = document.createElement('small'); email.className = 'row-sub'; email.textContent = s.user.email;
      email.title = s.user.email;
      text.append(email);
    }
    info.append(avatar, text);
    const sep = document.createElement('div');
    sep.className = 'menu-sep';
    const out = document.createElement('button');
    out.className = 'menu-item';
    out.textContent = t('online.signOut');
    out.addEventListener('click', doCloudSignout);
    const sync = bookmarkSyncRows();
    host.append(info, sep);
    if (sync.length) {
      const after = document.createElement('div');
      after.className = 'menu-sep';
      host.append(...sync, after);
    }
    host.append(out);
    return;
  }

  // signed out (optionally after an expiry)
  if (s.expired) {
    const exp = document.createElement('span');
    exp.className = 'lib-cloud-acc-msg';
    exp.textContent = t('online.sessionExpired');
    host.appendChild(exp);
  }
  const btn = document.createElement('button');
  btn.className = 'pill suggested';
  btn.textContent = t('online.signIn');
  btn.addEventListener('click', doCloudSignin);
  host.appendChild(btn);
}

async function doCloudSignin() {
  if (CLOUDAUTH.signingIn) return;
  CLOUDAUTH.signingIn = true;
  renderCloudAccount();
  toast(t('online.signingIn'));
  let res;
  try { res = await window.api.cloudSignin(); } catch { res = { ok: false, error: 'signin_failed' }; }
  CLOUDAUTH.signingIn = false;
  if (res && res.ok) {
    CLOUDAUTH.state = res.state; CLOUDAUTH.fetched = true;
    renderCloudAccount();
    applyFavToggleUI();
    if (LIB.filter === 'online') {
      await ensureCloudFavorites(true); // heart states before the feed renders
      if (LIB.filter === 'online') {
        ONLINE.loaded = false;
        if (ONLINE.view === 'favorites') loadFavoritesFeed();
        else doOnlineSearch(true); // session may unlock the explicit tier / personalize
      }
    }
    toast(t('online.signedIn'));
  } else {
    renderCloudAccount();
    if (!res || res.error !== 'cancelled') toast(t('online.signinFailed'));
  }
}

async function doCloudSignout() {
  let res;
  try { res = await window.api.cloudSignout(); }
  catch { res = { ok: false, error: 'network', state: CLOUDAUTH.state }; }
  if (!res || res.ok === false) {
    // Signing out no longer fails because a file could not be deleted — that stranded
    // the account. What is left here is the honest failure: the request never reached
    // main at all. The session state is then unknown, so nothing account-owned is
    // cleared on a guess.
    if (res && res.state) CLOUDAUTH.state = res.state;
    CLOUDAUTH.fetched = true;
    renderCloudAccount();
    applyFavToggleUI();
    toast(CardTransfer.errorMessage(t, (res && res.error) || 'network'));
    return;
  }
  CLOUDAUTH.state = (res && res.state) || { available: true, signedIn: false, user: null, entitlements: [] };
  CLOUDAUTH.fetched = true;
  CLOUDFAV.ids = new Set(); CLOUDFAV.fetched = false;
  renderCloudAccount();
  applyFavToggleUI();
  if (LIB.filter === 'online') {
    ONLINE.loaded = false;
    if (ONLINE.view === 'favorites') loadFavoritesFeed();
    else doOnlineSearch(true);
  }
  toast(t('online.signedOut'));
}

// Znada Cloud is reachable only when capability says staging/production.
function cloudAvailable() {
  const c = CLOUD.cap;
  return !!(c && c.available && (c.environment === 'staging' || c.environment === 'production'));
}

// ONL-014c. Translating the shared content filter into the catalogue’s own three ratings
// moved into that site’s own file, along with everything else peculiar to it.

// ONL-002: one collection; the old local/catalogue switch is no longer needed.
function applyFavToggleUI() {
  const isCloud = LIB.filter === 'online' && ONLINE.view === 'favorites';
  const views = $('#libFavoriteViews');
  if (views) views.hidden = true;
  $('#viewLibrary')?.classList.toggle('cloud-favorites-view', isCloud);
  for (const [id, selected] of [['#libFavoriteLocal', !isCloud], ['#libFavoriteCloud', isCloud]]) {
    const button = $(id);
    button?.classList.toggle('active', selected);
    button?.setAttribute('aria-pressed', String(selected));
  }
  const signin = $('#libFavoriteSignin');
  if (signin) signin.hidden = !(isCloud && cloudAvailable() && !cloudSignedIn());
}

function selectLibrarySection(filter) {
  if (LIB.filter !== filter || LIB.folderPath) contentBlur.reset();
  if (ONLINE.view !== 'search') {
    ONLINE.generation++; ONLINE.renderEpoch++; ONLINE.loading = false;
    ONLINE.loaded = false; ONLINE.entries = [];
  }
  ONLINE.view = 'search';
  if (LIB.filter !== filter) { LIB.tags = []; LIB.tagMenu = ''; LIB.availableTags = null; }
  LIB.filter = filter;
  closeLibPopup(); clearSelection(); syncSelectionUI(); exitFolderState(); renderLibrary();
}

// --- Cloud favorites (C5): account-synced, distinct from the local Library "Избранное" ---
function cloudSignedIn() { const s = CLOUDAUTH.state; return !!(s && s.signedIn); }

async function ensureCloudFavorites(force) {
  if (!cloudSignedIn()) { CLOUDFAV.ids = new Set(); CLOUDFAV.fetched = false; return; }
  if (CLOUDFAV.fetched && !force) return;
  const session = CLOUDAUTH.state;
  try {
    const res = await window.api.cloudFavorites();
    if (CLOUDAUTH.state !== session) return;
    CLOUDFAV.ids = new Set(((res && res.items) || []).map((it) => it.id));
  } catch {
    if (CLOUDAUTH.state !== session) return;
    CLOUDFAV.ids = new Set();
  }
  CLOUDFAV.fetched = true;
}

function onlineGridDescriptor(kind, item) {
  if (kind === 'cloud') {
    return {
      key: `cloud:${item.id}`,
      kind,
      item,
      aspect: item.width && item.height ? item.width / item.height : 1.6,
      galleryItem: galleryItemFromCloud(item),
      selectableId: null,
    };
  }
  const identity = item.id || item.page || item.full || item.thumb;
  return {
    key: `internet:${item.provider || 'source'}:${identity}`,
    kind: 'internet',
    item,
    aspect: item.width && item.height ? item.width / item.height : 1.6,
    galleryItem: galleryItemFromInternet(item),
    selectableId: null,
  };
}

function buildOnlineGridCard(entry) {
  return entry.kind === 'cloud' ? buildCloudCard(entry.item) : buildInternetCard(entry.item);
}

const ONLINE_GRID_ADAPTER = {
  kind: 'online',
  buildCard: (entry) => buildOnlineGridCard(entry),
  bindCard: (card, entry) => bindUnifiedGalleryCard(card, entry),
};

function renderOnlineEntries(opts = {}) {
  const grid = $('#whGrid');
  if (!grid) return null;
  // A fresh feed has a different numeric index space. Drop any resize settle
  // callback/anchor from the previous feed before its controller is replaced.
  if (opts.fresh) resetLibObservers(grid);
  return mountUnifiedGrid(grid, ONLINE.entries, ONLINE_GRID_ADAPTER, { preserveAnchor: !opts.fresh });
}

function replaceOnlineEntries(entries, opts = {}) {
  ONLINE.entries = Array.isArray(entries) ? entries : [];
  return renderOnlineEntries(opts);
}

function appendOnlineEntries(entries) {
  const known = new Set(ONLINE.entries.map((entry) => entry.key));
  const identities = new Set(ONLINE.entries.flatMap((entry) => OnlineIdentity.keys(entry.item)));
  const extra = [];
  for (const entry of (entries || [])) {
    if (!entry || !entry.key || known.has(entry.key)) continue;
    known.add(entry.key);
    const keys = OnlineIdentity.keys(entry.item);
    const duplicate = keys.some((key) => identities.has(key));
    keys.forEach((key) => identities.add(key));
    if (duplicate) continue;
    extra.push(entry);
  }
  if (extra.length) ONLINE.entries = ONLINE.entries.concat(extra);
  renderOnlineEntries();
  return extra.length;
}

// The account's Znada Cloud favorites, shown in the same shared grid (a distinct mode).
async function loadFavoritesFeed() {
  const generation = ++ONLINE.generation;
  ONLINE.loading = true;
  const note = $('#whNote'); const more = $('#whMore');
  if (more) more.hidden = true;
  replaceOnlineEntries([], { fresh: true });
  if (note) note.textContent = t('online.loading');
  if (!cloudAvailable() || !cloudSignedIn()) {
    ONLINE.loading = false;
    setLibViewHeader(0);
    if (note) note.textContent = t(cloudAvailable() ? 'online.favSignin' : 'online.accountUnavailable');
    return;
  }
  let res;
  try { res = await window.api.cloudFavorites(); } catch { res = { error: 'network' }; }
  if (LIB.filter !== 'online' || generation !== ONLINE.generation || ONLINE.view !== 'favorites') return;
  ONLINE.loading = false;
  if (!res || res.error) {
    // BUG-030. A server that never answered is not the same as having no connection —
    // saying "no internet" while the browser plainly works sends the user to check the
    // wrong thing. The client tells the two apart now, so this does too.
    if (note) note.textContent = CardTransfer.errorMessage(t, res && res.error);
    setLibViewHeader(0);
    return;
  }
  CLOUDFAV.ids = new Set((res.items || []).map((it) => it.id)); CLOUDFAV.fetched = true;
  replaceOnlineEntries((res.items || []).map((item) => onlineGridDescriptor('cloud', item)));
  const n = ONLINE.entries.length;
  setLibViewHeader(n);
  if (note) note.textContent = n ? '' : t('online.favEmpty');
}

// ONL-014c. The catalogue used to be fetched here, separately, with its own cursor and
// its own idea of when there was more. It is a site in the same registry now, so its
// cards arrive in the same answer as everyone else's and this loader is gone with it.

// ONL-008. One control for BOTH kinds of online card: "+" downloads the photo into the
// library, "✓" takes it back out. Which of the two it is comes from src/online-add.js
// (it knows the "znada:"/"lumina:" and page-URL markers); this only draws the answer and
// calls the IPC.
//
// Adding is unchanged. Removing goes through the SAME `library-remove-many` the Library
// tab uses, so the photo lands in the trash with a working Undo. Nothing is deleted from
// disk here — that stays off in production.
function attachOnlineAddButton(card, kind, item, addFn) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'lib-menu-btn wh-add';
  const glyph = document.createElement('span');
  glyph.className = 'wh-add-glyph';
  // The way back out only has to be legible while the pointer (or focus) is on the
  // button, so the "added" badge stays a badge and still says how to undo itself.
  const undoGlyph = document.createElement('span');
  undoGlyph.className = 'wh-add-undo';
  undoGlyph.textContent = '−';
  btn.append(glyph, undoGlyph);

  // LIB-031. Asked once per drawn card, in one batch with its neighbours. Video is asked
  // like a photo: MEDIA-005 asked for the same question, and both sites send the md5 of a
  // video too, so nothing here has to tell them apart.
  ONLINE_HAVE.want(kind, item);
  const sync = (pool) => {
    const state = OnlineAdd.buttonState(pool || (config && config.library) || {}, kind, item, ONLINE_ADDING, ONLINE_HAVE);
    glyph.textContent = state.glyph;
    btn.classList.toggle('added', state.added);
    btn.classList.toggle('adding', state.adding);
    btn.setAttribute('aria-busy', state.adding ? 'true' : 'false');
    btn.title = t(state.titleKey);
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', state.added ? 'true' : 'false');
    if (kind === 'internet' && window.MediaKind.isOnlineVideo(item)) internetVideoDownloads?.sync(card, item);
    return state;
  };
  // Re-derivable from the pool at any moment. An Undo, or a second card showing the same
  // photo, has to be able to put every mounted button back in step — the state is the
  // library's, not the button's.
  card.__syncOnlineAdd = sync;
  sync();

  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (btn.disabled) return;
    const state = sync();
    // DESIGN-008. Already on its way — from this card, a copy of it drawn earlier, or
    // the menu. The spinner says so; a second click must not fetch it again.
    if (state.action === 'wait') return;
    btn.disabled = true;
    try {
      if (state.action === 'remove') await removeOnlineFromLibrary(state.pooled);
      else await addOnlineItem(kind, item, addFn);
    } finally {
      btn.disabled = false;
      refreshOnlineAddedState();
    }
  });
  card.appendChild(btn);
  return btn;
}

// DESIGN-008. The online pictures being added right now, by OnlineAdd.addingKey. Kept per
// picture and not per button: the grid redraws its cards as it scrolls, and a card drawn
// in the middle of a download has to show the same spinner as the one that started it.
const ONLINE_ADDING = new Map();
let internetVideoDownloads;

function downloadInternetCard(item, query) {
  if (!window.MediaKind.isOnlineVideo(item)) return window.api.internetAdd(item, query);
  internetVideoDownloads ||= window.createOnlineVideoDownloads(window.api, t);
  return internetVideoDownloads.download(item, query, refreshOnlineAddedState);
}

// LIB-031. Which online cards are photos the user already has as a file, wherever it came
// from (renderer/online-have.js). No API bridge answers an explicit "no" for each card:
// an empty object is a missed reply, and the preview queue would ask again forever.
const ONLINE_HAVE = OnlineHave.create({
  ask: (cards) => (window.api && typeof window.api.onlineHaveMany === 'function'
    ? window.api.onlineHaveMany(cards) : Promise.resolve(Object.fromEntries((cards || []).filter((card) => card && card.key).map((card) => [card.key, null])))),
  onChange: () => refreshOnlineAddedState(),
});

// Every online add in this window goes through here: the "+", the menu's "Add" and the
// download behind "Assign". A second request for a picture already on its way gets the
// same answer instead of a second download. Resolves to the new pool id, or null.
function addOnlineItem(kind, item, download) {
  const key = OnlineAdd.addingKey(kind, item);
  const running = key ? ONLINE_ADDING.get(key) : null;
  if (running) return running;
  const run = (async () => {
    try { return await addOnlineToLibrary(download); }
    finally {
      if (key) {
        ONLINE_ADDING.delete(key);
        refreshOnlineAddedState();
      }
    }
  })();
  if (key) {
    ONLINE_ADDING.set(key, run);
    refreshOnlineAddedState();
  }
  return run;
}

async function addOnlineToLibrary(download) {
  let res;
  try { res = await download(); } catch { res = { error: 'download' }; }
  if (res && res.config) config = res.config;
  if (res?.error === 'cancelled') return null;
  if (!res || res.error) { toast(CardTransfer.errorMessage(t, res && res.error)); return null; }
  toast(t('online.added'));
  refreshPoolDependentChrome();
  refreshOnlineAddedState();
  return res.id || null;
}

async function removeOnlineFromLibrary(pooled) {
  const payload = OnlineAdd.removalPayload(pooled);
  if (!payload) { toast(t('library.massDeleteFailed')); return false; }
  let res;
  try { res = await window.api.libraryRemoveMany(payload); }
  catch { res = null; }
  if (!res || res.error || !res.affected) { toast(t('library.massDeleteFailed')); return false; }
  config = res.config || config;
  refreshPoolDependentChrome();
  toastRemoved(res.affected, res.undo && res.undo.token, res.evicted);
  // LIB-031. A photo found in a folder is no longer "already yours" once removed.
  ONLINE_HAVE.refresh();
  return true;
}

// What outside the Online grid can go stale when a photo enters or leaves the pool.
// The Library grid itself is NOT in this list on purpose: leaving the Online tab tears
// it down and builds it again, and re-rendering it from here would refetch the feed.
function refreshPoolDependentChrome() {
  renderLibRailTags();
  renderPreviews();
  renderHome();
}

// Every mounted online card re-asks the pool. One index for the whole pass: otherwise
// each card would walk the entire library.
function refreshOnlineAddedState() {
  const index = OnlineAdd.sourceIndex((config && config.library) || {});
  for (const grid of [$('#whGrid'), $('#libGrid')]) {
    grid?.querySelectorAll('.lib-card').forEach((card) => card.__syncOnlineAdd?.(index));
  }
}

function buildCloudCard(item) {
  const card = document.createElement('div');
  card.className = 'lib-card';
  makeLibCardFocusable(card);
  setLibCardAspect(card, item.width && item.height ? item.width / item.height : 1.6);
  card.__galleryItem = galleryItemFromCloud(item);
  contentBlur.bind(card, { item });
  const thumb = cloudThumbUrl(item);
  if (thumb) card.style.backgroundImage = `url("${thumb}")`;
  const label = [item.width && item.height ? `${item.width}×${item.height}` : '', item.title].filter(Boolean).join(' · ');
  card.setAttribute('aria-label', label || t('online.sourceLumina'));
  attachOnlineAddButton(card, 'cloud', item, () => window.api.cloudAdd(item));
  bindOnlineCardContextMenu(card, 'cloud', item);

  attachBookmarkStar(card, 'cloud', item);
  card.addEventListener('mouseenter', () => setLibStatus(label || t('online.sourceLumina')));
  card.addEventListener('click', () => openGalleryFromCard(card, card.__galleryItem));
  return card;
}

async function renderOnline() {
  const renderEpoch = ++ONLINE.renderEpoch;
  await ensureCloudCapability();
  if (LIB.filter !== 'online' || renderEpoch !== ONLINE.renderEpoch) return;
  const sources = onlineSources();
  const sourceSignature = OnlineSources.signature(sources);
  const isCurrent = () => {
    const current = onlineSources();
    return LIB.filter === 'online'
      && renderEpoch === ONLINE.renderEpoch
      && OnlineSources.signature(current) === sourceSignature;
  };
  applyOnlineSourceUI(sources);
  await refreshOnlineAccount(sources, isCurrent);
  if (!isCurrent()) return;
  if (ONLINE.view === 'favorites') { loadFavoritesFeed(); return; }
  // ONL-016. Asked whichever source is switched on, not only for the public sites: this
  // answer also carries what each site is CALLED, and "Details" has to name the site
  // even for a card from our own catalogue. Nothing here goes out to the network — main
  // computes both fields from the provider registry it already holds.
  if (!INTERNET.statusFetched) {
    try {
      const st = await window.api.internetStatus();
      if (!isCurrent()) return;
      INTERNET.nsfwAvailable = !!st.nsfwAvailable;
      INTERNET.providerNames = providerNameMap(st.providers);
      INTERNET.providers = st.providers;
    } catch { INTERNET.nsfwAvailable = false; }
    if (!isCurrent()) return;
    INTERNET.statusFetched = true;
  }
  applyOnlineSourceUI(sources);
  updatePurityToggle();
  const sortEl = $('#whSort'); if (sortEl && sortEl.value !== INTERNET.sort) sortEl.value = INTERNET.sort;
  if (!ONLINE.loaded) { doOnlineSearch(true); return; }
  // BUG-040. The feed survived the trip to another rail, but its grid did not — the DOM
  // is torn down on the way out. Rebuild it from the cards we kept, then the remembered
  // position has somewhere to land.
  renderOnlineEntries({ fresh: true });
  finalizeOnlineFeed();
}

// Account chip + favorites toggle reflect the session (only when Znada Cloud is reachable).
async function refreshOnlineAccount(sources, isCurrent = () => true) {
  if (!cloudAvailable()) {
    renderCloudAccount();
    applyFavToggleUI();
    return;
  }
  await ensureCloudSession();
  if (!isCurrent()) return;
  renderCloudAccount();
  applyFavToggleUI();
}

// Toggle a content source on/off (keeps at least one on), persist, re-search.
async function toggleOnlineSource(id) {
  if (INTERNET.sourcePending) return;
  const cur = onlineSources();
  const provider = (INTERNET.providers || []).find((p) => p.id === id);
  if (!provider) return;
  const value = !OnlineSources.enabled(cur, provider);
  const patch = OnlineSources.isCloud(provider) ? { lumina: value } : { providers: { [id]: value } };
  const next = OnlineSources.patch(patch, cur, INTERNET.providers);
  if (!next) { applyOnlineSourceUI(cur); return; }
  INTERNET.sourcePending = true;
  applyOnlineSourceUI(cur);
  try {
    const saved = await window.api.setConfig({ onlineSources: patch });
    // set-config returns the old config on a disk failure; never pretend it saved.
    if (!saved || OnlineSources.signature(saved.onlineSources) !== OnlineSources.signature(next)) {
      throw new Error('Source selection was not saved');
    }
    config.onlineSources = saved.onlineSources;
    hideOnlineTagSuggest();
    INTERNET_TAG_SUGGEST.cache.clear();
    INTERNET.statusFetched = false;
    INTERNET.resume = null;
    ONLINE.generation += 1;
    ONLINE.loading = false;
    ONLINE.loaded = false;
    if (LIB.filter === 'online') renderOnline();
  } catch {
    toast(t('online.sourcesSaveFailed'));
  } finally {
    INTERNET.sourcePending = false;
    applyOnlineSourceUI(onlineSources());
  }
}

// Unified search: one query + content filter drives every active source into #whGrid.
async function doOnlineSearch(reset) {
  if (LIB.filter !== 'online') return;
  hideOnlineTagSuggest();
  const generation = ++ONLINE.generation;
  ONLINE.view = 'search';
  INTERNET.searchError = '';
  // BUG-070. Which sites did not answer this search. Shown as a mark beside the site in
  // Sources, not as a line over the feed; a newer page or search starts clean, as the line did.
  INTERNET.failed = {};
  INTERNET.searchErrorQuiet = false;
  applyFavToggleUI();
  const qEl = $('#whQuery'); INTERNET.q = (qEl && qEl.value || '').trim();
  INTERNET.sortTouched = OnlineBrowse.sortTouchedAfterSearch(INTERNET.q, INTERNET.sortTouched);
  const note = $('#whNote'); const more = $('#whMore');
  if (reset) {
    // ONL-014b. One bookmark object for every site at once, and a fresh search drops
    // it: the bookmarks belong to the question that was asked.
    INTERNET.resume = null;
    // ONL-004. The counts belong to the question too; the old ones must not stand beside the
    // sites while a new search is still asking.
    INTERNET.totals = {};
    INTERNET.sizeFiltered = false;
    // LIB-014 stage 3. A pause belongs to the question as well: another query may fit.
    INTERNET.paused = {};
    INTERNET.allPaused = false;
    if ($('#onlineSourceOptions')) renderOnlineSourceCounts();
    ONLINE.loaded = true;
    // ONL-003. A different question deserves a fresh benefit of the doubt: whatever made
    // the previous feed give up says nothing about this one.
    onlineAutoLoad.reset();
    replaceOnlineEntries([], { fresh: true });
  }
  ONLINE.loading = true; if (more) more.disabled = true;
  if (note) note.textContent = t('online.loading');

  // ONL-014c. One request for every source at once. Which of them are asked is decided
  // in main from what each site declared and which switches are on.
  // The release below is the ONLY thing that lets this tab work again, and it used to sit
  // behind a bare `await`. Anything thrown while publishing a page — the grid, the header,
  // the note — skipped it, and then `ONLINE.loading` stayed true forever: "Show more"
  // refuses while it is set, and `ONLINE.loaded` is already true so coming back to the tab
  // does not search again. Only switching to a local rail cleared it, because that path
  // resets the flag by hand. Caught here rather than wrapped in `finally`, because a
  // failure the user cannot see is the other half of the same problem.
  let failed = null;
  try {
    await publishOnlineBatch(loadInternetResults(generation), generation);
  } catch (err) { failed = err; }
  // Still not ours to release if a newer search or the favorites view took over: whoever
  // owns the flag now will clear it.
  if (!onlineSearchIsCurrent(generation)) return;

  ONLINE.loading = false; if (more) more.disabled = false;
  if (failed) {
    console.error('online search:', failed);
    if (note) note.textContent = t('online.error', { e: 'render' });
    return;
  }
  finalizeOnlineFeed();
}

// Append one Internet page (Wallhaven + Gelbooru/Danbooru, merged in main) into #whGrid.
async function loadInternetResults(generation) {
  let res;
  const browse = OnlineBrowse.isBrowse(INTERNET);
  try { res = await window.api.internetSearch({ q: INTERNET.q, sort: INTERNET.sort, purity: INTERNET.purity, resume: INTERNET.resume, browse, kinds: INTERNET.kinds }); }
  catch { res = { error: 'network' }; }
  if (!onlineSearchIsCurrent(generation)) return [];
  INTERNET.searched = true;
  // R1: a failed source is not an empty catalogue. Keep the notice through paging;
  // even if other sites answer, this search may be incomplete. A new search resets it.
  const failedSources = Object.keys(res && res.providerErrors || {});
  if (failedSources.length) {
    const names = INTERNET.providerNames || {};
    INTERNET.searchError = t('online.sourcesFailed', { sources: failedSources.map((id) => names[id] || id).join(', ') });
    // BUG-070. Named per site, so the feed can stay quiet while it has cards: the mark in
    // Sources says who is missing. The line itself is kept for an empty feed.
    INTERNET.failed = { ...(INTERNET.failed || {}) };
    failedSources.forEach((id) => { INTERNET.failed[id] = true; });
    INTERNET.searchErrorQuiet = true;
  } else if (!res || res.error) {
    INTERNET.searchError = t('online.error', { e: 'network' });
    // A failure no site can be blamed for has no mark to show, so it keeps the line.
    INTERNET.searchErrorQuiet = false;
  }
  if (res && typeof res.nsfwAvailable !== 'undefined') { INTERNET.nsfwAvailable = !!res.nsfwAvailable; updatePurityToggle(); }
  // Main records one strike per failed provider even when the merged round is an error.
  // Carry that replacement token before returning: otherwise every click sends the old
  // zero-strike token and a dead source keeps “Show more” alive forever. A transport
  // exception has no `resume` field, so it still keeps the old place.
  // The token is carried, never read: what is inside belongs to main.
  if (res && Object.prototype.hasOwnProperty.call(res, 'resume')) {
    INTERNET.resume = res.resume || null;
  }
  // LIB-014 stage 3. Taken before the failure check: a paused site is shown as paused even
  // when every site that WAS asked failed. Kept across pages, like the numbers.
  INTERNET.paused = { ...(INTERNET.paused || {}), ...((res && res.paused) || {}) };
  INTERNET.allPaused = !!(res && res.allPaused);
  if (!res || res.error) return [];
  // ONL-004. Kept per site across pages: a site that has finished is not asked again, and
  // the number it gave still stands.
  INTERNET.totals = { ...(INTERNET.totals || {}), ...(res.totals || {}) };
  INTERNET.sizeFiltered = !!res.sizeFiltered;
  // ONL-014c. The kind comes from the CARD, not from which call fetched it — the same
  // reason it already carries whether a window may load its picture directly.
  return (res.items || []).map((item) => onlineGridDescriptor(item.cardKind === 'cloud' ? 'cloud' : 'internet', item));
}

function onlineSearchIsCurrent(generation) {
  return LIB.filter === 'online'
    && generation === ONLINE.generation
    && ONLINE.view === 'search';
}

async function publishOnlineBatch(task, generation) {
  let entries;
  try { entries = await task; } catch { entries = []; }
  if (!onlineSearchIsCurrent(generation)) return [];
  const batch = Array.isArray(entries) ? entries : [];
  if (batch.length) {
    appendOnlineEntries(batch);
    setLibViewHeader(ONLINE.entries.length);
    const note = $('#whNote');
    if (note) note.textContent = '';
  }
  return batch;
}

// Note + "more" button + header for the current shared grid.
function finalizeOnlineFeed() {
  const note = $('#whNote'); const more = $('#whMore');
  const n = ONLINE.entries.length;
  setLibViewHeader(n);
  // LIB-014 stage 3. Empty because every chosen site sat the search out is not "nothing found":
  // the feed says why and what to do. A real failure still wins, as it did.
  const empty = INTERNET.allPaused ? t('online.allSourcesPaused') : t('online.noResults');
  // BUG-070 (owner, 2026-11-07: "Да, так"). With cards on screen a site that did not answer
  // is shown by its mark in Sources, and the feed does not move for it (DESIGN-010m). An empty
  // feed still says why it is empty.
  const loud = INTERNET.searchError && !(n && INTERNET.searchErrorQuiet);
  if (note) note.textContent = loud ? INTERNET.searchError : (n ? '' : empty);
  if ($('#onlineSourceOptions')) renderOnlineSourceCounts();
  const hasMore = !!INTERNET.resume;
  // ONL-003. The button is now the FALLBACK, not the way. It stays out of sight while
  // scrolling keeps the feed filling itself, and comes back the moment the feed stops
  // moving — which is sooner than "gave up", and measuring the real app is what showed
  // why: a round that adds nothing leaves the page the same height, the end of the feed
  // never leaves the viewport, and the watcher has nothing new to report. The feed would
  // just stop, with no button and no explanation.
  if (more) more.hidden = !hasMore || !onlineAutoLoad.stalled();
  if (n) recheckOnlineAutoLoad();
}

// "Показать ещё" advances every active source that still has a next page. Reaching the
// end of the feed calls this same function — ONL-003 adds a caller, not a second way of
// loading, so the one place that owns the busy flag and the generation check stays one.
async function loadMoreOnline() {
  if (LIB.filter !== 'online' || ONLINE.loading || ONLINE.view === 'favorites') return;
  const more = $('#whMore'); if (more) more.disabled = true;
  ONLINE.loading = true;
  const before = ONLINE.entries.length;
  onlineAutoLoad.started(Date.now());
  const generation = ONLINE.generation;
  // Same reason as in doOnlineSearch: a throw here would leave the button disabled and
  // the flag set, and this is the very button that would have to clear them.
  let failed = null;
  try {
    if (INTERNET.resume) await publishOnlineBatch(loadInternetResults(generation), generation);
  } catch (err) { failed = err; }
  if (!onlineSearchIsCurrent(generation)) return;
  ONLINE.loading = false; if (more) more.disabled = false;
  if (failed) {
    console.error('online more:', failed);
    // Stop loading on scroll at once. Retrying something that just threw, every time the
    // end of the feed comes back into view, is the storm this feature must not become.
    onlineAutoLoad.failed();
    finalizeOnlineFeed();
    const note = $('#whNote');
    if (note) note.textContent = t('online.error', { e: 'render' });
    return;
  }
  // How many cards actually reached the feed — not how many the sites returned. A page
  // of things we already had changes nothing on screen and has to count as a round that
  // went nowhere, or the bottom of the list would ask again for ever.
  onlineAutoLoad.finished(ONLINE.entries.length - before);
  finalizeOnlineFeed();
}

// ONL-003. Watches the strip below the grid. When it comes into view — with a margin, so
// the next page is on its way before the user hits the very bottom — one more round is
// asked for, under every condition `onlineAutoLoad` insists on.
//
// Deliberately anchored to the element AFTER the grid rather than to any card: the grid
// is virtualized, its cards come and go, and its height is a spacer. This strip is real,
// it is always at the end, and it is the same element that holds the button.
function setupOnlineAutoLoad() {
  const anchor = document.querySelector('.lib-online-more');
  const root = libScrollRoot();
  if (!anchor || !root || typeof IntersectionObserver !== 'function') return;
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    maybeAutoLoadOnline();
  }, { root, rootMargin: '600px 0px' });
  observer.observe(anchor);
  onlineAutoLoadWatch = { observer, anchor };
}

// BUG-048. The watcher reports CHANGES, and a round that adds a few cards without pushing
// the end of the feed out of the zone changes nothing it can see. Measured on the real
// app 2026-09-27: beatrice_(re:zero) under the screen filter stopped at 13 cards with the
// end still in view, no button, and hundreds more on the site. Watching the strip again
// makes it report where the end is NOW, and the usual guard decides.
//
// Only after a round that brought cards. A round that brought nothing shows the button
// instead (`stalled`) — asking again by itself there is the storm ONL-003 guards against.
function recheckOnlineAutoLoad() {
  if (!onlineAutoLoadWatch || onlineAutoLoad.stalled()) return;
  const { observer, anchor } = onlineAutoLoadWatch;
  observer.unobserve(anchor);
  observer.observe(anchor);
}

function maybeAutoLoadOnline() {
  const state = {
    active: LIB.filter === 'online' && ONLINE.view === 'search' && activePage === 'library',
    hasMore: !!INTERNET.resume,
    loading: ONLINE.loading,
    now: Date.now(),
  };
  if (!onlineAutoLoad.shouldLoad(state)) {
    // Refused only because the last round started a moment ago: the end is in view now and
    // will not be reported again by itself, so look once more when the gap is over.
    const wait = onlineAutoLoad.gapLeft(state);
    if (wait > 0) {
      clearTimeout(onlineAutoLoadRetry);
      onlineAutoLoadRetry = setTimeout(recheckOnlineAutoLoad, wait);
    }
    return;
  }
  loadMoreOnline();
}

function setInternetCardThumbnail(card, item) {
  if (!item.thumb) return;
  // ONL-012: the card says whether its site can be loaded straight from here.
  if (item.loadsDirectly) {
    card.style.backgroundImage = `url("${item.thumb}")`;
    return;
  }
  // PERF-008. Та же замена, что и в превью карточки: адрес вместо ожидания данных.
  const url = internetThumbUrl(item);
  if (url) card.style.backgroundImage = `url("${url}")`;
}

function buildInternetCard(item) {
  const card = document.createElement('div');
  card.className = 'lib-card';
  card.dataset.provider = item.provider || '';
  makeLibCardFocusable(card);
  setLibCardAspect(card, item.width && item.height ? item.width / item.height : 1.6);
  card.__galleryItem = galleryItemFromInternet(item);
  contentBlur.bind(card, { item });
  setInternetCardThumbnail(card, item);
  // Use the Library's chip for both animations and videos.
  const motion = window.MediaKind.isOnlineVideo(item)
    ? window.MotionBadge.fromVideo(onlineVideoMetadata.forItem(item)) : window.MotionBadge.fromSite(item);
  window.MotionBadge.sync(card, motion, t);
  const label = [(window.CardCaption && window.CardCaption.text(item)), item.category].filter(Boolean).join(' · ');
  card.setAttribute('aria-label', label || t('online.source'));
  attachOnlineAddButton(card, 'internet', item, () => downloadInternetCard(item, INTERNET.q));
  bindOnlineCardContextMenu(card, 'internet', item);
  attachBookmarkStar(card, 'internet', item);
  card.addEventListener('mouseenter', () => setLibStatus(label || t('online.source')));
  card.addEventListener('click', () => openGalleryFromCard(card, card.__galleryItem));
  return card;
}

// ---------------------------------------------------------------------------
// Page navigation (Home / Settings)
// ---------------------------------------------------------------------------
function showPage(name) {
  const prevPage = activePage;
  const page = document.querySelector('.page');
  const welcome = $('#viewWelcome');
  const leavingWelcome = !!welcome && !welcome.hidden;
  const transitionSnapshot = (!leavingWelcome && typeof window !== 'undefined' && window.PageTransition)
    ? window.PageTransition.begin(prevPage, name)
    : null;
  if (name !== activePage) contentBlur.reset();
  const views = { home: 'viewHome', library: 'viewLibrary', design: 'viewDesign', prefs: 'viewPrefs' };
  const target = views[name] || 'viewHome';
  // All tabs share one .page scroll container, so remember the outgoing tab's
  // position and restore the incoming one — otherwise switching tabs clamps/loses it.
  // BUG-053: while the welcome screen is open the container holds ITS scroll, not the
  // tab's; enterFirstRun already kept the tab's own position, so leave it alone.
  if (page && !leavingWelcome && Object.prototype.hasOwnProperty.call(pageScroll, activePage)) pageScroll[activePage] = page.scrollTop;
  if (page) {
    page.classList.toggle('library-page', name === 'library');
    page.classList.toggle('home-page', name === 'home');
  }
  document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== target; });
  document.querySelectorAll('.navbtn').forEach((b) => {
    b.classList.toggle('active', b.dataset.page === name);
  });
  const gear = $('#btnPrefs');
  if (gear) gear.classList.toggle('active', name === 'prefs');
  activePage = name;
  const endSwitch = diagSpan('renderer', 'page-switch'); // budget span #7

  if (name === 'home') {
    renderHome();
  } else if (name === 'library') {
    // Returning to a Library tab whose view + contents are unchanged reuses the
    // already-rendered grid (keeps scroll + loaded thumbnails). Rebuild only when
    // something actually changed, a live-folder refresh is pending, or it's Online.
    const grid = $('#libGrid');
    const upToDate = grid && grid.childElementCount > 0 && !deferredLiveRefresh.has('library')
      && LIB.filter !== 'online' && libRenderKey() === lastLibRenderKey;
    if (!upToDate) renderLibrary(); // a rebuild (changed view) resets pageScroll.library to 0
    scheduleAllLibraryLayouts();
  } else if (name === 'design') {
    renderPreviews();   // reflect current config
    layoutMonitors();   // stages just became visible — refit thumbnails
  } else if (name === 'prefs') {
    renderEventLog();   // journal is cheap to refresh on every visit
    renderMediaFolderRow(); // DATA-006: where Znada's own copies live right now
    renderTrashSummary(); // LIB-029: fresh count + weight of the trash on every open
  }

  if (page) page.scrollTop = pageScroll[name] || 0;
  if (transitionSnapshot && typeof window !== 'undefined' && window.PageTransition) {
    window.PageTransition.commit(transitionSnapshot, prevPage, name);
  }
  syncHomeCountdownTimer(); // уход с Главной гасит отсчёт, возврат — поднимает
  endSwitch({ label: name });
}

// DATA-006 (settings page): where Znada keeps its own copies. Asked of main rather than
// read out of the config, because the answer includes whether that place is reachable
// right now — a folder on a drive that is not plugged in is a different state from a
// folder that is simply the default one.
let mediaFolderRowRevision = 0;
async function renderMediaFolderRow(known = null) {
  const row = $('#mediaFolderPath');
  if (!row) return;
  const revision = ++mediaFolderRowRevision;
  let state = known;
  if (!state) {
    try { state = await window.api.mediaFolderState(); } catch { state = null; }
    // A newer render may already have received the move result from the dialog.
    if (revision !== mediaFolderRowRevision) return;
  }
  const label = MediaFolder.pathLabel(state);
  row.textContent = label.key ? t(label.key) : label.text;
  row.title = label.key ? '' : label.text;
  row.classList.toggle('media-folder-away', !!state && state.state === 'unavailable');
  // The way back exists only when there is somewhere to come back from.
  const back = $('#btnMediaFolderBack');
  if (back) back.hidden = !(state && state.custom);
}

// LIB-029 (settings page): what the library trash holds — how many records, and how much
// the still-existing files behind them weigh. Main walks its OWN config and stats the files
// in the background (src/library-trash-summary.js); the window only formats the answer, so
// thousands of records never hold the UI. The row's explanation ("files on disk are not
// deleted") stays: the trash does not free space by itself, and the summary must not promise it.
let trashSummaryRevision = 0;

// O(1) change detector for the config-changed refresh. The trash is append-only, and
// eviction at the cap drops the OLDEST group from the front (boundedTrash in
// src/library-store.js), so length plus the identity of the first and last record catches
// every real change — append, restore, undo, eviction — without walking thousands of
// records on every unrelated config broadcast (theme, schedule, …).
function trashSignature(trash) {
  const list = Array.isArray(trash) ? trash : [];
  const edge = (entry) => {
    const item = entry && entry.item;
    if (!item) return '';
    return `${item.id || ''}:${entry.rev || 0}:${entry.removedAt || 0}`;
  };
  return `${list.length}|${edge(list[0])}|${edge(list[list.length - 1])}`;
}

async function renderTrashSummary() {
  const row = $('#trashSummary');
  if (!row) return;
  const revision = ++trashSummaryRevision;
  // Counting is visible: the old number must not look current while main re-stats the files.
  row.textContent = t('library.trashCounting');
  let summary = null;
  try { summary = await window.api.libraryTrashSummary(); } catch { summary = null; }
  // A newer render (page re-opened, trash changed, language switched) owns the row now.
  if (revision !== trashSummaryRevision) return;
  if (!summary || !Number.isFinite(summary.count) || !Number.isFinite(summary.bytes)) {
    // Honest failure, not "0 files": zeros would claim the trash is empty.
    row.textContent = t('library.trashCountFailed');
    return;
  }
  row.textContent = `${t('library.trashFiles', { n: summary.count })} · ${formatFileSize(summary.bytes)}`;
}

// Event journal (settings page): recent background failures/recoveries. Entries store
// i18n KEYS + params, so history re-renders correctly after a language switch.
async function renderEventLog() {
  const list = $('#eventLogList');
  if (!list) return;
  let entries = [];
  try {
    const res = await window.api.eventLogGet();
    entries = (res && res.entries) || [];
  } catch {}
  list.innerHTML = '';
  if (!entries.length) {
    const row = document.createElement('div');
    row.className = 'row';
    const text = document.createElement('div');
    text.className = 'row-text';
    const sub = document.createElement('div');
    sub.className = 'row-sub';
    sub.textContent = t('journal.empty');
    text.appendChild(sub);
    row.appendChild(text);
    list.appendChild(row);
    return;
  }
  for (const en of entries) {
    const row = document.createElement('div');
    row.className = 'row';
    const text = document.createElement('div');
    text.className = 'row-text';
    const title = document.createElement('div');
    title.className = 'row-title';
    const base = t(en.messageKey, en.params || {});
    title.textContent = en.kind === 'recovered'
      ? `✓ ${base} — ${t('journal.recoveredNote')}`
      : `⚠ ${base} — ${t('journal.failedNote')}`;
    const sub = document.createElement('div');
    sub.className = 'row-sub';
    // BUG-056. A bare toLocaleString() formats with the Windows interface language
    // (`app.getLocale()`), so the date disagreed with the row above it whenever the app
    // language was not the Windows one. The locale alone is not the whole answer: with no
    // options CLDR's short numeric pattern renders "24.11.2026, 22:15:00" for uk, ru, de,
    // pl and tr alike, so passing detailsLocale() would keep the row unreadable next to
    // its own title. formatDetailsDate ('Подробнее') already asks for dateStyle/timeStyle,
    // which spells the month out where the language does — the journal uses the same form.
    sub.textContent = formatDetailsDate(en.atMs);
    text.appendChild(title);
    text.appendChild(sub);
    row.appendChild(text);
    list.appendChild(row);
  }
}

// First-run welcome screen (one-time).
// BUG-053: the welcome screen scrolls in the same .page container as the tabs. It opens at
// the top, the tab it covered keeps its own position, and Home after it starts at the top.
function enterFirstRun() {
  if (typeof window !== 'undefined' && window.PageTransition) window.PageTransition.cleanup();
  const page = document.querySelector('.page');
  if (page && Object.prototype.hasOwnProperty.call(pageScroll, activePage)) pageScroll[activePage] = page.scrollTop;
  document.body.classList.add('first-run');
  document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== 'viewWelcome'; });
  if (page) page.scrollTop = 0;
  $('#welcomeLang').value = config.language || 'system';
  setSwitch($('#welcomeAuto'), !!(config.wallpaperSchedule && config.wallpaperSchedule.mode !== 'off'));
  setSwitch($('#welcomeStartup'), config.autostart);
  setSwitch($('#welcomeTheme'), !!(config.themeSchedule && config.themeSchedule.mode !== 'off'));
  updateShortcutButtons();
}

function exitFirstRun() {
  document.body.classList.remove('first-run');
  pageScroll.home = 0;
  showPage('home');
}

// Reflect whether shortcuts already exist: disable the button + show "Created".
async function updateShortcutButtons() {
  let st = { desktop: false, startmenu: false };
  try { st = await window.api.shortcutsStatus(); } catch {}
  const apply = (btn, exists) => {
    if (!btn) return;
    btn.disabled = !!exists;
    btn.classList.toggle('done', !!exists);
    btn.textContent = exists ? t('welcome.shortcutDone') : t('welcome.shortcutsBtn');
  };
  apply($('#welcomeShortcutDesktop'), st.desktop);
  apply($('#welcomeShortcutStart'), st.startmenu);
}

// Home dashboard: current wallpaper per monitor (active theme) + status.
// Кнопка «Сменить обои» на Главной активна, когда есть что листать (слайдшоу включено,
// либо в плейлисте текущей темы ≥2 кадров / есть папка-источник).
function hasNextWallpaper(monitorId = null) {
  if (config.slideshow && config.slideshow.enabled) return true;
  const th = wallTheme();
  const monitorConfigs = monitorId
    ? [config.monitors && config.monitors[monitorId]]
    : Object.values(config.monitors || {});
  for (const m of monitorConfigs) {
    const slot = m && m[th];
    if (!slot || !Array.isArray(slot.itemIds)) continue;
    if (slot.itemIds.length >= 2) return true;
    for (const id of slot.itemIds) {
      const it = (config.library || {})[id];
      if (it && it.type === 'folder') return true;
    }
  }
  return false;
}

function homeMonitorNumber(monitor) {
  return monitorList.findIndex((m) => m.id === monitor.id) + 1;
}

function homePageSize() {
  const stage = $('#homeMonitors');
  const width = stage ? stage.clientWidth : window.innerWidth;
  if (width >= 510) return 3;
  if (width >= 320) return 2;
  return 1;
}

function homeMonitorPages() {
  const perPage = homePageSize();
  const ordered = [...monitorList].sort((a, b) => (a.x - b.x) || (a.y - b.y));
  const primaryIndex = ordered.findIndex((m) => m.primary);
  if (primaryIndex >= 0) {
    const [primary] = ordered.splice(primaryIndex, 1);
    ordered.splice(Math.min(perPage >= 3 ? 1 : 0, ordered.length), 0, primary);
  }
  const pages = [];
  for (let i = 0; i < ordered.length; i += perPage) pages.push(ordered.slice(i, i + perPage));
  return pages.length ? pages : [[]];
}

function homePageLabel(monitors) {
  const numbers = monitors.map(homeMonitorNumber).filter((n) => n > 0).sort((a, b) => a - b);
  if (!numbers.length) return '';
  if (numbers.length === 1) return t('home.monitorSingle', { n: numbers[0] });
  const contiguous = numbers.every((number, index) => index === 0 || number === numbers[index - 1] + 1);
  const range = contiguous ? `${numbers[0]}–${numbers[numbers.length - 1]}` : numbers.join(', ');
  return t('home.monitorRange', { range });
}

function homeAutomationCopy() {
  const slideshow = config.slideshow || {};
  if (slideshow.enabled) {
    // Живая подпись строится ТОЛЬКО из состояния, присланного main.
    const live = window.NextChange && window.NextChange.label(nextChangeState, Date.now());
    if (live) return { title: t('home.automaticChange'), detail: t(live.key, live.params) };
    // До первого ответа main (и если модуль не загрузился) остаётся прежний текст про
    // настройку: он говорит о значении интервала и ничего не обещает про момент.
    if (slideshow.intervalEnabled !== false) {
      return {
        title: t('home.automaticChange'),
        detail: t('home.everyMinutes', { n: Math.max(1, Math.floor(Number(slideshow.intervalMin) || 30)) }),
      };
    }
    return { title: t('home.automaticChange'), detail: t('home.eventTriggers') };
  }

  const schedule = config.wallpaperSchedule || {};
  if (config.separateThemes !== false && schedule.mode && schedule.mode !== 'off') {
    const detailKeys = { system: 'home.followWindows', time: 'home.byTime', sun: 'home.bySun' };
    return { title: t('home.automaticTheme'), detail: t(detailKeys[schedule.mode] || 'home.followWindows') };
  }
  return { title: t('home.manualChange'), detail: t('home.manualControl') };
}

// Отдельно от updateHomeInfo(), потому что отсчёт перерисовывается сам по себе —
// раз в несколько секунд, без участия остальной Главной.
function renderHomeAutomation(automation = homeAutomationCopy()) {
  const title = $('#homeAutoTitle');
  const detail = $('#homeAutoDetail');
  if (!title || !detail) return;
  title.textContent = automation.title;
  detail.textContent = automation.detail;
  syncHomeCountdownTimer();
}

// Шаг перерисовки задаёт main-модуль, а таймер перевзводится после каждой отрисовки:
// как только состояние перестаёт быть отсчётом (пауза, событийный режим, уход с
// Главной, сворачивание в трей), он просто не встаёт заново.
function syncHomeCountdownTimer() {
  if (homeCountdownTimer) { clearTimeout(homeCountdownTimer); homeCountdownTimer = null; }
  const view = $('#viewHome');
  if (!window.NextChange || !view || view.hidden || document.hidden) return;
  const delay = window.NextChange.tickMs(nextChangeState, Date.now());
  if (delay > 0) homeCountdownTimer = setTimeout(() => renderHomeAutomation(), delay);
}

// Момент следующей смены знает только main; при открытии Главной и возврате окна из
// трея переспрашиваем его, чтобы не показывать состояние, устаревшее за время скрытия.
async function refreshNextChange() {
  if (!window.api.getNextChange) return;
  try {
    nextChangeState = await window.api.getNextChange();
  } catch { return; }
  renderHomeAutomation();
}

function updateHomeInfo() {
  const selected = monitorList.find((m) => m.id === homeSelectedMonitorId) || null;
  const title = $('#homeInfoTitle');
  const meta = $('#homeInfoMeta');
  const nextLabel = $('#homeNextLabel');
  const nextButton = $('#btnNextWall');
  const automation = homeAutomationCopy();

  if (selected) {
    const n = homeMonitorNumber(selected);
    title.textContent = t('monitor.label', { n });
    meta.textContent = fmtResolution(selected) + (selected.primary ? ` · ${t('monitor.primary')}` : '');
    nextLabel.textContent = config.singleWallpaper ? t('home.switchAll') : t('home.switchThis');
  } else {
    title.textContent = t('home.allMonitors');
    meta.textContent = t('home.generalMode');
    nextLabel.textContent = t('home.switchAll');
  }

  renderHomeAutomation(automation);
  const targetMonitorId = selected && !config.singleWallpaper ? selected.id : null;
  nextButton.disabled = !hasNextWallpaper(targetMonitorId);
  nextButton.title = nextButton.disabled ? t('home.noNextWallpaper') : t('home.nextWallpaperHint');
}

function sizeHomeDisplays(monitors) {
  const stage = $('#homeMonitors');
  const buttons = [...stage.querySelectorAll('.home-display')];
  if (!buttons.length) return;
  const gapSize = Number.parseFloat(getComputedStyle(stage).columnGap) || 0;
  const gap = buttons.length > 1 ? gapSize * (buttons.length - 1) : 0;
  const availableWidth = Math.max(180, stage.clientWidth - gap - 4);
  const availableHeight = Math.max(120, stage.clientHeight - 16);
  const primaryHeight = Math.min(220, availableHeight * 0.92);
  const dimensions = monitors.map((m) => {
    const aspect = Math.max(0.48, Math.min(2.45, m.h ? m.w / m.h : 16 / 9));
    const height = primaryHeight * (m.primary ? 1 : 0.74);
    return { primary: !!m.primary, aspect, height, width: height * aspect };
  });

  let totalWidth = dimensions.reduce((sum, d) => sum + d.width, 0);
  if (totalWidth < availableWidth) {
    const secondary = dimensions.filter((d) => !d.primary);
    const aspectSum = secondary.reduce((sum, d) => sum + d.aspect, 0);
    const maxSecondaryHeight = primaryHeight * 0.92;
    const sharedGrowth = aspectSum > 0
      ? Math.min(maxSecondaryHeight - primaryHeight * 0.74, (availableWidth - totalWidth) / aspectSum)
      : 0;
    secondary.forEach((d) => {
      d.height += Math.max(0, sharedGrowth);
      d.width = d.height * d.aspect;
    });
    totalWidth = dimensions.reduce((sum, d) => sum + d.width, 0);
  }

  const scale = Math.min(1, availableWidth / Math.max(1, totalWidth));
  buttons.forEach((button, index) => {
    button.style.setProperty('--display-w', `${Math.max(42, Math.round(dimensions[index].width * scale))}px`);
    button.style.setProperty('--display-h', `${Math.max(58, Math.round(dimensions[index].height * scale))}px`);
  });
}

// BUG-035. A preview that stands for the desktop shows what the desktop really shows, and
// for a moving picture that is its FIRST FRAME: Windows sets a still image. So such a
// preview takes the still thumbnail and wears the chip; the file itself would play there
// while the desktop stays still. When live wallpapers arrive (MEDIA-001), this is the rule
// that brings the motion back, not a special case.
//
// The frame is asked for at the picture's own size (a thumbnail is at most 1024), because
// the thumbnail helper scales a small picture UP to the size it is asked for, and "Center"
// and "Tile" would then draw it bigger than the file itself.
const STILL_FRAME_MAX = 1024;

// For a moving picture: its still frame and the chip's answer. For anything else null,
// and the caller draws the file itself exactly as before.
async function stillFrameView(path) {
  if (!path || typeof window.api.mediaMotion !== 'function' || typeof window.api.thumbInfo !== 'function') return null;
  let answer = null;
  try { answer = await window.api.mediaMotion(path); } catch { return null; }
  const motion = window.MotionBadge.fromLocal(answer);
  if (!motion) return null;
  const side = Math.max(Number(answer.width) || 0, Number(answer.height) || 0);
  const size = side > 0 ? Math.min(STILL_FRAME_MAX, side) : STILL_FRAME_MAX;
  let url = '';
  try {
    const info = await window.api.thumbInfo(path, size, size);
    url = (info && info.url) || '';
  } catch { url = ''; }
  return { url, motion };
}

async function homeWallpaperView(monitor) {
  if (!monitor) return { url: '', motion: null };
  const cacheKey = `${monitor.id}|${wallTheme()}`;
  const path = await window.api.currentImage(monitor.id, wallTheme());
  let view = { url: '', motion: null };
  if (path) {
    const frame = await stillFrameView(path);
    view = { url: (frame && frame.url) || await window.api.fileUrl(path), motion: frame ? frame.motion : null, path };
  }
  homeWallpaperCache.set(cacheKey, view);
  return view;
}

function applyHomeDisplayWallpaper(wallpaper, view) {
  const url = view && view.url;
  contentBlur.bind(wallpaper.closest('.home-display') || wallpaper, { path: (view && view.path) || '' }, wallpaper, true);
  const empty = wallpaper.parentElement.querySelector('.home-display-empty');
  const labels = wallpaper.parentElement.querySelector('.home-display-labels');
  if (labels) window.MotionBadge.sync(labels, url ? view.motion : null, t, { inline: true });
  if (!url) {
    wallpaper.style.backgroundImage = '';
    wallpaper.classList.add('empty');
    if (empty) empty.hidden = false;
    return;
  }
  const css = STYLE_CSS[config.style] || STYLE_CSS.fill;
  wallpaper.style.backgroundImage = `url("${url}")`;
  wallpaper.style.backgroundSize = css.size;
  wallpaper.style.backgroundRepeat = css.repeat;
  wallpaper.style.backgroundPosition = css.position;
  wallpaper.classList.remove('empty');
  if (empty) empty.hidden = true;
}

async function loadHomeDisplayWallpaper(monitor, wallpaper, version) {
  try {
    const view = await homeWallpaperView(monitor);
    if (version !== homeRenderVersion || !wallpaper.isConnected) return;
    applyHomeDisplayWallpaper(wallpaper, view);
  } catch {
    if (version === homeRenderVersion && wallpaper.isConnected) applyHomeDisplayWallpaper(wallpaper, null);
  }
}

async function updateHomeBackdrop() {
  const version = ++homeBackdropVersion;
  const selected = monitorList.find((m) => m.id === homeSelectedMonitorId);
  const primary = monitorList.find((m) => m.primary) || monitorList[0];
  try {
    const { url } = await homeWallpaperView(selected || primary);
    if (version !== homeBackdropVersion) return;
    $('#homeBackdrop').style.backgroundImage = url ? `url("${url}")` : '';
  } catch {
    if (version === homeBackdropVersion) $('#homeBackdrop').style.backgroundImage = '';
  }
}

function selectHomeMonitor(monitorId) {
  homeSelectedMonitorId = monitorId;
  document.querySelectorAll('.home-display').forEach((button) => {
    const selected = button.dataset.monitorId === monitorId;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });
  updateHomeInfo();
  updateHomeBackdrop();
}

function renderHomePager(pages) {
  const pager = $('#homePager');
  const scene = $('#homeScene');
  pager.setAttribute('aria-label', t('home.monitorPages'));
  const lastPage = Math.max(0, pages.length - 1);
  homePage = Math.max(0, Math.min(homePage, lastPage));
  pager.innerHTML = '';
  const hasPager = pages.length > 1;
  pager.hidden = !hasPager;
  scene.classList.toggle('has-pager', hasPager);
  if (!hasPager) return;

  const left = document.createElement('div');
  left.className = 'home-pager-side';
  if (homePage > 0) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `‹ ${homePageLabel(pages[homePage - 1])}`;
    button.addEventListener('click', () => { homePage--; homeSelectedMonitorId = null; renderHome(); });
    left.appendChild(button);
  } else {
    const current = document.createElement('span');
    current.className = 'current';
    current.textContent = homePageLabel(pages[homePage]);
    left.appendChild(current);
  }

  const dots = document.createElement('div');
  dots.className = 'home-page-dots';
  pages.forEach((_, index) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'home-page-dot' + (index === homePage ? ' active' : '');
    dot.title = t('home.pageLabel', { n: index + 1 });
    dot.setAttribute('aria-label', dot.title);
    dot.addEventListener('click', () => { homePage = index; homeSelectedMonitorId = null; renderHome(); });
    dots.appendChild(dot);
  });

  const right = document.createElement('div');
  right.className = 'home-pager-side';
  if (homePage < lastPage) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${homePageLabel(pages[homePage + 1])} ›`;
    button.addEventListener('click', () => { homePage++; homeSelectedMonitorId = null; renderHome(); });
    right.appendChild(button);
  } else if (homePage > 0) {
    const current = document.createElement('span');
    current.className = 'current';
    current.textContent = homePageLabel(pages[homePage]);
    right.appendChild(current);
  }

  pager.append(left, dots, right);
}

function renderHome() {
  if (!config) return;
  const version = ++homeRenderVersion;
  const wrap = $('#homeMonitors');
  const pages = homeMonitorPages();
  const selectedPage = homeSelectedMonitorId
    ? pages.findIndex((page) => page.some((monitor) => monitor.id === homeSelectedMonitorId))
    : -1;
  homePage = selectedPage >= 0 ? selectedPage : Math.max(0, Math.min(homePage, pages.length - 1));
  const visibleMonitors = pages[homePage];
  wrap.innerHTML = '';

  if (!visibleMonitors.length) {
    wrap.innerHTML = `<div class="home-empty">${t('home.noMonitors')}</div>`;
  } else {
    visibleMonitors.forEach((monitor) => {
      const n = homeMonitorNumber(monitor);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'home-display'
        + (monitor.w < monitor.h ? ' portrait' : '')
        + (monitor.id === homeSelectedMonitorId ? ' selected' : '');
      button.dataset.monitorId = monitor.id;
      button.title = t('home.monitorDetails', { n });
      button.setAttribute('aria-pressed', monitor.id === homeSelectedMonitorId ? 'true' : 'false');
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        selectHomeMonitor(monitor.id);
      });

      const screen = document.createElement('span');
      screen.className = 'home-display-screen';
      const wallpaper = document.createElement('span');
      wallpaper.className = 'home-display-wallpaper empty';
      const empty = document.createElement('span');
      empty.className = 'home-display-empty';
      empty.textContent = t('home.noWallpaper');
      const cacheKey = `${monitor.id}|${wallTheme()}`;
      const hasCachedWallpaper = homeWallpaperCache.has(cacheKey);
      const cachedWallpaper = homeWallpaperCache.get(cacheKey) || null;
      empty.hidden = !hasCachedWallpaper || !!(cachedWallpaper && cachedWallpaper.url);
      // The label and, for a moving picture, the chip beside it (BUG-035).
      const labels = document.createElement('span');
      labels.className = 'home-display-labels';
      const label = document.createElement('span');
      label.className = 'home-display-label';
      label.textContent = t('monitor.label', { n }) + (monitor.primary ? ` · ${t('monitor.primary')}` : '');
      labels.appendChild(label);
      screen.append(wallpaper, empty, labels);
      if (cachedWallpaper && cachedWallpaper.url) applyHomeDisplayWallpaper(wallpaper, cachedWallpaper);

      button.appendChild(screen);
      wrap.appendChild(button);
      loadHomeDisplayWallpaper(monitor, wallpaper, version);
    });
  }

  renderHomePager(pages);
  sizeHomeDisplays(visibleMonitors);
  updateHomeInfo();
  updateHomeBackdrop();
  renderHomeRecent();
}

// Fetch more than fit one row; layoutHomeRecentRow() shows as many as fill the width and
// hides the rest, so the visible count adapts to the window instead of being a fixed 5.
const HOME_RECENT_LIMIT = 15;
let homeRecentRenderVersion = 0;

function homeRecentItems() {
  return Object.values((config && config.library) || {})
    .filter((item) => item && item.type === 'image' && item.path)
    .sort((a, b) => (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0)
      || (Number(b.modifiedAt) || 0) - (Number(a.modifiedAt) || 0)
      || baseName(a.path).localeCompare(baseName(b.path)))
    .slice(0, HOME_RECENT_LIMIT);
}

function openRecentLibrary() {
  closeLibPopup();
  clearSelection();
  LIB.filter = 'all';
  LIB.sort = 'added';
  LIB.q = '';
  exitFolderState();
  const search = $('#libSearch'); if (search) search.value = '';
  const sort = $('#libSort'); if (sort) sort.value = 'added';
  showPage('library');
  const page = document.querySelector('.page');
  if (page) page.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderHomeRecentItems(items, version) {
  const grid = $('#homeRecentGrid');
  const empty = $('#homeRecentEmpty');
  const all = $('#homeRecentAll');
  if (!grid || !empty || !all) return;
  grid.innerHTML = '';
  grid.hidden = items.length === 0;
  empty.hidden = items.length > 0;
  all.hidden = items.length === 0;

  items.forEach((item) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'home-recent-card';
    // MEDIA-003: a video here cannot be assigned, so its click opens it in the shared viewer.
    const isVideo = window.MediaKind.isVideoPath(item.path);
    card.title = isVideo ? t('video.openHint') : t('home.recentAssignHint');
    card.dataset.pathKey = normPathKey(item.path);
    card.style.setProperty('--ar', '1.6'); // real aspect fills in from thumbAspects below

    const preview = document.createElement('span');
    preview.className = 'home-recent-preview';
    const placeholder = document.createElement('span');
    placeholder.className = 'home-recent-placeholder';
    placeholder.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m5.5 17 4-4.5 3 3 2.4-2.5 3.6 4"/><circle cx="15.5" cy="8.5" r="1.5"/></svg>';
    preview.appendChild(placeholder);

    // Caption-less: just the thumbnail. Authors are rarely available (most online images
    // carry none) and downloaded file names are random hashes, so any caption looked
    // inconsistent — a clean thumbnail grid reads better.
    card.appendChild(preview);
    contentBlur.bind(card, { path: item.path }, preview, true);
    card.addEventListener('click', () => {
      if (isVideo) { openGalleryViewer([galleryItemFromPath(item.path)]); return; }
      // Open the assign menu on the existing card; an ephemeral folder image is
      // materialized into the pool only when the user commits an action in the menu
      // (so merely opening it no longer reorders "recently added" or leaves strays).
      if (!item.ephemeral) { openAssignMenu(item, card); return; }
      const record = localSelectionRecord(item.path, 'image');
      openAssignMenu(null, card, async () => {
        const res = await window.api.libraryMaterialize(item.path, 'image');
        config = (res && res.config) || config;
        return res && res.id ? config.library[res.id] : null;
      }, { assignmentRecord: record, remove: false });
    });
    grid.appendChild(card);

    thumbWithMotion(item.path, 360, 220).then((info) => {
      if (version !== homeRecentRenderVersion || !card.isConnected || (!info.url && !info.video)) return;
      if (info.url) preview.style.backgroundImage = `url("${info.url}")`;
      preview.classList.add('loaded');
      const media = localCardMedia(info); // MEDIA-002
      window.MotionBadge.sync(preview, media.chip, t);
      window.MotionHover.mark(preview, item.path, !!media.moving); // LIB-017
    });
  });

  // Fit the row to the container width right away with the fallback aspect, then refine once
  // the real aspect ratios arrive. Each card keeps its true proportions (no cropping) and the
  // row height is chosen so the cards fill the full width — no empty gap on the right.
  layoutHomeRecentRow();
  if (!grid.__recentResizeObserver && typeof ResizeObserver === 'function') {
    grid.__recentResizeObserver = new ResizeObserver(() => layoutHomeRecentRow());
    grid.__recentResizeObserver.observe(grid);
  }

  if (items.length && typeof window.api.thumbAspects === 'function') {
    window.api.thumbAspects(items.map((it) => ({ path: it.path })), 360, 220).then((res) => {
      if (version !== homeRecentRenderVersion) return;
      const byPath = new Map((Array.isArray(res) ? res : [])
        .map((r) => [normPathKey(r && r.path), Number(r && r.aspect) || 0]));
      grid.querySelectorAll('.home-recent-card').forEach((card) => {
        const ar = byPath.get(card.dataset.pathKey);
        if (ar > 0) card.style.setProperty('--ar', ar.toFixed(4));
      });
      layoutHomeRecentRow(); // real aspects known → re-fit the row to the width
    }).catch(() => {});
  }
}

// Compact justified single row: keep the cards near a small target height and show as many
// as fill the width (dynamic count, not a fixed 5), then scale the row so they fill it
// exactly. Each card keeps its true aspect ratio — the wallpaper is never cropped.
const HOME_RECENT_TARGET_H = 118;
function layoutHomeRecentRow() {
  const grid = $('#homeRecentGrid');
  if (!grid || grid.hidden) return;
  const all = Array.from(grid.querySelectorAll('.home-recent-card'));
  if (!all.length) return;
  const width = grid.clientWidth;
  if (width <= 0) return;
  const gap = 11;
  // Greedily take cards (at their true aspect) until the next one would overflow the row.
  const shown = [];
  let used = 0;
  for (const c of all) {
    const ar = parseFloat(c.style.getPropertyValue('--ar')) || 1.6;
    const w = ar * HOME_RECENT_TARGET_H + 2; // card width at the target height (+ borders)
    const next = used + w + (shown.length ? gap : 0);
    if (shown.length && next > width) break;
    shown.push({ c, ar });
    used = next;
  }
  const shownSet = new Set(shown.map((x) => x.c));
  all.forEach((c) => { c.style.display = shownSet.has(c) ? '' : 'none'; });
  // Scale the shown row so it fills the width exactly (justified, no cropping, no gap).
  const sumAR = shown.reduce((sum, x) => sum + x.ar, 0);
  const avail = width - gap * (shown.length - 1) - 2 * shown.length;
  const h = avail > 0 && sumAR > 0
    ? Math.max(90, Math.min(150, Math.floor(avail / sumAR))) : HOME_RECENT_TARGET_H;
  grid.style.setProperty('--rowH', `${h}px`);
}

function renderHomeRecent() {
  deferredLiveRefresh.consume('home');
  const version = ++homeRecentRenderVersion;
  renderHomeRecentItems(homeRecentItems(), version);
  if (typeof window.api.libraryRecent !== 'function') return;
  window.api.libraryRecent(HOME_RECENT_LIMIT).then((res) => {
    if (version !== homeRecentRenderVersion) return;
    renderHomeRecentItems((res && Array.isArray(res.items)) ? res.items : homeRecentItems(), version);
  }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Updates (Squirrel via main). Status text + a button that checks, then turns
// into "Restart" once an update is downloaded. On dev/portable (unsupported)
// the button opens the Releases page instead.
// ---------------------------------------------------------------------------
let lastUpdate = { state: 'idle', supported: true };
const UPDATE_STATUS_KEY = {
  idle: 'prefs.updateIdle', checking: 'prefs.updateChecking',
  downloading: 'prefs.updateDownloading', ready: 'prefs.updateReady',
  none: 'prefs.updateNone', error: 'prefs.updateError',
};
function renderUpdate(st) {
  if (st) lastUpdate = st;
  const btn = $('#btnCheckUpdate');
  const status = $('#updateStatus');
  if (!btn || !status) return;
  const state = lastUpdate.state || 'idle';
  status.textContent = t(UPDATE_STATUS_KEY[state] || 'prefs.updateIdle');
  const busy = state === 'checking' || state === 'downloading';
  if (state === 'ready') {
    btn.textContent = t('prefs.updateRestart');
    btn.classList.add('suggested');
    btn.disabled = false;
  } else {
    btn.textContent = t('prefs.updateCheck');
    btn.classList.remove('suggested');
    btn.disabled = busy;
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
// LIB-017. One card at a time plays its moving picture while the pointer rests on it.
// Only local files: an online card would download the whole file for a hover (owner,
// 2026-10-09). Hosts opt in through MotionHover.mark, next to the chip.
function installMotionHover() {
  const controller = window.MotionHover.create({
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id),
    resolveUrl: (p) => window.api.fileUrl(p),
    reducedMotion: () => typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  });
  window.MotionHover.install(document, controller);
}

async function init() {
  installMotionHover();
  // LIB-019. One app-styled question for every surface requesting confirmation.
  // Subscribe before the first IPC await so no question is lost during startup.
  if (window.api.onLibraryRemovalQuestion) {
    const removalDialog = LibraryRemovalDialog.create({
      document,
      reply: (id, confirmed) => window.api.libraryRemovalAnswer(id, confirmed),
    });
    window.api.onLibraryRemovalQuestion(removalDialog.show);
    window.api.onLibraryRemovalQuestionClosed(removalDialog.dismiss);
  }
  config = await window.api.getConfig();
  contentBlur.install();
  if (window.api.onContentBlurReset) window.api.onContentBlurReset(contentBlur.reset);
  hydrateOnlineFromConfig();
  currentTheme = await window.api.getTheme();
  currentWallpaperTheme = await window.api.getWallpaperTheme();
  await loadI18n();
  applyI18n();
  applyThemeToUI(currentTheme);
  // BUG-021. Every <select> keeps its value, its options and its `change` event; only
  // the popup Windows used to draw is replaced. Attaching once here covers all of them
  // — none is created later, and applyI18n rewrites option text in place.
  SelectPopup.attachAll(document);
  setMonitors(await window.api.getMonitors());
  await renderConfig();
  if (!config.firstRunDone) enterFirstRun();
  else showPage('home');

  refreshNextChange();

  window.api.getReleaseInfo().then((info) => {
    RELEASE_INFO = info || null;
    renderAboutVersion();
  });
  $('#btnWhatsNew').addEventListener('click', openWhatsNew);
  $('#btnWhatsNew').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    openWhatsNew();
  });

  window.api.getUpdateState().then(renderUpdate);
  initSmartPanel();

  // ---- page navigation ----
  document.querySelectorAll('.navbtn').forEach((b) => {
    // Blur after a mouse click so the tab doesn't keep keyboard focus — otherwise pressing a
    // modifier (e.g. Shift for range-select) would light up its focus ring out of nowhere.
    b.addEventListener('click', () => { openPageOrTop(b.dataset.page); b.blur(); });
  });
  $('#btnPrefs').addEventListener('click', (e) => {
    // BUG-041. Та же кнопка закрывает. Запоминаем вкладку ДО перехода — после
    // showPage('prefs') activePage уже 'prefs', и возвращаться будет некуда.
    if (activePage !== 'prefs') pageBeforePrefs = activePage;
    showPage(gearTargetPage(activePage, pageBeforePrefs));
    e.currentTarget.blur();
  });

  // ---- home: switch to the next wallpaper now ----
  const btnNextWall = $('#btnNextWall');
  if (btnNextWall) btnNextWall.addEventListener('click', async () => {
    btnNextWall.disabled = true;
    try {
      const res = await window.api.nextWallpaper(config.singleWallpaper ? null : homeSelectedMonitorId);
      config = (res && res.config) || res || config;
      // «Switched» only when it really switched; otherwise say what went wrong.
      if (!toastApplyError(res && res.apply)) toast(t('toast.nextWallpaper'));
    } finally {
      setTimeout(() => { renderHome(); renderPreviews(); }, 350);
    }
  });

  const recentAll = $('#homeRecentAll');
  if (recentAll) recentAll.addEventListener('click', openRecentLibrary);
  const recentAdd = $('#homeRecentAdd');
  if (recentAdd) recentAdd.addEventListener('click', async () => {
    recentAdd.disabled = true;
    try {
      const res = await window.api.libraryAddImages();
      config = (res && res.config) || config;
      renderHome();
      if (res && res.added > 0) toast(t('toast.photosAdded', { n: res.added }));
    } finally {
      recentAdd.disabled = false;
    }
  });

  $('#homeScene').addEventListener('click', (event) => {
    if (!homeSelectedMonitorId) return;
    if (event.target !== event.currentTarget && event.target !== $('#homeMonitors')) return;
    selectHomeMonitor(null);
  });

  // ---- settings: quit the app ----
  $('#btnQuit').addEventListener('click', () => window.api.quitApp());

  // ---- settings: open the project website ----
  $('#btnWebsite').addEventListener('click', () => window.api.openWebsite());

  // ---- settings: usage statistics (opt-in placeholder) ----
  $('#swTelemetry').addEventListener('click', async () => {
    const on = $('#swTelemetry').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swTelemetry'), on);
    config = await window.api.setConfig({ telemetry: on });
  });

  $('#swGameMode').addEventListener('click', async () => {
    const on = $('#swGameMode').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swGameMode'), on);
    config = await window.api.setConfig({ gameModeBlock: on });
    renderConfig();
    toast(on ? t('toast.gameModeOn') : t('toast.gameModeOff'));
  });

  // ---- settings: Windows notifications for background failures (T2) ----
  const swNotifyFail = $('#swNotifyFail');
  if (swNotifyFail) swNotifyFail.addEventListener('click', async () => {
    const on = swNotifyFail.getAttribute('aria-checked') !== 'true';
    setSwitch(swNotifyFail, on);
    config = await window.api.setConfig({ notifyOnFailure: on });
  });

  // ---- settings: event journal (T3) ----
  const btnClearEventLog = $('#btnClearEventLog');
  if (btnClearEventLog) btnClearEventLog.addEventListener('click', async () => {
    try { await window.api.eventLogClear(); } catch {}
    renderEventLog();
  });

  // ---- settings: library trash ----
  // The trash lives here rather than in the library rail: it is not a place you work
  // in, and standing next to "All"/"Favourites"/"Folders" it read as one (LIB-005).
  const btnOpenRemoved = $('#btnOpenRemoved');
  if (btnOpenRemoved) btnOpenRemoved.addEventListener('click', () => {
    LIB.filter = 'removed';
    LIB.tags = []; LIB.tagMenu = ''; LIB.availableTags = null;
    LIB.folderPath = '';
    LIB.q = '';
    const search = $('#libSearch');
    if (search) search.value = '';
    showPage('library');
    renderLibrary();
  });

  // ---- settings: library check (LIB-030) ----
  const swDuplicateCheck = $('#swDuplicateCheck');
  if (swDuplicateCheck) swDuplicateCheck.addEventListener('click', async () => {
    const on = swDuplicateCheck.getAttribute('aria-checked') !== 'true';
    setSwitch(swDuplicateCheck, on);
    config = await window.api.setConfig({ libraryChecks: { duplicates: on } });
    renderConfig();
  });
  const btnOpenDuplicates = $('#btnOpenDuplicates');
  if (btnOpenDuplicates) btnOpenDuplicates.addEventListener('click', () => openDuplicatesView());
  if (window.api.onLibraryChecks) window.api.onLibraryChecks((summary) => applyLibraryChecks(summary));
  // LIB-031. What the library holds changed (a pass learned more, a photo came or went).
  if (window.api.onLibraryHaveChanged) window.api.onLibraryHaveChanged(() => ONLINE_HAVE.refresh());
  if (window.api.libraryChecksState) {
    window.api.libraryChecksState().then((summary) => applyLibraryChecks(summary)).catch(() => {});
  }
  // A find made while the window was in the tray is announced when it comes back.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) announceDuplicates(); });

  // ---- settings: the folder Znada keeps its own copies in (DATA-006) ----
  // The row shows where they are now; the button runs the whole flow — pick, ask, move,
  // report — in one window, because changing this setting IS a move.
  const btnMediaFolder = $('#btnMediaFolder');
  const btnMediaFolderBack = $('#btnMediaFolderBack');
  // Both buttons run the same window; "back" only skips the picker. Both are disabled while
  // it is being set up, so a double click cannot open two; once shown, its backdrop covers them.
  const openMediaMove = async (appFolder) => {
    for (const button of [btnMediaFolder, btnMediaFolderBack]) if (button) button.disabled = true;
    try {
      await MediaFolder.openMoveDialog({
        t,
        formatSize: formatFileSize,
        api: window.api,
        toast,
        appFolder,
        onState: (state) => renderMediaFolderRow(state),
      });
    } finally {
      for (const button of [btnMediaFolder, btnMediaFolderBack]) if (button) button.disabled = false;
      renderMediaFolderRow();
    }
  };
  if (btnMediaFolder) btnMediaFolder.addEventListener('click', () => openMediaMove(false));
  if (btnMediaFolderBack) btnMediaFolderBack.addEventListener('click', () => openMediaMove(true));

  // ---- settings: re-open the welcome screen ----
  $('#btnShowWelcome').addEventListener('click', () => enterFirstRun());

  // ---- settings: check for / install updates ----
  $('#btnCheckUpdate').addEventListener('click', async () => {
    const cur = await window.api.getUpdateState();
    if (cur.state === 'ready') { window.api.installUpdate(); return; }
    const res = await window.api.checkForUpdates();
    if (!res || res.supported === false) {
      // dev / portable build (no Squirrel) — send the user to the Releases page
      toast(t('toast.updateManual'));
      window.api.openReleases();
    }
  });

  // ---- language ----
  $('#selLang').addEventListener('change', async () => {
    config = await window.api.setConfig({ language: $('#selLang').value });
    await loadI18n();
    refreshTexts();
  });

  // ---- first-run welcome ----
  $('#welcomeLang').addEventListener('change', async () => {
    config = await window.api.setConfig({ language: $('#welcomeLang').value });
    await loadI18n();
    refreshTexts();
    $('#welcomeLang').value = config.language || 'system';
  });
  $('#welcomeAuto').addEventListener('click', async () => {
    const on = $('#welcomeAuto').getAttribute('aria-checked') !== 'true';
    setSwitch($('#welcomeAuto'), on);
    config = await window.api.setConfig({
      wallpaperSchedule: { ...(config.wallpaperSchedule || {}), mode: on ? 'system' : 'off' }
    });
    currentWallpaperTheme = await window.api.getWallpaperTheme();
  });
  $('#welcomeStartup').addEventListener('click', async () => {
    const on = $('#welcomeStartup').getAttribute('aria-checked') !== 'true';
    setSwitch($('#welcomeStartup'), on);
    await window.api.setAutostart(on);
    config.autostart = on;
  });
  $('#welcomeTheme').addEventListener('click', async () => {
    const on = $('#welcomeTheme').getAttribute('aria-checked') !== 'true';
    setSwitch($('#welcomeTheme'), on);
    const sch = { ...(config.themeSchedule || {}), mode: on ? 'time' : 'off' };
    config = await window.api.setConfig({ themeSchedule: sch });
  });
  $('#welcomeShortcutDesktop').addEventListener('click', async () => {
    await window.api.createShortcuts('desktop');
    await updateShortcutButtons();
    toast(t('toast.shortcutsDone'));
  });
  $('#welcomeShortcutStart').addEventListener('click', async () => {
    await window.api.createShortcuts('startmenu');
    await updateShortcutButtons();
    toast(t('toast.shortcutsDone'));
  });
  $('#welcomeStart').addEventListener('click', async () => {
    config = await window.api.setConfig({ firstRunDone: true });
    renderConfig(); // sync the main settings controls with welcome choices
    exitFirstRun();
  });

  $('#themeIndicator').addEventListener('click', async () => {
    const override = await window.api.cycleThemeOverride();
    config.themeOverride = override;
    applyThemeToUI(currentTheme); // Update tooltip immediately
  });

  // shortcut to Library to pick wallpapers when the monitor preview is empty
  ['#previewLight', '#previewDark'].forEach((sel) => {
    const el = $(sel);
    if (el) {
      // SLIDE-001. Bound once, here, rather than on every redraw: the element survives
      // redraws and only its `data-bg-path` changes, so the menu reads the current
      // picture at the moment it opens instead of one captured earlier.
      bindPreviewContextMenu(el, sel === '#previewDark' ? 'dark' : 'light');
      el.addEventListener('click', () => {
        if (el.classList.contains('empty')) {
          showPage('library');
        }
      });
    }
  });

  // Independent wallpaper day/night trigger.
  async function saveWallpaperSchedule(announce) {
    const sch = {
      mode: $('#selWallpaperMode').value,
      lightStart: $('#wallpaperLightStart').value || '07:00',
      darkStart: $('#wallpaperDarkStart').value || '20:00',
    };
    config = await window.api.setConfig({ wallpaperSchedule: sch });
    currentWallpaperTheme = await window.api.getWallpaperTheme();
    renderWallpaperSchedule();
    applyThemeToUI(currentTheme);
    renderHome();
    if (announce) toast(t('toast.wallpaperScheduleUpdated'));
  }
  $('#selWallpaperMode').addEventListener('change', () => saveWallpaperSchedule(true));
  $('#wallpaperLightStart').addEventListener('change', () => saveWallpaperSchedule(false));
  $('#wallpaperDarkStart').addEventListener('change', () => saveWallpaperSchedule(false));

  // separate day/night wallpapers (Znada's signature) vs. one unified wallpaper list.
  // Turning it off hides the dark slot in the UI but KEEPS its data; main re-applies
  // wallpapers from the now-active slot immediately (set-config side effect).
  $('#swSeparate').addEventListener('click', async () => {
    const on = $('#swSeparate').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swSeparate'), on);
    config = await window.api.setConfig({ separateThemes: on });
    currentWallpaperTheme = await window.api.getWallpaperTheme();
    updateSeparateThemesUI();
    applyThemeToUI(currentTheme); // re-aim the active-slot outline
    renderPreviews();
    renderHome();
  });

  // one wallpaper for all monitors (vs. a separate pair per monitor)
  $('#swSingle').addEventListener('click', async () => {
    const on = $('#swSingle').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swSingle'), on);
    config = await window.api.setConfig({ singleWallpaper: on });
    buildMonitorMap();   // show/hide the monitor map
    renderPreviews();    // previews now reflect global vs per-monitor
    renderHome();
    const applied = await window.api.applyNow();
    // The toggle itself succeeded; an apply error outranks the toggle toast
    // (an empty slot is fine — nothing to re-apply yet).
    if (!toastApplyError(applied, { ignoreNoWallpaper: true })) {
      toast(on ? t('toast.singleOn') : t('toast.singleOff'));
    }
  });

  $('#swStartup').addEventListener('click', async () => {
    const on = $('#swStartup').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swStartup'), on);
    await window.api.setAutostart(on);
    renderHome();
    toast(on ? t('toast.startupOn') : t('toast.startupOff'));
  });

  // start minimized to tray (only affects the autostart launch; decoupled from it)
  $('#swStartMin').addEventListener('click', async () => {
    const on = $('#swStartMin').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swStartMin'), on);
    await window.api.setStartMinimized(on);
    config.startMinimized = on;
    toast(on ? t('toast.startMinOn') : t('toast.startMinOff'));
  });

  // style select — applies live
  $('#selStyle').addEventListener('change', async (e) => {
    config = await window.api.setConfig({ style: e.target.value });
    applyPreviewStyle();
    renderHome();
    const res = await window.api.applyNow();
    if (res && res.ok) toast(t('toast.styleUpdated'));
    else toastApplyError(res, { ignoreNoWallpaper: true }); // no wallpaper yet → silence, as before
  });

  // viewer background select — live (the open viewer, if any, updates via gallery-background)
  $('#selViewerBackground').addEventListener('change', async (e) => {
    config = await window.api.setConfig({ viewerBackground: e.target.value });
  });

  // slideshow controls (live)
  $('#swSlideshow').addEventListener('click', async () => {
    const on = $('#swSlideshow').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swSlideshow'), on);
    config = await window.api.setSlideshow({ enabled: on });
    updateSlideshowControls();
    renderHome();
    toast(on ? t('toast.slideshowOn') : t('toast.slideshowOff'));
  });
  $('#slideInterval').addEventListener('change', async () => {
    let v = parseInt($('#slideInterval').value, 10);
    if (!Number.isFinite(v) || v < 1) v = 30;
    config = await window.api.setSlideshow({ intervalMin: v });
    $('#slideInterval').value = config.slideshow.intervalMin;
    updateSlideshowControls();
    renderHome();
  });
  $('#selSlideOrder').addEventListener('change', async () => {
    config = await window.api.setSlideshow({ order: $('#selSlideOrder').value });
  });
  $('#swSlideInterval').addEventListener('click', async () => {
    const on = $('#swSlideInterval').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swSlideInterval'), on);
    config = await window.api.setSlideshow({ intervalEnabled: on });
    updateSlideshowControls();
    renderHome();
  });

  // Slideshow event triggers (startup, wake from sleep, optional stealth delay)
  $('#swTriggerStartup').addEventListener('click', async () => {
    const on = $('#swTriggerStartup').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swTriggerStartup'), on);
    config = await window.api.setConfig({ triggers: { ...config.triggers, onStartup: on } });
    updateSlideshowControls();
  });
  $('#swTriggerWakeup').addEventListener('click', async () => {
    const on = $('#swTriggerWakeup').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swTriggerWakeup'), on);
    config = await window.api.setConfig({ triggers: { ...config.triggers, onWakeup: on } });
    updateSlideshowControls();
  });
  $('#swTriggerStealth').addEventListener('click', async () => {
    const on = $('#swTriggerStealth').getAttribute('aria-checked') !== 'true';
    setSwitch($('#swTriggerStealth'), on);
    const stealth = { ...currentStealth(), enabled: on };
    config = await window.api.setConfig({ triggers: { ...config.triggers, stealth } });
    updateSlideshowControls();
  });
  async function setStealthScope(key, on) {
    const stealth = { ...currentStealth(), [key]: !!on };
    config = await window.api.setConfig({ triggers: { ...config.triggers, stealth } });
    updateSlideshowControls();
  }
  document.querySelectorAll('[data-stealth-scope]').forEach((cb) => {
    cb.addEventListener('change', async (e) => {
      await setStealthScope(e.target.dataset.stealthScope, e.target.checked);
    });
  });

  async function saveSharedCoordinates(lat, lng) {
    const sch = { ...(config.themeSchedule || {}), lat, lng };
    config = await window.api.setConfig({ themeSchedule: sch });
    renderSharedCoordinates();
  }

  // theme schedule (Znada switches the Windows theme itself)
  async function saveThemeSchedule(announce) {
    const sch = {
      ...(config.themeSchedule || {}),
      mode: $('#selThemeMode').value,
      lightStart: $('#lightStart').value || '07:00',
      darkStart: $('#darkStart').value || '20:00',
    };
    config = await window.api.setConfig({ themeSchedule: sch });
    $('#themeTimes').hidden = (sch.mode !== 'time');
    $('#themeSun').hidden = (sch.mode !== 'sun');
    if (announce) toast(sch.mode === 'off' ? t('toast.scheduleOff') : t('toast.scheduleOn'));
  }
  $('#selThemeMode').addEventListener('change', () => saveThemeSchedule(true));
  $('#lightStart').addEventListener('change', () => saveThemeSchedule(false));
  $('#darkStart').addEventListener('change', () => saveThemeSchedule(false));
  for (const [latSel, lngSel] of [['#latInput', '#lngInput'], ['#wallpaperLatInput', '#wallpaperLngInput']]) {
    $(latSel).addEventListener('change', () => saveSharedCoordinates($(latSel).value.trim(), $(lngSel).value.trim()));
    $(lngSel).addEventListener('change', () => saveSharedCoordinates($(latSel).value.trim(), $(lngSel).value.trim()));
  }

  async function detectCoordinates(buttonSel, statusSel) {
    const btn = $(buttonSel);
    const status = $(statusSel);
    btn.disabled = true;
    status.textContent = t('theme.autoCoordsChecking') || '...';
    const res = await window.api.detectLocation();
    btn.disabled = false;
    if (res.ok) {
      await saveSharedCoordinates(String(res.lat), String(res.lng));
      const success = t('theme.autoCoordsSuccess', { city: res.city, lat: parseFloat(res.lat).toFixed(2), lng: parseFloat(res.lng).toFixed(2) });
      for (const id of ['#lblCoordsStatus', '#lblWallpaperCoordsStatus']) if ($(id)) $(id).textContent = success;
      toast(t('toast.locationUpdated'));
    } else {
      status.textContent = t('theme.autoCoordsError', { msg: res.reason });
      toast(t('toast.error', { msg: res.reason }));
    }
  }
  $('#btnDetectCoords').addEventListener('click', () => detectCoordinates('#btnDetectCoords', '#lblCoordsStatus'));
  $('#btnDetectWallpaperCoords').addEventListener('click', () => detectCoordinates('#btnDetectWallpaperCoords', '#lblWallpaperCoordsStatus'));

  // live updates from main process
  window.api.onTheme((theme, meta) => {
    applyThemeToUI(theme);
    renderHome();
    // A hidden autostart window must not queue a stale theme toast that appears when the
    // user opens Znada moments later. `meta.silent` marks a startup/resume catch-up flip
    // (background, not a fresh user action). Genuine visible theme changes still announce.
    if (!document.hidden && !(meta && meta.silent)) toast(theme === 'dark' ? t('toast.themeDark') : t('toast.themeLight'));
  });

  window.api.onWallpaperTheme((theme) => {
    currentWallpaperTheme = theme;
    applyThemeToUI(currentTheme);
    renderHome();
  });

  window.api.onConfig((cfg) => {
    const prevContentSig = libraryContentSig();
    const prevAssignedSig = assignedSig();
    const prevTrashSig = trashSignature(config.libraryTrash); // LIB-029: did the trash itself change?
    const prevLibrary = config.library || {};
    const prevPoolIds = new Set(Object.keys(config.library || {}));
    config = cfg;
    contentBlur.syncSettings();
    renderConfig();
    renderHome();
    // A removal, an Undo or a new star changes what the identical-files window shows.
    refreshDuplicatesWindowSoon();
    // The Online grid's added/remove badges are derived from the pool, so a change made
    // ANYWHERE else has to reach them — most obviously the fullscreen viewer, which can
    // now add and remove too (ONL-008). Rebuilding the feed here would refetch it and
    // lose the user's place, so only the badges are re-derived.
    if (LIB.filter === 'online') refreshOnlineAddedState();
    // Only rebuild the Library grid when its CONTENTS actually changed. Unrelated config
    // broadcasts (theme, schedule, viewer background, …) used to flash the whole grid and
    // drop the scroll to the top. Two cheaper paths avoid a full rebuild: an assignment-only
    // change just flips a card's badge (the config-changed broadcast arrives before the
    // assign IPC reply, so config still looks old here); and a materialize of an on-screen
    // folder photo upgrades just that one card. While hidden, defer a rebuild to next show.
    if (!$('#viewLibrary').hidden && LIB.filter !== 'online') {
      if (libraryContentSig() !== prevContentSig) {
        if (document.hidden) deferredLiveRefresh.mark('library');
        else if (LIB.filter !== 'favorite' && isFavoriteOnlyLibraryChange(prevLibrary, config.library)) refreshFavoriteHighlights();
        else if (LIB.tags.length || libSearchMembershipChanged(prevLibrary) || !tryUpgradeMaterializedCards(prevPoolIds)) renderLibrary();
      } else if (assignedSig() !== prevAssignedSig && !document.hidden) {
        refreshAssignedHighlights();
      }
    }
    // LIB-029: the trash row in Settings follows removals/restores/undo made anywhere (the
    // Undo toast lives on every page). Re-count only when the trash itself changed and the
    // row is on screen — unrelated broadcasts must not stat thousands of files.
    if (activePage === 'prefs' && trashSignature(config.libraryTrash) !== prevTrashSig) renderTrashSummary();
    window.api.getWallpaperTheme().then((theme) => {
      currentWallpaperTheme = theme;
      applyThemeToUI(currentTheme);
      renderHome();
    });
  });

  window.api.onLiveFoldersChanged((change) => {
    invalidateReplacedPaths(change && change.replacedPaths);
    // Home and Library consume their own pending state. Refreshing one view must
    // not make the other stale view look current after a minimize/restore cycle.
    deferredLiveRefresh.markAll();
    invalidateFolderCards();
    if (document.hidden) return;
    if (!$('#viewHome').hidden) renderHomeRecent();
    if (!$('#viewLibrary').hidden && LIB.filter !== 'online') renderLibrary();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { syncHomeCountdownTimer(); return; }
    refreshNextChange(); // за время в трее отсчёт мог устареть или смениться паузой
    // Re-showing the window (un-minimize, viewer closed over it) must NOT rebuild
    // the grid on its own — that emptied the grid at a deep scroll position and
    // reloaded every thumbnail. Only catch up if live folders changed while hidden.
    if (!$('#viewHome').hidden && deferredLiveRefresh.has('home')) renderHomeRecent();
    else if (!$('#viewLibrary').hidden && LIB.filter !== 'online' && deferredLiveRefresh.has('library')) renderLibrary();
  });

  window.api.onMonitors((list) => {
    setMonitors(list);
  });

  // Момент следующей смены меняется в main (перепланирование, игровой режим,
  // ожидание «невидимой смены») — Главная только отражает присланное.
  if (window.api.onNextChange) {
    window.api.onNextChange((state) => {
      nextChangeState = state;
      renderHomeAutomation();
    });
  }

  window.api.onUpdate((st) => renderUpdate(st));

  // The account is available from every Library section, not only one search source.
  window.api.onCloudSession(handleCloudSessionChange);
  window.api.onFavoritesChanged?.(handleFavoritesChanged);
  window.api.onBookmarkSyncStatus?.(applyBookmarkSync);
  window.api.bookmarkSyncStatus?.().then(applyBookmarkSync).catch(() => {});

  // keep thumbnails fitted when the window (and thus cards) resize
  let resizeT = null;
  window.addEventListener('resize', () => {
    const grid = activeLibraryGrid();
    beginLibraryResizeAnchor(grid);
    const liveVirtual = grid && grid.__virtual;
    if (liveVirtual && window.UnifiedGrid.measureWidth(grid) <= liveVirtual.layoutWidth - window.UnifiedGrid.WIDTH_EPSILON) {
      // Shrink is asymmetric: old full-width flex rows no longer fit, so deferring
      // canonical sizes lets Chromium paint an automatic wrap first. A window
      // resize event runs before paint; commit only shrink here. Expand and
      // height-only resize keep the established deferred path below.
      layoutLibGrid(grid);
    }
    clearTimeout(resizeT);
    resizeT = setTimeout(() => {
      const endSpan = diagSpan('renderer', 'resize-relayout'); // budget span #12
      layoutMonitors();
      const virtual = grid && grid.__virtual;
      if (!virtual || Math.abs(window.UnifiedGrid.measureWidth(grid) - virtual.layoutWidth) >= window.UnifiedGrid.WIDTH_EPSILON) layoutLibGrid(grid);
      if (libraryResizeActive) scheduleLibraryResizeFinish(grid);
      else if (!libraryViewAnchor) libraryViewAnchor = captureLibraryScrollAnchor(grid);
      if (libLazyKick) libLazyKick();
      if (!$('#viewHome').hidden) renderHome();
      endSpan();
    }, 60);
  });

  initHotkeys();
  initDragDrop();
  initLibrary();
}

function initHotkeys() {
  const recBtn = $('#btnRecordShortcut');
  const clearBtn = $('#btnClearShortcut');
  const swEnabled = $('#swShortcutEnabled');
  if (!recBtn || !clearBtn || !swEnabled) return;

  let isRecording = false;
  let operationPending = false;

  function handleKeydown(e) {
    e.preventDefault();
    e.stopPropagation();

    const result = window.ZnadaHotkey.interpretKeydown(e);
    if (result.status === 'waiting') {
      recBtn.textContent = result.display || t('shortcuts.pressKeys');
      return;
    }
    if (result.status === 'unsupported') return;
    if (result.status === 'invalid') {
      toast(t('toast.shortcutInvalid'));
      void stopRecording(false);
      return;
    }
    void saveShortcut(result.accelerator);
  }

  async function startRecording() {
    if (isRecording || operationPending) return;
    operationPending = true;
    recBtn.disabled = true;
    try {
      const result = await window.api.setHotkeyRecording(true);
      if (!result || !result.ok) {
        toast(t('toast.shortcutUnavailable'));
        return;
      }
      // Focus can move while the IPC round-trip is suspending the OS shortcut.
      // In that narrow window the blur handler cannot see `isRecording` yet, so
      // explicitly resume instead of starting an invisible recorder.
      if (document.hidden || !document.hasFocus()) {
        await window.api.setHotkeyRecording(false);
        return;
      }
      isRecording = true;
      recBtn.classList.add('recording');
      recBtn.textContent = t('shortcuts.recording') || 'Recording...';
      window.addEventListener('keydown', handleKeydown, true);
    } catch {
      toast(t('toast.shortcutUnavailable'));
    } finally {
      operationPending = false;
      recBtn.disabled = false;
    }
  }

  async function stopRecording(success) {
    if (isRecording) {
      isRecording = false;
      recBtn.classList.remove('recording');
      window.removeEventListener('keydown', handleKeydown, true);
    }
    try { await window.api.setHotkeyRecording(false); } catch {}
    if (!success) {
      const hk = config.hotkeys && config.hotkeys.nextWallpaper;
      const val = hk ? hk.shortcut : '';
      recBtn.textContent = val || t('shortcuts.pressKeys');
      if (val) recBtn.classList.add('assigned');
      else recBtn.classList.remove('assigned');
    }
  }

  async function saveShortcut(shortcut) {
    if (operationPending) return;
    operationPending = true;
    await stopRecording(false);
    try {
      const result = await window.api.setHotkey({ enabled: true, shortcut });
      if (!result || !result.ok) {
        if (result && result.config) config = result.config;
        toast(t(result && result.error === 'invalid' ? 'toast.shortcutInvalid' : 'toast.shortcutUnavailable'));
        return;
      }
      config = result.config;
      renderConfig();
      toast(t('toast.shortcutUpdated'));
    } catch {
      toast(t('toast.shortcutUnavailable'));
    } finally {
      operationPending = false;
    }
  }

  recBtn.addEventListener('click', () => {
    void startRecording();
  });

  clearBtn.addEventListener('click', async () => {
    if (operationPending) return;
    operationPending = true;
    await stopRecording(false);
    try {
      const result = await window.api.setHotkey({ enabled: false, shortcut: '' });
      if (!result || !result.ok) { toast(t('toast.shortcutUnavailable')); return; }
      config = result.config;
      renderConfig();
      toast(t('toast.shortcutUpdated'));
    } catch { toast(t('toast.shortcutUnavailable')); }
    finally { operationPending = false; }
  });

  swEnabled.addEventListener('click', async () => {
    if (operationPending) return;
    operationPending = true;
    await stopRecording(false);
    const on = swEnabled.getAttribute('aria-checked') !== 'true';
    setSwitch(swEnabled, on);
    try {
      const result = await window.api.setHotkey({
        enabled: on,
        shortcut: (config.hotkeys && config.hotkeys.nextWallpaper && config.hotkeys.nextWallpaper.shortcut) || '',
      });
      if (!result || !result.ok) throw new Error(result && result.error || 'unavailable');
      config = result.config;
      renderConfig();
    } catch {
      setSwitch(swEnabled, !on);
      toast(t('toast.shortcutUnavailable'));
    } finally {
      operationPending = false;
    }
  });

  window.addEventListener('blur', () => { if (isRecording) void stopRecording(false); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && isRecording) void stopRecording(false);
  });
}

function initDragDrop() {
  document.querySelectorAll('.wallcard').forEach((card) => {
    const theme = card.dataset.theme;
    let dragCounter = 0;

    // Prevent default drag behaviors
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((eventName) => {
      card.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
      }, false);
    });

    card.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      card.classList.add('drag-over');
    });

    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });

    card.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        card.classList.remove('drag-over');
      }
    });

    // Handle dropped files
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragCounter = 0;
      card.classList.remove('drag-over');

      const files = e.dataTransfer.files;
      if (!files || !files.length) return;

      const mon = editTargetId();
      if (!mon) return;

      const filePaths = [];
      for (let i = 0; i < files.length; i++) {
        try {
          const path = window.api.getPathForFile(files[i]);
          if (path) filePaths.push(path);
        } catch (err) {
          console.error('Failed to get path for dropped file:', err);
        }
      }

      if (filePaths.length === 0) return;

      const res = await window.api.addSlotPaths(mon, theme, filePaths);
      config = (res && res.config) || config;
      renderSlot(theme);
      renderHome();
      if (res && res.added > 0) {
        toast(t('toast.photosAdded', { n: res.added }));
        if (theme === currentTheme) {
          window.api.applyNow(theme).then((r) => toastApplyError(r)).catch(() => {});
        }
      } else if (res && res.videos > 0) {
        // MEDIA-002: only video was dropped on the monitor; say why nothing happened.
        toast(t('video.notWallpaper'));
      }
    });
  });
}

init();
