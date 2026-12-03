'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const H = require('./helpers/main-harness');
const { document } = require('./helpers/content-blur-dom');
const { startFixture, gelPost, danPost } = require('./helpers/online-video-metadata-fixture');
const Metadata = require('../src/online-video-metadata');
const CardActions = require('../renderer/card-actions');
const CardDetails = require('../renderer/card-details');
const MotionBadge = require('../renderer/motion-badge');
const MediaKind = require('../renderer/media-kind');
const { createAutoLoader } = require('../renderer/auto-load');
const danbooru = require('../src/danbooru');
const { openVideoStream } = require('../src/online-video');
const { mergeSearchResults } = require('../src/online');

const source = fs.readFileSync(path.join(__dirname, '../renderer/renderer.js'), 'utf8').replace(/\r\n/g, '\n');
function bind(name, context) {
  const code = source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^\\}`, 'm'));
  assert.ok(code, name);
  return vm.runInContext(`(${code[0]})`, context);
}

function rendererFixture(search, fetch) {
  const doc = document();
  const makeElement = doc.createElement.bind(doc);
  doc.createElement = tag => {
    const el = makeElement(tag);
    el.append = (...children) => children.forEach(child => el.appendChild(child));
    return el;
  };
  doc.body = doc.createElement('body');
  doc.addEventListener = () => {};
  doc.querySelectorAll = () => doc.elements.filter(el => el.isConnected && el.dataset.video);
  const cardRows = [];
  const win = { api: { internetSearch: search }, MediaKind, MotionBadge, OnlineVideoMetadata: Metadata };
  const no = () => {};
  const ctx = vm.createContext({
    document: doc, window: win, CardActions, CardDetails, fetch, t: key => key,
    onlineVideoMetadata: Metadata.createCache(), detailsCloseHandler: null, requestAnimationFrame: no,
    INTERNET: { q: 'fixture', sort: 'date_added', purity: { sfw: true }, kinds: ['video'] },
    LIB: { filter: 'online' }, ONLINE: { view: 'search', loading: false }, activePage: 'library',
    onlineAutoLoad: createAutoLoader(), loadMoreOnline: () => { throw new Error('fixture feed has no next page'); },
    OnlineBrowse: { isBrowse: () => false }, onlineSearchIsCurrent: () => true, updatePurityToggle: no,
    onlineGridDescriptor: (_kind, item) => item,
    setLibCardAspect: no, makeLibCardFocusable: no, attachOnlineAddButton: no, bindOnlineCardContextMenu: no,
    attachBookmarkStar: no, setLibStatus: no, contentBlur: { bind: no }, openGalleryFromCard: no,
    galleryItemFromInternet: raw => ({ kind: 'internet', raw }),
    setInternetCardThumbnail: no, detailsPreviewUrl: async () => '',
    closeCardDetails: () => { cardRows.length = 0; },
    detailsRow: (label, value) => { cardRows.push([label, value]); return doc.createElement('div'); },
    formatFileSize: bytes => String(bytes),
  });
  const open = bind('openCardDetails', ctx);
  const build = bind('buildInternetCard', ctx);
  return {
    load: bind('loadInternetResults', ctx), scrollToEnd: bind('maybeAutoLoadOnline', ctx), searchOptions: ctx.INTERNET,
    build, update: bind('applyOnlineVideoMetadata', ctx),
    async details(item) {
      await open(CardActions.internetSubject(item));
      return Object.fromEntries(cardRows);
    },
  };
}

async function checkHeaderSizes(item, fixture, networkFetch) {
  const observed = [];
  const open = opts => openVideoStream(item, {}, { ...opts, onFileSize: size => observed.push(size) });
  const stream = await open({ fetchImpl: fixture.fetch });
  try {
    assert.equal(fixture.ledger.filter(call => call.path.endsWith('.mp4')).length, 0, 'opening a proxy is lazy');
    const part = await networkFetch(stream.url, { headers: { Range: 'bytes=2-4' } });
    assert.equal(await part.text(), '234');
    assert.deepEqual(observed, [10], 'a partial response reports the total, not the 3-byte slice');
    const another = await networkFetch(stream.url, { headers: { Range: 'bytes=5-' } });
    assert.equal(await another.text(), '56789');
    assert.deepEqual(observed, [10], 'seeks do not repeatedly publish a file size');
  } finally { stream.close(); }
  for (const [headers, range, status, sizes] of [
    [{ 'Content-Length': '3' }, '', 200, [3]],
    [{}, '', 200, []],
    [{ 'Content-Length': '3', 'Content-Range': 'bytes 0-2/10' }, '', 200, []],
    [{ 'Content-Length': '3', 'Content-Range': 'bytes 2-4/*' }, 'bytes=2-4', 502, []],
    [{ 'Content-Length': '3', 'Content-Range': 'bytes 2-4/9007199254740992' }, 'bytes=2-4', 206, []],
    [{ 'Content-Length': '3', 'Content-Range': 'bytes 1-3/10' }, 'bytes=2-4', 502, []],
  ]) {
    observed.length = 0;
    const proxy = await open({ fetchImpl: async () => new Response('234', {
      status: range ? 206 : 200, headers: { 'Content-Type': 'video/mp4', ...headers },
    }) });
    try {
      const res = await networkFetch(proxy.url, { headers: range ? { Range: range } : {} });
      assert.equal(res.status, status);
      await res.text();
      assert.deepEqual(observed, sizes, JSON.stringify(headers));
    } finally { proxy.close(); }
  }
  return 10;
}

async function main() {
  const fixture = await startFixture();
  const networkFetch = globalThis.fetch;
  try {
    globalThis.fetch = fixture.fetch;
    const profile = H.makeTempProfile('online-video-metadata');
    fs.writeFileSync(path.join(profile, 'config.json'), JSON.stringify({
      onlineSources: { lumina: false, providers: { gelbooru: true, danbooru: true, wallhaven: false } },
    }));
    const app = H.loadMain(profile);
    app.__test.loadConfig();
    app.__test.setProviderCredentials('gelbooru', { apiKey: 'fixture', userId: '1' });
    const renderer = rendererFixture(opts => app.invoke('internet-search', opts), fixture.fetch);
    const { ledger } = fixture;
    const entries = await renderer.load(1);
    const count = ledger.length;
    assert.ok(count >= 2, 'a fresh search actually contacted both local APIs');
    assert.ok(ledger.every(call => ['gelbooru.com', 'danbooru.donmai.us'].includes(call.host) && call.method === 'GET'));
    const known = entries.find(item => item.id === 'danbooru:3');
    const unknown = entries.find(item => item.id === 'gelbooru:1');
    const peer = entries.find(item => item.id === 'gelbooru:2');
    assert.equal(peer.full, gelPost(2).file_url, 'same-file enrichment keeps the winning provider');
    assert.deepEqual(Metadata.facts(peer), { fileSize: 10, durationMs: 4250 });
    const missingFile = { ...danPost(4, 2, 10), file_url: '', large_file_url: 'https://cdn.donmai.us/sample/video.mp4' };
    assert.deepEqual(Metadata.facts(danbooru.mapItem(missingFile)), { fileSize: 0, durationMs: 0 });
    assert.equal(danbooru.mapItem(missingFile).md5, '');
    const mismatched = mergeSearchResults([{ items: [unknown, { ...known, provider: unknown.provider, id: unknown.id,
      full: unknown.full }] }]).items;
    assert.equal(mismatched.length, 1);
    assert.deepEqual(Metadata.facts(mismatched[0]), { fileSize: 0, durationMs: 0 }, 'same post ID alone cannot donate facts');

    const card = renderer.build(unknown);
    const chipText = el => el.querySelector('.lib-motion').textContent;
    assert.equal(chipText(renderer.build(known)), '▶ 0:04');
    assert.equal(chipText(card), '▶');
    async function expectDetails(item, duration, size) {
      const details = await renderer.details(item);
      assert.equal(details['details.type'], 'details.typeVideo');
      assert.equal(details['details.duration'], duration);
      assert.equal(details['details.size'], size);
    }
    for (const item of [known, unknown]) {
      await renderer.build(item).listeners.mouseenter[0].fn();
      await expectDetails(item, item === known ? '0:04' : undefined, item === known ? '10' : undefined);
    }
    // A new visible row and reopened Details repeat the same local reads with a
    // completely empty playback cache. Neither card needs another API or CDN request.
    renderer.scrollToEnd();
    assert.equal(chipText(renderer.build(unknown)), '▶');
    await expectDetails(unknown, undefined, undefined);
    assert.equal(ledger.length, count, 'cold rendering, hover, and repeated Details have zero metadata requests');
    renderer.searchOptions.kinds = ['photo', 'video'];
    assert.equal((await renderer.load(2)).length, entries.length);
    const requests = entries => entries.map(call => JSON.stringify(call)).sort();
    assert.deepEqual(requests(ledger.slice(count)), requests(ledger.slice(0, count)),
      'a filter change runs only the existing search round');

    const size = await checkHeaderSizes(unknown, fixture, networkFetch);
    assert.deepEqual(ledger.slice(2 * count).map(({ method, range }) => [method, range]),
      [['GET', 'bytes=2-4'], ['GET', 'bytes=5-']], 'only the two requests explicitly issued by playback');
    const key = Metadata.key(unknown);
    renderer.update({ key, facts: { fileSize: size } });
    await expectDetails(unknown, undefined, '10');
    renderer.update({ key, facts: { durationMs: 2250 } });
    assert.equal(chipText(card), '▶ 0:02');
    await expectDetails(unknown, '0:02', '10');
    assert.equal(chipText(renderer.build(unknown)), '▶ 0:02', 'a newly visible card reuses the playback duration');
    renderer.scrollToEnd();
    await expectDetails({ ...unknown, md5: known.md5 }, undefined, undefined);
    await expectDetails({ ...unknown, full: known.full }, undefined, undefined);
    assert.equal(ledger.length, 2 * count + 2, 'warm renders and reopened Details have zero metadata requests');
    console.log(`PASS Online video metadata: two ${count}-request search rounds, two playback GETs, zero extra requests`);
  } finally {
    globalThis.fetch = networkFetch;
    H.unloadMain();
    fixture.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
