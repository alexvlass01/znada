'use strict';

// ONL-014c. Our own catalogue, as one more site in the same registry.
//
// It is the last member of the provider line, and the awkward one: everything about it
// differs from a public picture site, and the point of this file is that all of those
// differences are DECLARED here rather than special-cased in the shared handler.
//
//   * it pages by an opaque CURSOR, not by a page number;
//   * it is reached with the account SESSION, which comes and goes while the app runs —
//     unlike a key in a file, which is loaded once and kept;
//   * it trusts the server's media filter. The details sheet can still show original
//     size and format already carried by the browse response;
//   * it has no permanent page to open and no lasting file URL — a fresh signed link is
//     minted at the moment somebody actually wants the file.
//
// The last two are the invariant the owner has already ruled on: "open the source page"
// and "copy link" must never be offered for one of these cards, because the only link it
// has would be dead in the user's hands.

// The SEARCH BOX module, not another site: the one way typed text becomes site tags.
const searchBox = require('../tag-suggest');

// The catalogue speaks in its own three ratings; Znada speaks in three groups. This is
// the whole translation, and it is one-way on purpose: we ask for the WIDEST rating the
// user has allowed.
//
// Adult content is gated by the ACCOUNT as well as by the user’s own setting, and the
// server has the final word either way. Asking for what it will refuse only spends a
// request to be told no, so the account’s answer is honoured here too.
function ratingFor(purity, explicitAllowed) {
  const p = purity || {};
  if (p.nsfw && explicitAllowed) return 'explicit';
  if (p.sketchy) return 'suggestive';
  return 'general';
}

// One catalogue entry in the shape every other site answers in.
//
// `page` and `full` are deliberately EMPTY. A card here has no lasting address of either
// kind, and inventing one — the signed preview URL, say — would hand the user a link that
// stops working within the quarter of an hour.
function mapItem(entry) {
  if (!entry || !entry.id) return null;
  const width = Number(entry.width) || 0;
  const height = Number(entry.height) || 0;
  return {
    id: String(entry.id),
    provider: 'znada',
    title: String(entry.title || ''),
    page: '',
    full: '',
    thumb: String(entry.thumb_url || ''),
    resolution: width > 0 && height > 0 ? `${width}x${height}` : '',
    width,
    height,
    // Leave the shared card format unset; the catalogue vouches for its own media.
    format: '',
    purity: entry.rating === 'explicit' ? 'nsfw' : (entry.rating === 'suggestive' ? 'sketchy' : 'sfw'),
    category: 'znada',
    source: '',
    publishedAt: Number(entry.published_at) || 0,
  };
}

function parseCatalog(page) {
  const data = page && typeof page === 'object' ? page : {};
  const items = (Array.isArray(data.items) ? data.items : []).flatMap((entry) => {
    const item = mapItem(entry);
    return item ? [{ ...item, catalogDetails: { fileSize: entry.bytes, format: entry.format } }] : [];
  });
  const next = typeof data.next_cursor === 'string' && data.next_cursor ? data.next_cursor : null;
  return {
    items,
    // ONL-014b speaks in bookmarks; this is how a site that pages by cursor states one.
    // `null` is not "unknown", it is "that was the last of it".
    meta: { nextCursor: next },
  };
}

const PROVIDER = Object.freeze({
  id: 'znada',
  name: 'Znada',
  status: 'active',
  hosts: Object.freeze({
    // Deliberately all empty. Nothing about a catalogue card is a lasting address: the
    // preview is signed and short-lived, the file is minted on demand, and there is no
    // post page at all. Empty means "nothing is allowed here", which is exactly right —
    // every one of the shared address checks must refuse a card from this site.
    page: Object.freeze([]),
    image: Object.freeze([]),
    imageProxyOnly: Object.freeze([]),
    thumb: Object.freeze([]),
  }),
  // Its own group: it is not an alternative to a public site, it is a source of its own.
  group: 'znada',
  // A SESSION, not a key in a file. The difference matters to the handler: a bundled key
  // is read once and kept, while this can appear and disappear while the app runs.
  credentials: Object.freeze({ kind: 'session', required: true }),
  // Which switch in the interface turns this source on. Declared rather than worked out
  // from what kind of site it is.
  sourceKey: 'lumina',
  capabilities: Object.freeze({
    browse: true,
    textSearch: true,
    explicit: 'always',
    topIsAllTime: false,
    fingerprints: Object.freeze([]),
    tagSuggest: false,
    // ONL-015. The site vouches for its own media. The original format shown in
    // Details is not used for client-side capability filtering.
    cardFormat: false,
    // LIB-014 stage 3. The catalogue takes ONE tag: a single `tag` parameter, matched
    // exactly on the server (read from both sides' code, 2026-10-02). With more the site
    // sits the search out like any other site with a limit. The owner's rule: the app
    // treats it as just another site; teaching the server several tags is server work.
    tagLimit: Object.freeze({ max: 1, free: Object.freeze([]), measured: '2026-10-02' }),
  }),
  requestHeaders: Object.freeze({}),
  // Previews are signed URLs the window may load itself.
  loadsDirectly: true,
  // What KIND of card this is, for the windows. Declared, so no window has to ask which
  // site a picture came from — the same reason `loadsDirectly` is on the card.
  cardKind: 'cloud',
});

