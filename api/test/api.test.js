import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, beforeEach, test } from 'node:test';

// A stand-in for the PSG payment portal.
const portal = { paid: new Map(), down: false };
const portalServer = http.createServer((req, res) => {
  if (portal.down) return res.writeHead(500).end();
  const phone = req.url.match(/GetRegDetail\/(\d+)/)?.[1];
  const ids = portal.paid.get(phone);
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ isError: false, result: ids ? [{ EventDetails: ids.map((id) => ({ Participant_type: id, Paid_status: 1 })) }] : [] }));
});
await new Promise((r) => portalServer.listen(0, r));

process.env.MONGO_URL = process.env.TEST_MONGO_URL ?? 'mongodb://127.0.0.1:27017/yuktaha_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/9';
process.env.EMS_BASE_URL = `http://127.0.0.1:${portalServer.address().port}`;
process.env.EMS_EVENT_ID = 'TEST';
process.env.SITE_URL = 'http://site.test';

const { app } = await import('../src/app.js');
const { connectDb, Event, mongoose, Payment, Registration, User } = await import('../src/db.js');
const { passCode } = await import('../src/auth.js');
const { redis } = await import('../src/redis.js');
const { closeQueue, getQueue } = await import('../src/queue.js');
const { repairSeats, sweepPending } = await import('../src/registrations.js');

let base;
let server;
let n = 0;

