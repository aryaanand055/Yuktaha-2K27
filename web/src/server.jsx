// Draws the public pages on the server, so that search engines, link previews and slow phones get the
// full page at once. nginx keeps each page for a few seconds and falls back to index.html without us.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { StrictMode } from 'react';
import { prerender } from 'react-dom/static';
import { StaticRouter } from 'react-router';
import { App } from './App.jsx';
import { embed, head } from './head.js';
import { kinds } from './season.js';

const { SITE_URL, API_URL = 'http://api:3000', PORT = 3000, TEMPLATE = 'index.html' } = process.env;
const compress = promisify(gzip);
const site = new URL(SITE_URL).origin;
const shell = readFileSync(TEMPLATE, 'utf8');
// With the styles in the page, a phone can show it without waiting for a second download.
const template = shell.replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/, (_, href) => `<style>${readFileSync(join(dirname(TEMPLATE), href), 'utf8')}</style>`);

async function load(path) {
  const get = () => fetch(`${API_URL}/api${path}`, { signal: AbortSignal.timeout(3000) });
  const res = await get().catch(get); // the copy we were talking to may have just stopped
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The API answered ${res.status} for ${path}`);
  return res.json();
}

async function draw(path, kind) {
  const slug = path.match(/^\/events\/([a-z0-9-]+)$/)?.[1];
  if (!slug && path !== '/' && path !== '/events') return null;
  const from = slug ? `/events/${slug}` : '/events';
  const data = await load(from);
  if (!data) return null;
  const cache = { [from]: data };
  let failure;
  const { prelude } = await prerender(
    <StrictMode><StaticRouter location={path + (kind ? `?kind=${kind}` : '')}><App cache={cache} /></StaticRouter></StrictMode>,
    { onError: (err) => { failure = err; } },
  );
  const html = await new Response(prelude).text();
  if (failure) throw failure;
  return template
    .replace(/<!--head-->.*<!--\/head-->/s, () => head({ site, path, kind, event: data.event }))
    .replace('<div id="root"></div>', () => `<div id="root">${html}</div>\n    <script type="application/json" id="data">${embed(cache)}</script>`);
}

async function sitemap() {
  const { events } = await load('/events');
  const paths = ['/', '/events', ...Object.keys(kinds).map((k) => `/events?kind=${k}`), ...events.map((e) => `/events/${e.slug}`)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `<url><loc>${site}${p}</loc></url>`).join('\n')}\n</urlset>\n`;
}

async function answer(req) {
  const { pathname, searchParams } = new URL(req.url, site);
  if (pathname === '/healthz') return ['text/plain', 'ok'];
  if (pathname === '/robots.txt') return ['text/plain', `User-agent: *\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n`];
  if (pathname === '/sitemap.xml') return ['application/xml', await sitemap()];
  const kind = pathname === '/events' && Object.hasOwn(kinds, searchParams.get('kind') ?? '') ? searchParams.get('kind') : '';
  return ['text/html', await draw(pathname, kind)];
}

const server = createServer(async (req, res) => {
  try {
    const [type, text] = await answer(req);
    // For nginx only. It tells browsers to check for a newer page every time.
    res.setHeader('Cache-Control', 'public, max-age=5, stale-while-revalidate=30');
    res.setHeader('Content-Type', `${type}; charset=utf-8`);
    if (text === null) {
      res.statusCode = 404;
      return res.end(shell); // the browser draws the "not found" page
    }
    res.setHeader('ETag', `"${createHash('sha1').update(text).digest('base64url')}"`);
    // Compressed once here rather than for every visitor. nginx unpacks it for anyone who needs that.
    res.setHeader('Content-Encoding', 'gzip');
    res.end(await compress(text));
  } catch (err) {
    console.error(req.url, err);
    res.writeHead(503, { 'Cache-Control': 'no-store' }).end();
  }
});
server.keepAliveTimeout = 75_000; // must outlast nginx's idle connections
server.listen(PORT, () => console.log(`pages listening on ${PORT}`));
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 5000).unref();
});