// The one thing the shared handler asks this site to do.
//
// `ctx.credentials` is the live session — asked for on every call, never cached, because
// signing out has to take effect at once. `ctx.credentials.client` is the typed client
// main already owns; rebuilding the request here would be a second, drifting copy of the
// catalogue's contract.
// LIB-014 stage 3. The words this site is sent: its tags, spelled by the same rule as for
// every other site (lowercase, `_` for a space, search commands refused).
function searchTerms(params) {
  return searchBox.siteTags((params || {}).q);
}

async function search(params, ctx) {
  const o = params || {};
  const session = (ctx && ctx.credentials) || null;
  if (!session || !session.client) return { error: 'unavailable' };
  const tags = searchTerms(o);
  // Never cut a query down to what fits. The shared handler does not ask this site with
  // more than one tag; a caller that does gets a refusal, not somebody else's question.
  if (tags.length > PROVIDER.capabilities.tagLimit.max) return { error: 'tag_limit' };
  const res = await session.client.getCatalog({
    rating: ratingFor(o.purity, session.explicitAllowed),
    tag: tags[0] || undefined,
    cursor: o.cursor || undefined,
    limit: Number(o.limit) > 0 ? Number(o.limit) : 30,
    token: session.token || undefined,
  });
  if (!res || !res.ok) {
    const err = res && res.error;
    if (session.onAuthError) session.onAuthError(res);
    return { error: (err && err.code) || 'network' };
  }
  return parseCatalog(res.data);
}

async function readContent(id, session) {
  if (!session?.client) return { error: 'unavailable' };
  const res = await session.client.getContent(id, { token: session.token || undefined });
  if (session.isCurrent && !session.isCurrent()) return { error: 'session_changed' };
  if (!res.ok) {
    session.onAuthError?.(res);
    return { error: String(res.status || res.error?.code || 'network'), status: res.error?.status };
  }
  return res.data?.id && res.data.id === id ? { content: res.data } : { error: '404' };
}

async function lookup(id, ctx) {
  const result = await readContent(id, ctx.credentials);
  if (result.error) return { error: result.error };
  const content = result.content;
  const item = mapItem({ ...content, thumb_url: content.preview_url });
  item.tags = Array.isArray(content.tags) ? content.tags : [];
  item.format = content.format || '';
  return { item };
}

// CLOUD-001. Details are read only on request. The main process keeps a short-lived
// memo of the metadata, with no signed URLs, keyed to the current client and session.
function createDetailsLookup(getSession, now = Date.now) {
  let scope;
  return async (id) => {
    // The ID is one path segment. Even URL encoding leaves "." and ".." intact.
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return { error: 'invalid_request' };
    const session = getSession();
    if (!session?.client) {
      scope = null;
      return { error: 'unavailable' };
    }
    if (!scope || scope.session.client !== session.client || !scope.session.isCurrent()
      || scope.session.explicitAllowed !== session.explicitAllowed) {
      scope = { session, cached: new Map(), pending: new Map() };
    }
    const requestScope = scope;
    const { cached, pending } = requestScope;
    const cachedEntry = cached.get(id);
    if (cachedEntry && cachedEntry.expiresAt > now()) return cachedEntry.result;
    cached.delete(id);
    if (pending.has(id)) return pending.get(id);

    const task = readContent(id, session).then((result) => {
      if (result.error) {
        const { status } = result;
        return { error: status === 401 || status === 403 || status === 404 ? String(status) : result.error };
      }
      const current = getSession();
      if (scope !== requestScope || current?.client !== session.client
        || current.explicitAllowed !== session.explicitAllowed || !session.isCurrent()) {
        return { error: 'session_changed' };
      }
      const { bytes, format, tags, warnings } = result.content;
      const response = { details: { fileSize: bytes, format, tags, warnings } };
      cached.set(id, { expiresAt: now() + 60_000, result: response });
      if (cached.size > 64) cached.delete(cached.keys().next().value);
      return response;
    }).finally(() => pending.delete(id));
    pending.set(id, task);
    return task;
  };
}

module.exports = { PROVIDER, search, lookup, createDetailsLookup, searchTerms, mapItem, parseCatalog, ratingFor };