async function call(method, path, body, cookie, headers = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body && { 'content-type': 'application/json' }), ...(cookie && { cookie }), ...headers },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  const json = res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null;
  return { status: res.status, json, text, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

async function mailed(template, to) {
  const jobs = await getQueue().getJobs(['waiting', 'prioritized', 'delayed']);
  return jobs.filter((j) => j.data.template === template && j.data.to === to).sort((a, b) => b.timestamp - a.timestamp)[0]?.data.data;
}

const person = () => {
  n++;
  return { name: `Person ${n}`, email: `p${n}@example.com`, phone: `9${String(n).padStart(9, '0')}`, college: 'Test College', password: 'correct horse' };
};

async function account(patch) {
  const p = person();
  const { cookie } = await call('POST', '/api/auth/signup', p);
  const user = await User.findOneAndUpdate({ email: p.email }, { $set: { emailVerified: true, ...patch } }, { returnDocument: 'after' });
  return { ...p, cookie, user };
}

const member = () => {
  const { password: _, ...m } = person();
  return m;
};

const makeEvent = (patch = {}) =>
  Event.create({
    slug: `event-${++n}`, kind: 'technical', title: `Event ${n}`, status: 'open', capacity: 100, teamMin: 1, teamMax: 3,
    stages: [{ name: 'Entry', fee: 350, feeUnit: 'team', paymentId: 1000 + n }], ...patch,
  });

const join = (event, who, members = []) => call('POST', `/api/events/${event.slug}/register`, { teamName: 'Team', members }, who.cookie);
const seats = async (event) => (await Event.findById(event._id)).seatsTaken;

before(async () => {
  await connectDb();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(async () => {
  portal.paid.clear();
  portal.down = false;
  await Promise.all([User, Event, Registration, Payment].map((m) => m.deleteMany({})));
  await redis.flushdb();
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await redis.flushdb();
  await closeQueue();
  redis.disconnect();
  await mongoose.disconnect();
  server.close();
  portalServer.close();
});

test('signing up, confirming the email and logging in', async () => {
  const p = person();
  const up = await call('POST', '/api/auth/signup', p);
  assert.equal(up.status, 201);
  assert.match(up.json.user.yuktahaId, /^YUK2K27\d{4,}$/);
  assert.equal(up.text.includes('passwordHash'), false);

  const event = await makeEvent();
  assert.equal((await join(event, up)).json.error, 'unverified');
  assert.equal((await call('POST', '/api/auth/verify-email', { code: '000000' }, up.cookie)).status, 400);
  const { code } = await mailed('code', p.email);
  assert.equal((await call('POST', '/api/auth/verify-email', { code }, up.cookie)).json.user.emailVerified, true);

  assert.equal((await call('POST', '/api/auth/login', { email: p.email, password: 'wrong' })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { email: p.email.toUpperCase(), password: p.password })).status, 200);
  assert.equal((await call('POST', '/api/auth/signup', { ...person(), email: p.email })).json.error, 'email-taken');
  assert.equal((await call('POST', '/api/auth/signup', { ...person(), phone: p.phone })).json.error, 'phone-taken');
});

test('guessing a confirmation code is cut off', async () => {
  const p = person();
  const { cookie } = await call('POST', '/api/auth/signup', p);
  const { code } = await mailed('code', p.email);
  const wrong = code === '111111' ? '222222' : '111111';
  for (let i = 0; i < 6; i++) await call('POST', '/api/auth/verify-email', { code: wrong }, cookie);
  assert.equal((await call('POST', '/api/auth/verify-email', { code }, cookie)).status, 429);
});

test('signing up again with an unconfirmed email signs out the first attempt', async () => {
  const p = person();
  const first = await call('POST', '/api/auth/signup', p);
  await call('POST', '/api/auth/signup', { ...person(), email: p.email });
  assert.equal((await call('GET', '/api/auth/me', undefined, first.cookie)).json.user, null);
});

test('a reset link works once and signs out other sessions', async () => {
  const a = await account();
  assert.equal((await call('POST', '/api/auth/forgot-password', { email: a.email })).status, 204);
  assert.equal((await call('POST', '/api/auth/forgot-password', { email: 'nobody@example.com' })).status, 204);
  const { token } = await mailed('reset', a.email);
  assert.equal((await call('POST', '/api/auth/reset-password', { token, password: 'new password' })).status, 200);
  assert.equal((await call('POST', '/api/auth/reset-password', { token, password: 'another one' })).status, 400);
  assert.equal((await call('GET', '/api/auth/me', undefined, a.cookie)).json.user, null);
  assert.equal((await call('POST', '/api/auth/login', { email: a.email, password: 'new password' })).status, 200);
});

test('writes from another website are refused', async () => {
  const a = await account();
  assert.equal((await call('POST', '/api/auth/logout', undefined, a.cookie, { origin: 'http://evil.test' })).status, 403);
  assert.equal((await call('POST', '/api/auth/logout', undefined, a.cookie, { origin: 'http://site.test' })).status, 204);
});

test('the last seats cannot be sold twice', async () => {
  const event = await makeEvent({ capacity: 5 });
  const people = await Promise.all(Array.from({ length: 20 }, () => account()));
  const results = await Promise.all(people.map((p) => join(event, p)));
  assert.equal(results.filter((r) => r.status === 201).length, 5);
  assert.ok(results.filter((r) => r.status !== 201).every((r) => r.json.error === 'full'));
  assert.equal(await seats(event), 5);
});

test('a person can only be on one team per event, even with simultaneous requests', async () => {
  const event = await makeEvent();
  const shared = member();
  const people = await Promise.all(Array.from({ length: 6 }, () => account()));
  const results = await Promise.all(people.map((p) => join(event, p, [shared])));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.match(results.find((r) => r.status === 409).json.message, new RegExp(shared.name));
  assert.equal(await seats(event), 2);
});

test('team rules are enforced', async () => {
  const event = await makeEvent({ teamMin: 2, teamMax: 2 });
  const a = await account();
  assert.equal((await join(event, a)).json.error, 'team-size');
  assert.equal((await join(event, a, [{ ...member(), email: a.email }])).json.error, 'repeated-member');
  await Event.updateOne({ _id: event._id }, { status: 'closed' });
  assert.equal((await join(event, a, [member()])).json.error, 'not-open');
  assert.equal(await seats(event), 0);
});

test('a payment confirms the team once, and cannot confirm a second team', async () => {
  const event = await makeEvent();
  const a = await account();
  const { id } = (await join(event, a)).json.registration;
  const check = () => call('POST', `/api/me/registrations/${id}/check-payment`, undefined, a.cookie);
  assert.equal((await check()).json.paid, false);

  portal.down = true;
  assert.equal((await check()).json.error, 'portal-down');
  portal.down = false;

  portal.paid.set(a.phone, [event.stages[0].paymentId]);
  const both = await Promise.all([check(), check()]);
  assert.ok(both.every((r) => r.json.paid && r.json.registration.status === 'confirmed'));
  assert.equal(await Payment.countDocuments(), 1);

  // Same phone number and event, different team.
  const b = await account();
  const other = await Registration.create({
    event: event._id, leader: b.user._id, status: 'pending', members: [{ name: b.name, email: b.email, phone: a.phone, college: 'X' }],
  });
  const r = await call('POST', `/api/me/registrations/${other._id}/check-payment`, undefined, b.cookie);
  assert.equal(r.json.error, 'payment-used');
});

test('an unpaid hold expires, but not while the portal is down, and a late payment restores it', async () => {
  const event = await makeEvent();
  const a = await account();
  const { id } = (await join(event, a, [member()])).json.registration;
  await Registration.updateOne({ _id: id }, { holdUntil: new Date(Date.now() - 1000) });

  portal.down = true;
  assert.equal((await sweepPending()).expired, 0);
  assert.equal(await seats(event), 2);

  portal.down = false;
  assert.equal((await sweepPending()).expired, 1);
  assert.equal(await seats(event), 0);

  portal.paid.set(a.phone, [event.stages[0].paymentId]);
  const late = await call('POST', `/api/me/registrations/${id}/check-payment`, undefined, a.cookie);
  assert.equal(late.json.registration.status, 'confirmed');
  assert.equal(await seats(event), 2);
});

test('the sweep confirms a payment nobody came back to check', async () => {
  const event = await makeEvent();
  const a = await account();
  const { id } = (await join(event, a)).json.registration;
  await Registration.updateOne({ _id: id }, { holdUntil: new Date(Date.now() - 1000) });
  portal.paid.set(a.phone, [event.stages[0].paymentId]);
  assert.deepEqual(await sweepPending(), { confirmed: 1, expired: 0, unreachable: 0 });
});

test('cancelling frees the seats, and only the leader can do it', async () => {
  const event = await makeEvent();
  const a = await account();
  const b = await account();
  const { id } = (await join(event, a)).json.registration;
  assert.equal((await call('DELETE', `/api/me/registrations/${id}`, undefined, b.cookie)).status, 404);
  assert.equal((await call('DELETE', `/api/me/registrations/${id}`, undefined, a.cookie)).status, 204);
  assert.equal(await seats(event), 0);
  assert.equal((await join(event, a)).status, 201);
});

test('a team moves from a free round to a paid one', async () => {
  const event = await makeEvent({ stages: [{ name: 'Round 1', fee: 0 }, { name: 'Round 2', fee: 1000, paymentId: 77 }] });
  const a = await account();
  const admin = await account({ role: 'admin' });
  const reg = (await join(event, a)).json.registration;
  assert.equal(reg.status, 'confirmed');
  assert.equal((await call('POST', `/api/staff/registrations/${reg.id}/advance`, undefined, admin.cookie)).status, 204);
  const mine = (await call('GET', '/api/me', undefined, a.cookie)).json.registrations[0];
  assert.deepEqual([mine.stage, mine.status, mine.amountDue], ['Round 2', 'pending', 1000]);
  assert.equal((await call('DELETE', `/api/me/registrations/${reg.id}`, undefined, a.cookie)).json.error, 'qualified');
  portal.paid.set(a.phone, [77]);
  assert.equal((await sweepPending()).confirmed, 1);
});

test('staff only reach their own events, and participants reach none', async () => {
  const mine = await makeEvent();
  const other = await makeEvent();
  const a = await account();
  const c = await account({ role: 'coordinator', events: [mine.slug] });
  assert.equal((await call('GET', '/api/staff/events', undefined, a.cookie)).status, 403);
  assert.equal((await call('GET', '/api/staff/events')).status, 401);
  assert.deepEqual((await call('GET', '/api/staff/events', undefined, c.cookie)).json.events.map((e) => e.slug), [mine.slug]);
  assert.equal((await call('GET', `/api/staff/events/${other.slug}/registrations`, undefined, c.cookie)).status, 403);
  assert.equal((await call('GET', `/api/staff/events/${other.slug}/registrations.csv`, undefined, c.cookie)).status, 403);
  assert.equal((await call('PATCH', `/api/staff/events/${mine.slug}`, { status: 'closed' }, c.cookie)).status, 403);
  assert.equal((await call('PUT', '/api/staff/roles', { email: a.email, role: 'admin' }, c.cookie)).status, 403);
});

test('check-in needs a genuine pass and a paid team, and works once', async () => {
  const event = await makeEvent();
  const a = await account();
  const c = await account({ role: 'coordinator', events: [event.slug] });
  const { id } = (await join(event, a)).json.registration;
  const scan = (code) => call('POST', '/api/staff/checkin', { event: event.slug, code }, c.cookie);
  assert.equal((await scan(passCode(a.user.yuktahaId))).json.error, 'unpaid');
  portal.paid.set(a.phone, [event.stages[0].paymentId]);
  await call('POST', `/api/me/registrations/${id}/check-payment`, undefined, a.cookie);
  assert.equal((await scan(`${a.user.yuktahaId}.forged-signature`)).json.error, 'unknown-pass');
  assert.equal((await scan(passCode(a.user.yuktahaId))).json.already, false);
  assert.equal((await scan(a.user.yuktahaId.toLowerCase())).json.already, true);
});

test('public event data never includes payment IDs or participants', async () => {
  const event = await makeEvent();
  await join(event, await account());
  for (const path of ['/api/events', `/api/events/${event.slug}`]) {
    const { text } = await call('GET', path);
    assert.equal(/paymentId|members|@example/.test(text), false);
  }
});

test('spreadsheet exports neutralise formulas', async () => {
  const event = await makeEvent();
  const admin = await account({ role: 'admin' });
  await call('POST', `/api/events/${event.slug}/register`, { teamName: '=HYPERLINK("x")' }, (await account()).cookie);
  const { text } = await call('GET', `/api/staff/events/${event.slug}/registrations.csv`, undefined, admin.cookie);
  assert.ok(text.includes(`"'=HYPERLINK(""x"")"`));
});

test('registration cannot open until every paid round has a payment ID', async () => {
  const event = await makeEvent({ status: 'announced', stages: [{ name: 'Entry', fee: 100, paymentId: null }] });
  const admin = await account({ role: 'admin' });
  const patch = (b) => call('PATCH', `/api/staff/events/${event.slug}`, b, admin.cookie);
  assert.equal((await patch({ status: 'open' })).json.error, 'no-payment-id');
  assert.equal((await patch({ status: 'open', stages: [{ name: 'Entry', fee: 100, feeUnit: 'team', paymentId: 5 }] })).status, 204);
});

test('seat counts repair themselves after a crash', async () => {
  const event = await makeEvent({ seatsTaken: 7, seatsChangedAt: new Date(Date.now() - 600_000) });
  assert.equal(await repairSeats(), 1);
  assert.equal(await seats(event), 0);
});
