'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const vm = require('node:vm');
const H = require('./helpers/main-harness');
const { document } = require('./helpers/content-blur-dom');
const { createClient } = require('../src/cloud/client');
const provider = require('../src/cloud/provider');
const CardActions = require('../renderer/card-actions');
const CardDetails = require('../renderer/card-details');

const card = { id: 'fixture', title: 'Cloud fixture', width: 1920, height: 1080,
  published_at: 1700000000000, rating: 'general' };
const content = { ...card, bytes: 2048, format: 'webp', tags: ['mountain'],
  warnings: ['flashing', 'future-warning'], preview_url: 'https://cdn.example.test/temporary' };
const subject = (id = card.id) => CardActions.cloudSubject({ ...provider.mapItem({ ...card, id }), loadsDirectly: true });
const dictionary = require('../locales/en.json').details;
const t = (key) => dictionary[key.split('.')[1]] || key;

function rendererFixture(load) {
  const doc = document();
  const create = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const element = create(tag);
    element.append = (...children) => children.forEach((child) => element.appendChild(child));
    element.contains = (other) => other === element || element.children.some((child) => child.contains(other));
    element.focus = () => { doc.activeElement = element; };
    element.remove = () => {
      if (element.parentElement) element.parentElement.children = element.parentElement.children.filter((child) => child !== element);
      element.isConnected = false;
    };
    Object.defineProperty(element, 'childElementCount', { get: () => element.children.length });
    return element;
  };
  doc.body = doc.createElement('body');
  doc.activeElement = doc.body;
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};
  const no = () => {};
  const find = (predicate, element = doc.body) => {
    if (predicate(element)) return element;
    for (const child of element.children) {
      const found = find(predicate, child);
      if (found) return found;
    }
    return undefined;
  };
  const ctx = vm.createContext({
    document: doc, window: { api: { cloudCardDetails: load } }, CardActions, CardDetails, t,
    INTERNET: { providerNames: { znada: 'Znada', wallhaven: 'Wallhaven' } },
    detailsCloseHandler: null, requestAnimationFrame: no, detailsPreviewUrl: async () => '',
    $: (selector) => find((element) => element.id === selector.slice(1)),
    formatFileSize: (bytes) => `${bytes} B`,
  });
  const source = fs.readFileSync(path.join(__dirname, '../renderer/renderer.js'), 'utf8');
  const functions = ['closeCardDetails', 'detailsRow', 'openCardDetails']
    .map((name) => source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^\\}`, 'm'))[0]);
  return {
    ...vm.runInContext(`${functions.join('\n')}\n({ open: openCardDetails, close: closeCardDetails });`, ctx),
    button: () => find((element) => element.tagName === 'BUTTON' && element.textContent === t('details.cloudLoad')),
    backdrop: () => find((element) => element.id === 'detailsBackdrop'),
    text: (value, root) => Boolean(find((element) => element.textContent === value, root)),
  };
}

async function run() {
  const ledger = [];
  let unblock;
  let onSlowRequest;
  let retries = 0;
  const server = http.createServer(async (req, res) => {
    ledger.push({ path: req.url, method: req.method, authorization: req.headers.authorization });
    const id = req.url.split('/').at(-1);
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/v1/catalog?')) {
      res.end(JSON.stringify({ items: [{ ...card, bytes: 2048, format: 'webp', thumb_url: '' }], next_cursor: null }));
      return;
    }
    if (id === 'slow' || id === 'late-account') {
      await new Promise((resolve) => { unblock = resolve; onSlowRequest(); });
    }
    if (id === 'retry' && retries++ === 0) {
      res.writeHead(503).end();
      return;
    }
    if (id === 'missing' || id === 'forbidden') {
      res.writeHead(id === 'missing' ? 404 : 403).end();
      return;
    }
    const body = id === 'empty' ? { ...content, bytes: 0, format: '', tags: [], warnings: [] } : content;
    res.end(JSON.stringify({ ...body, id: id === 'wrong-id' ? 'other' : id }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const fetchOriginal = globalThis.fetch;
  const profile = H.makeTempProfile('cloud-card-details');
  const paths = () => ledger.map((request) => request.path);
  const times = (id) => paths().filter((url) => url === `/v1/content/${id}`).length;
  try {
    globalThis.fetch = (url, init) => {
      const route = new URL(url);
      assert.ok(route.pathname === '/v1/catalog' || route.pathname.startsWith('/v1/content/'), route.pathname);
      return fetchOriginal(baseUrl + route.pathname + route.search, init);
    };
    const main = H.loadMain(profile);
    main.__test.loadConfig();
    const load = (id) => main.invoke('cloud-card-details', id);
    const ui = rendererFixture(load);
    const search = await provider.search({}, { credentials: main.__test.providerCredentials(provider.PROVIDER) });
    assert.equal(search.items?.length, 1, JSON.stringify(search));
    await ui.open(CardActions.cloudSubject(search.items[0]));
    assert.ok(ui.button());
    assert.ok(ui.text('2048 B') && ui.text('WEBP') && !ui.text('mountain'));
    assert.equal(ledger.length, 1, 'search and open only requested the catalog');
    assert.ok(paths()[0].startsWith('/v1/catalog?'));
    assert.throws(() => main.invokeAs('viewer', 'cloud-card-details', card.id), /E_IPC_DENIED/);
    for (const id of ['..', '/', '', {}, 'a'.repeat(129)]) assert.deepEqual(await load(id), { error: 'invalid_request' });
    assert.equal(ledger.length, 1, 'invalid IDs and other windows cannot make requests');

    const first = ui.button();
    const loadFirst = first.click();
    assert.equal(first.disabled, true);
    await Promise.all([loadFirst, first.click(), load(card.id)]);
    assert.equal(times(card.id), 1, 'rapid presses and concurrent IPC share the GET');
    assert.ok(ui.text('2048 B') && ui.text('WEBP') && ui.text('mountain'));
    assert.ok(ui.text('Flashing lights, future-warning') && !ui.button());
    assert.deepEqual(await load(card.id), { details: { fileSize: 2048, format: 'webp',
      tags: ['mountain'], warnings: ['flashing', 'future-warning'] } });
    await ui.open(subject());
    assert.equal(times(card.id), 1, 'reopening is passive');
    await ui.button().click();
    assert.equal(times(card.id), 1, 'the second click uses the result already received');
    await ui.open(CardActions.internetSubject({ provider: 'wallhaven', id: card.id }));
    assert.equal(ui.button(), undefined);
    await ui.open(CardActions.cloudSubject({ ...subject().raw, bookmarkKey: 'znada:fixture' }));
    assert.equal(ui.button(), undefined);
    assert.equal(ledger.length, 2, 'external Details and Cloud bookmarks make zero detail requests');

    await ui.open(subject('slow'));
    const started = new Promise((resolve) => { onSlowRequest = resolve; });
    const slowClick = ui.button().click();
    await started;
    assert.ok(ui.text(t('details.cloudLoading')));
    const closed = ui.backdrop();
    ui.close();
    await ui.open(subject('empty'));
    unblock();
    await slowClick;
    assert.ok(!ui.text('mountain', closed), 'the detached sheet is also untouched');
    assert.ok(!ui.text('mountain') && !ui.text(t('details.cloudLoading')));
    await ui.button().click();
    assert.ok(ui.text(t('details.cloudEmpty')) && !ui.button());
    await ui.open(subject('retry'));
    await ui.button().click();
    assert.ok(ui.text(t('details.cloudFailed')) && ui.button());
    await ui.button().click();
    assert.ok(ui.text('mountain') && times('retry') === 2);
    await ui.open(subject('missing'));
    await ui.button().click();
    assert.ok(ui.text(t('details.cloudUnavailable')));
    await ui.open(subject('forbidden'));
    await ui.button().click();
    assert.ok(ui.text(t('details.cloudAccess')));
    assert.deepEqual(await load('wrong-id'), { error: '404' });

    main.__test.setCloudSession('account-a', null);
    await load(card.id);
    assert.equal(times(card.id), 2, 'signed-in session did not reuse the guest cache');
    assert.equal(ledger.at(-1).authorization, 'Bearer account-a');
    const accountStarted = new Promise((resolve) => { onSlowRequest = resolve; });
    const late = load('late-account');
    await accountStarted;
    main.__test.setCloudSession(null, null);
    main.__test.setCloudSession('account-a', null);
    unblock();
    assert.deepEqual(await late, { error: 'session_changed' }, 'a new session may use the same bearer text');
    await load(card.id);
    assert.equal(times(card.id), 3, 'sign-out / sign-in invalidated the first account cache');
    main.__test.setCloudSession('account-b', null);
    await load(card.id);
    assert.equal(ledger.at(-1).authorization, 'Bearer account-b');

    let now = 0;
    let client = createClient({ baseUrl, fetchImpl: fetchOriginal });
    const read = provider.createDetailsLookup(() => ({ client, isCurrent: () => true }), () => now);
    await read('ttl');
    await read('ttl');
    assert.equal(times('ttl'), 1);
    now = 60_000;
    await read('ttl');
    client = createClient({ baseUrl, fetchImpl: fetchOriginal });
    await read('ttl');
    assert.equal(times('ttl'), 3, 'cache expires and cannot cross Cloud clients');
    assert.ok(ledger.every((request) => request.method === 'GET' && !request.path.endsWith('/download')));
    console.log('PASS Cloud card Details: passive routes, loopback HTTP and request count, empty/retry/access, modal lifecycle, IPC roles and cache isolation');
  } finally {
    H.unloadMain();
    globalThis.fetch = fetchOriginal;
    fs.rmSync(profile, { recursive: true, force: true });
    server.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
