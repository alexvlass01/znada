'use strict';

// Opt-in fixture for ordinary DEV. Only HTTP transport is redirected to loopback.
// The app, renderer, IPC, decoder, profile and window follow the usual paths.
const fs = require('node:fs');
const path = require('node:path');
const { startFixture } = require('./online-video-metadata-fixture');
const root = path.resolve(__dirname, '../..');

function configure() {
  const fixtureRoot = path.resolve(process.env.ZNADA_MEDIA005_FIXTURE || '.');
  if (!fixtureRoot.startsWith(path.join(root, '.tmp') + path.sep) ||
    path.resolve(process.env.ZNADA_DEV_USER_DATA || '.') !== path.join(fixtureRoot, 'profile') ||
    process.env.ZNADA_CLOUD !== 'staging') {
    throw new Error('MEDIA-005 fixture requires ordinary DEV with its own explicit .tmp profile');
  }
  const file = name => path.join(fixtureRoot, name);
  const fixture = startFixture({
    video: fs.readFileSync(file('clip.mp4')),
    thumbnails: [0, 1, 2].map(index => fs.readFileSync(file(`thumb-${index}.png`))),
    extraCards: 16,
    onRequest: entry => fs.appendFileSync(file('http.jsonl'), JSON.stringify(entry) + '\n'),
  });
  globalThis.fetch = async (...args) => (await fixture).fetch(...args);
  setImmediate(() => {
    const { app, session } = require('electron');
    if (!app || path.resolve(app.getAppPath()) !== root) throw new Error('Run the ordinary app entrypoint');
    app.whenReady().then(async () => {
      const local = await fixture;
      session.defaultSession.protocol.handle('https', req => local.fetch(req.url, { method: req.method, headers: req.headers }));
      session.defaultSession.protocol.handle('http', () => new Response('', { status: 404 }));
      const main = require('../../main');
      main.__test.setProviderCredentials('gelbooru', { apiKey: 'fixture-only', userId: '1' });
      main.__test.setProviderCredentials('wallhaven', null);
      main.__test.setBrowseRandom(() => 0.5);
      fs.writeFileSync(file('fixture-ready'), process.pid.toString());
    });
    app.on('will-quit', () => { void fixture.then(local => local.close()); });
  });
}

// Electron's API and app path are initialized just after the NODE_OPTIONS preload.
if (process.versions.electron && (!process.type || process.type === 'browser')) configure();
