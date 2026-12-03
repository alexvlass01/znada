'use strict';

(function initOnlineVideoMetadata(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OnlineVideoMetadata = api;
}(globalThis, function onlineVideoMetadataFactory() {
  function fileSize(value) {
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  }

  function durationMs(value) {
    return Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER ? value : 0;
  }

  function facts(primary, fallback) {
    return {
      fileSize: fileSize(primary?.fileSize) || fileSize(fallback?.fileSize),
      durationMs: durationMs(primary?.durationMs) || durationMs(fallback?.durationMs),
    };
  }

  function key(item) {
    // A post can replace its file. Match the exact source URL and the declared bytes.
    const hash = typeof item?.md5 === 'string' ? item.md5.toLowerCase() : '';
    if (!/^[a-f0-9]{32}$/.test(hash) || typeof item.provider !== 'string' || typeof item.full !== 'string') return '';
    return JSON.stringify([item.provider, item.full, hash]);
  }

  function createCache() {
    const entries = new Map();
    return {
      forItem: item => facts(item, entries.get(key(item))),
      remember(id, update) {
        if (!id) return false;
        const previous = entries.get(id);
        const next = facts(update, previous);
        if ((!next.fileSize && !next.durationMs) ||
            (previous?.fileSize === next.fileSize && previous?.durationMs === next.durationMs)) return false;
        entries.delete(id);
        entries.set(id, next);
        if (entries.size > 256) entries.delete(entries.keys().next().value);
        return true;
      },
    };
  }

  return { facts, key, createCache };
}));
