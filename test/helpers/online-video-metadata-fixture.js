'use strict';

const http = require('node:http');
const { once } = require('node:events');

const GEL = 'img3.gelbooru.com';
const DAN = 'cdn.donmai.us';
const hash = id => id.toString(16).padStart(32, '0');
const gelPost = (id, width = 640) => ({
  id, file_url: `https://${GEL}/images/gel-${id}.mp4`,
  preview_url: `https://${GEL}/thumbnails/gel-${id}.png`,
  width, height: 360, rating: 'general', tags: 'fixture', md5: hash(id),
});
const danPost = (id, contentId, size) => ({
  id, file_url: `https://${DAN}/original/dan-${id}.mp4`,
  preview_file_url: `https://${DAN}/preview/dan-${id}.png`,
  image_width: 640, image_height: 360, rating: 'g', tag_string_general: 'fixture',
  file_size: size, media_asset: { duration: 4.25 }, md5: hash(contentId),
});
const THUMB = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKfQAAAAASUVORK5CYII=', 'base64');

async function startFixture({ video = Buffer.from('0123456789'), thumbnails = [], extraCards = 0, onRequest = () => {} } = {}) {
  const actualFetch = globalThis.fetch;
  const ledger = [];
  const gel = [gelPost(1), gelPost(2), ...Array.from({ length: extraCards }, (_, i) => gelPost(20 + i))];
  const dan = [danPost(3, 3, video.length), danPost(4, 2, video.length)];
  const server = http.createServer((req, res) => {
    const url = new URL(new URL(req.url, 'http://127.0.0.1').searchParams.get('url'));
    const range = req.headers.range || '';
    const entry = { host: url.host, path: url.pathname, method: req.method, range };
    ledger.push(entry);
    onRequest(entry);
    const json = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (url.host === 'gelbooru.com' && url.searchParams.get('s') === 'post') {
      return json({ post: gel, '@attributes': { count: gel.length, offset: 0 } });
    }
    if (url.host === 'danbooru.donmai.us' && url.pathname === '/posts.json') return json(dan);
    if (url.host === 'danbooru.donmai.us' && url.pathname === '/counts/posts.json') return json({ counts: { posts: dan.length } });
    if ([GEL, DAN].includes(url.host) && url.pathname.endsWith('.png') && req.method === 'GET') {
      const index = url.host === DAN ? 1 : Number(url.pathname.match(/(\d+)\.png$/)?.[1]) === 2 ? 2 : 0;
      const image = thumbnails[index] || THUMB;
      return res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': image.length,
        'Cache-Control': 'public, max-age=3600' }).end(image);
    }
    if ([GEL, DAN].includes(url.host) && url.pathname.endsWith('.mp4') && req.method === 'GET') {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      const start = match ? Number(match[1]) : 0;
      const end = match?.[2] ? Math.min(Number(match[2]), video.length - 1) : video.length - 1;
      if (start > end) return res.writeHead(416).end();
      const headers = { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1 };
      if (match) headers['Content-Range'] = `bytes ${start}-${end}/${video.length}`;
      return res.writeHead(match ? 206 : 200, headers).end(video.subarray(start, end + 1));
    }
    return res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    ledger,
    fetch(input, options) {
      const endpoint = new URL(`http://127.0.0.1:${server.address().port}/`);
      endpoint.searchParams.set('url', String(input));
      return actualFetch(endpoint, options);
    },
    close() { server.close(); server.closeAllConnections(); },
  };
}

module.exports = { startFixture, gelPost, danPost };
