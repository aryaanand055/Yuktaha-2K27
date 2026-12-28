// Run after `npm run build`. Starts the built page server against a stand-in API.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

const event = {
  slug: 'papertrix', kind: 'technical', title: 'Papertrix </script><b>', tagline: 'Papers', club: 'CSE', summary: 'Present "your" research.', status: 'open',
  teamMin: 2, teamMax: 4, fee: 200, feeUnit: 'team', prizes: [], seatsLeft: 10, stages: [{ name: 'Entry', fee: 200, feeUnit: 'team' }],
};
let up = true;
let child;
let base;
const api = createServer((req, res) => {
  const data = { '/api/events': { events: [event] }, '/api/events/papertrix': { event } }[req.url];
  res.writeHead(!up ? 500 : data ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(data ?? {}));
});

before(async () => {
  await once(api.listen(0), 'listening');
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  child = spawn('node', ['dist-server/server.js'], {
    env: { ...process.env, NODE_ENV: 'production', PORT: port, TEMPLATE: 'dist/index.html', SITE_URL: 'https://example.org/', API_URL: `http://127.0.0.1:${api.address().port}` },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  await once(child.stdout, 'data');
  base = `http://127.0.0.1:${port}`;
});
after(() => {
  child.kill();
  api.close();
  api.closeAllConnections();
});
const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, headers: res.headers, text: await res.text() };
};

test('an event page has its text, title and preview, and event text cannot break out of the markup', async () => {
  const { status, text } = await get('/events/papertrix');
  assert.equal(status, 200);
  assert.match(text, /<title>Papertrix &lt;\/script&gt;&lt;b&gt; \| Yuktaha 2K27<\/title>/);
  assert.match(text, /<link rel="canonical" href="https:\/\/example\.org\/events\/papertrix" \/>/);
  assert.match(text, /content="Present &quot;your&quot; research\. Team of 2 to 4\. Entry ₹200 per team\."/);
  assert.match(text, /<h1>Papertrix/);
  assert.ok(!text.includes('</script><b>'));
});
test('pages carry no inline code, which the security policy would block', async () => {
  for (const path of ['/', '/events', '/events/papertrix']) {
    const scripts = (await get(path)).text.match(/<script(?![^>]*\bsrc=)[^>]*>/g);
    assert.ok(scripts.every((s) => /type="application\/(ld\+)?json"/.test(s)), `${path}: ${scripts}`);
  }
});
test('each kind of event has its own page, and other values are ignored', async () => {
  assert.match((await get('/events?kind=workshop')).text, /<title>Workshops \|.*canonical" href="https:\/\/example\.org\/events\?kind=workshop"/s);
  assert.match((await get('/events?kind=constructor')).text, /canonical" href="https:\/\/example\.org\/events"/);
});
test('a wrong address is a 404 that the browser can still draw', async () => {
  for (const path of ['/events/nope', '/elsewhere']) {
    const { status, text } = await get(path);
    assert.equal(status, 404);
    assert.match(text, /<div id="root"><\/div>/);
  }
});
test('the sitemap lists every event and robots.txt points to it', async () => {
  assert.match((await get('/sitemap.xml')).text, /<loc>https:\/\/example\.org\/events\/papertrix<\/loc>/);
  assert.match((await get('/robots.txt')).text, /Sitemap: https:\/\/example\.org\/sitemap\.xml/);
});
test('when the API fails, the answer is an error that nothing will cache', async () => {
  up = false;
  const { status, headers } = await get('/events');
  up = true;
  assert.equal(status, 503);
  assert.equal(headers.get('cache-control'), 'no-store');
});
