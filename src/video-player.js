'use strict';

const { createVideoSession } = require('./video-session');
const { runtimeDirectory, verifyRuntime } = require('./video-runtime');
const { openVideoStream } = require('./online-video');
const { facts, key } = require('./online-video-metadata');
const { duplicateTextureHandle } = require('./video-handles');

function createVideoPlayer({ app, createWorker, sharedTexture, window, resolveEntry, openExternal, onOnlineMetadata }) {
  let dll;
  let lastEntry, lastDurationMs;
  return createVideoSession({
    resolveEntry, openExternal,
    createWorker(entry, signal) {
      // Verify once per viewer, not for every frame/file. Only this pinned dev/package resource loads.
      // Build/package verifies the pin; a user may replace the dynamic LGPL DLL
      // with a compatible build in this fixed resource directory.
      dll ||= verifyRuntime(runtimeDirectory(app), { verifyDigest: false });
      const worker = createWorker();
      worker.once('spawn', async () => {
        if (signal.aborted) return;
        try {
          if (!entry.online) {
            worker.postMessage({ type: 'start', dll, file: entry.path });
            return;
          }
          const metadataKey = onOnlineMetadata && key(entry.online);
          const { url } = await openVideoStream(entry.online, entry.headers, {
            signal,
            onFileSize: metadataKey && !facts(entry.online).fileSize
              ? fileSize => onOnlineMetadata(metadataKey, { fileSize }) : undefined,
          });
          if (!signal.aborted) worker.postMessage({ type: 'start', dll, file: url, format: entry.online.format });
        } catch {
          if (!signal.aborted) worker.kill();
        }
      });
      return worker;
    },
    duplicateHandle: duplicateTextureHandle,
    importTexture: options => sharedTexture.importSharedTexture(options),
    sendTexture: (texture, info) => sharedTexture.sendSharedTexture({ frame: window.webContents.mainFrame, importedSharedTexture: texture }, info),
    sendState(state, entry) {
      if (!window.isDestroyed()) window.webContents.send('gallery-video-state', state);
      if (!onOnlineMetadata || !entry.online || state.type !== 'state' || facts(entry.online).durationMs) return;
      const durationMs = facts({ durationMs: state.duration * 1000 }).durationMs;
      if (!durationMs || (entry === lastEntry && durationMs === lastDurationMs)) return;
      lastEntry = entry; lastDurationMs = durationMs;
      const metadataKey = key(entry.online);
      if (metadataKey) onOnlineMetadata(metadataKey, { durationMs });
    },
  });
}
module.exports = { createVideoPlayer };
