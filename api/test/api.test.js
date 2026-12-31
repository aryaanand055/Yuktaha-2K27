import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, beforeEach, test } from 'node:test';

// A stand-in for the PSG payment portal.
const portal = { paid: new Map(), processing: new Map(), who: new Map(), asked: 0, down: false };
const portalServer = http.createServer((req, res) => {
  if (portal.down) return res.writeHead(500).end();
  portal.asked++;
  const phone = req.url.match(/GetRegDetail\/(\d+)/)?.[1];
  const ids = portal.paid.get(phone);
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ isError: false, result: ids ? [{ ...portal.who.get(phone), EventDetails: [...ids.map((id) => ({ Participant_type: id, Paid_status: 1 })), ...(portal.processing.get(phone) ?? []).map((id) => ({ Participant_type: id, Paid_status: 2 }))] }] : [] }));
});
await new Promise((r) => portalServer.listen(0, r));

process.env.MONGO_URL = process.env.TEST_MONGO_URL ?? 'mongodb://127.0.0.1:27017/yuktaha_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/9';
process.env.EMS_BASE_URL = `http://127.0.0.1:${portalServer.address().port}`;
process.env.EMS_EVENT_ID = 'TEST';
process.env.EMS_WEBHOOK_SECRET = 'webhook secret for the tests only';
process.env.SITE_URL = 'http://site.test';

const { app } = await import('../src/app.js');
const { Audit, College, connectDb, Event, Fault, Hook, Issue, mongoose, Payment, PortalEntry, Receipt, Registration, User } = await import('../src/db.js');
const { passCode, purgeUnconfirmed } = await import('../src/auth.js');
const { redis } = await import('../src/redis.js');
const { closeQueue, getQueue } = await import('../src/queue.js');
const { repairSeats } = await import('../src/registrations.js');
const { processHook, recheckConfirmed, recheckReleased, repairPaymentEvents, sweepPending } = await import('../src/payments.js');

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
  portal.processing.clear();
  portal.who.clear();
  portal.down = false;
  await Promise.all([User, College, Event, Fault, PortalEntry, Registration, Payment, Audit, Hook, Issue, Receipt].map((m) => m.deleteMany({})));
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
    event: event._id, leader: b.user._id, status: 'pending', size: 1, members: [{ name: b.name, email: b.email, phone: a.phone, college: 'X' }],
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
  const scan = (code, scanned = code.includes('.')) => call('POST', '/api/staff/checkin', { event: event.slug, code, scanned }, c.cookie);
  assert.equal((await scan(passCode(a.user.yuktahaId))).json.error, 'unpaid');
  portal.paid.set(a.phone, [event.stages[0].paymentId]);
  await call('POST', `/api/me/registrations/${id}/check-payment`, undefined, a.cookie);
  assert.equal((await scan(`${a.user.yuktahaId}.forged-signature`)).json.error, 'unknown-pass');
  // IDs can be guessed, so a QR code holding only an ID is not a pass.
  assert.equal((await scan(a.user.yuktahaId, true)).json.error, 'unknown-pass');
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
  assert.equal((await patch({ stages: [{ name: 'Entry', fee: 100, feeUnit: 'team', paymentId: null }] })).json.error, 'no-payment-id');
});

test('seat counts repair themselves after a crash', async () => {
  const event = await makeEvent({ seatsTaken: 7, seatsChangedAt: new Date(Date.now() - 600_000) });
  assert.equal(await repairSeats(), 1);
  assert.equal(await seats(event), 0);
});

test('staff need a code from their email as well as their password', async () => {
  const s = await account({ role: 'admin' });
  const first = await call('POST', '/api/auth/login', { email: s.email, password: s.password });
  assert.equal(first.status, 202);
  assert.equal(first.cookie, undefined);
  const { step } = first.json;
  const { code } = await mailed('login', s.email);
  const wrong = code === '111111' ? '222222' : '111111';
  assert.equal((await call('POST', '/api/auth/login-code', { step, code: wrong })).json.error, 'wrong-code');
  const done = await call('POST', '/api/auth/login-code', { step, code });
  assert.equal((await call('GET', '/api/staff/admin/audit', undefined, done.cookie)).status, 200);
  assert.equal((await call('POST', '/api/auth/login-code', { step, code })).json.error, 'login-expired');

  const again = (await call('POST', '/api/auth/login', { email: s.email, password: s.password })).json.step;
  const right = (await mailed('login', s.email)).code;
  for (let i = 0; i < 6; i++) await call('POST', '/api/auth/login-code', { step: again, code: right === '333333' ? '444444' : '333333' });
  assert.equal((await call('POST', '/api/auth/login-code', { step: again, code: right })).status, 429);
});

test('a new role signs the person out, and staff actions are recorded', async () => {
  const admin = await account({ role: 'admin' });
  const a = await account();
  const event = await makeEvent();
  assert.equal((await call('PUT', '/api/staff/roles', { email: a.email, role: 'coordinator', events: [event.slug] }, admin.cookie)).status, 200);
  assert.equal((await call('GET', '/api/auth/me', undefined, a.cookie)).json.user, null);
  await call('GET', `/api/staff/events/${event.slug}/registrations.csv`, undefined, admin.cookie);
  const { rows: entries } = (await call('GET', '/api/staff/admin/audit', undefined, admin.cookie)).json;
  assert.deepEqual(entries.map((e) => [e.actor, e.action]), [[admin.email, 'export'], [admin.email, 'set role']]);
});

test('password guessing on one account is cut off, and a reset lets the owner back in', async () => {
  const a = await account();
  await redis.set(`rl:login-fail:${a.email}`, 49, 'EX', 3600);
  assert.equal((await call('POST', '/api/auth/login', { email: a.email, password: 'wrong' })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { email: a.email, password: a.password })).status, 429);
  await call('POST', '/api/auth/forgot-password', { email: a.email });
  const { token } = await mailed('reset', a.email);
  await call('POST', '/api/auth/reset-password', { token, password: 'fresh start here' });
  assert.equal((await call('POST', '/api/auth/login', { email: a.email, password: 'fresh start here' })).status, 200);
});

test('only the newest reset link works', async () => {
  const a = await account();
  await call('POST', '/api/auth/forgot-password', { email: a.email });
  const { token } = await mailed('reset', a.email);
  await call('POST', '/api/auth/forgot-password', { email: a.email });
  assert.equal((await call('POST', '/api/auth/reset-password', { token, password: 'fresh start here' })).json.error, 'link-expired');
});

test('easy passwords are refused', async () => {
  for (const password of ['password123', 'Yuktaha@2027', '9876543210', 'aaaaaaaaaa']) {
    assert.equal((await call('POST', '/api/auth/signup', { ...person(), password })).json.field, 'password', password);
  }
});

test('mail to unconfirmed addresses never carries text the sender typed', async () => {
  const p = { ...person(), name: 'Win a phone at evil.test' };
  await call('POST', '/api/auth/signup', p);
  assert.deepEqual(Object.keys(await mailed('code', p.email)), ['code']);
});

const details = (p) => ({ name: p.name, email: p.email, phone: p.phone, college: p.college });
const act = (who, id, path, body) => call('POST', `/api/me/registrations/${id}/${path}`, body, who.cookie);
const mine = async (who) => (await call('GET', '/api/me', undefined, who.cookie)).json.registrations;

test('members are emailed, and must log in and approve before they can enter', async () => {
  const event = await makeEvent({ teamMin: 2 });
  const [a, b] = [await account(), await account()];
  const c = await account({ role: 'coordinator', events: [event.slug] });
  const { id } = (await join(event, a, [{ ...details(b), name: 'Typed wrongly' }])).json.registration;
  assert.deepEqual(await mailed('invite', b.email), { leader: a.name, team: 'Team', event: event.title });
  assert.equal((await mine(b))[0].invited, true);

  // Paying does not wait for the approval.
  portal.paid.set(a.phone, [event.stages[0].paymentId]);
  assert.equal((await act(a, id, 'check-payment')).json.paid, true);
  const scan = () => call('POST', '/api/staff/checkin', { event: event.slug, code: passCode(b.user.yuktahaId), scanned: true }, c.cookie);
  assert.equal((await scan()).json.error, 'not-approved');

  assert.equal((await act(a, id, 'approve')).status, 409);
  assert.equal((await act(b, id, 'approve')).status, 204);
  assert.equal((await act(b, id, 'decline')).status, 409);
  assert.ok(await mailed('teamReady', a.email));
  const [reg] = await mine(a);
  assert.deepEqual([reg.teamComplete, reg.members[1].name], [true, b.name]);
  assert.equal((await scan()).json.already, false);
});

test('the leader can change a member until that member approves, even after paying', async () => {
  const event = await makeEvent({ teamMin: 2, stages: [{ name: 'Entry', fee: 150, feeUnit: 'person', paymentId: 5 }] });
  const [a, b, c] = [await account(), await account(), await account()];
  const { id } = (await join(event, a, [details(b)])).json.registration;
  portal.paid.set(a.phone, [5]);
  await act(a, id, 'check-payment');

  assert.equal((await act(b, id, 'members/replace', { email: b.email, member: details(c) })).status, 404);
  assert.equal((await act(a, id, 'members/replace', { email: b.email, member: details(a) })).json.error, 'repeated-member');
  assert.equal((await act(a, id, 'members/replace', { email: b.email, member: details(c) })).status, 204);
  assert.ok(await mailed('invite', c.email));
  assert.equal((await mine(b)).length, 0);
  // The number of people was paid for.
  assert.equal((await act(a, id, 'members/add', member())).json.error, 'already-paid');

  assert.equal((await act(c, id, 'approve')).status, 204);
  assert.equal((await act(a, id, 'members/replace', { email: c.email, member: details(b) })).json.error, 'changed');
  assert.equal((await act(a, id, 'members/replace', { email: a.email, member: details(b) })).json.error, 'changed');
  assert.equal(await seats(event), 2);
});

test('declining frees the person and leaves a place for the leader to fill', async () => {
  const event = await makeEvent({ teamMin: 2 });
  const [a, b, c] = [await account(), await account(), await account()];
  const { id } = (await join(event, a, [details(b)])).json.registration;
  assert.equal((await join(event, b, [member()])).json.error, 'already-registered');
  assert.equal((await act(b, id, 'decline')).status, 204);
  assert.equal((await mailed('declined', a.email)).member, b.name);
  const [reg] = await mine(a);
  assert.deepEqual([reg.emptyPlaces, reg.declined, reg.members.length], [1, [b.name], 1]);
  assert.equal(await seats(event), 2);
  assert.equal((await join(event, b, [member()])).status, 201);
  assert.equal((await act(a, id, 'members/add', details(b))).json.error, 'already-registered');
  assert.equal((await act(a, id, 'members/add', details(c))).status, 204);
  assert.equal(await seats(event), 4);
});

test('adding and removing people before paying keeps seats and fee right', async () => {
  const event = await makeEvent({ capacity: 3, stages: [{ name: 'Entry', fee: 150, feeUnit: 'person', paymentId: 5 }] });
  const a = await account();
  const [x, y] = [member(), member()];
  const { id } = (await join(event, a, [x])).json.registration;
  // Two clicks at once must not add the same person or place twice.
  const both = await Promise.all([act(a, id, 'members/add', y), act(a, id, 'members/add', y)]);
  assert.equal(both.filter((r) => r.status === 204).length, 1);
  assert.equal(await seats(event), 3);
  assert.equal((await mine(a))[0].amountDue, 450);
  assert.equal((await act(a, id, 'members/add', member())).json.error, 'team-size');
  assert.equal((await act(a, id, 'members/remove', { email: y.email })).status, 204);
  assert.equal(await seats(event), 2);
  assert.equal((await mine(a))[0].amountDue, 300);

  // The leader has paid but nobody has noticed yet: the size must not change, and the money must count.
  portal.paid.set(a.phone, [5]);
  assert.equal((await act(a, id, 'members/remove', { email: x.email })).json.error, 'already-paid');
  assert.equal((await call('DELETE', `/api/me/registrations/${id}`, undefined, a.cookie)).status, 409);
  assert.equal((await mine(a))[0].status, 'confirmed');
  assert.equal((await Payment.findOne()).amount, 300);
});

test('cancelling waits while the portal is down, in case the team has paid', async () => {
  const event = await makeEvent();
  const a = await account();
  const { id } = (await join(event, a)).json.registration;
  portal.down = true;
  assert.equal((await call('DELETE', `/api/me/registrations/${id}`, undefined, a.cookie)).json.error, 'portal-down');
  portal.down = false;
  assert.equal((await call('DELETE', `/api/me/registrations/${id}`, undefined, a.cookie)).status, 204);
});

test('names cannot carry web addresses into invitation emails', async () => {
  const event = await makeEvent();
  const a = await account();
  for (const teamName of ['Win at evil.com', 'http://x', 'www.prize']) {
    assert.equal((await call('POST', `/api/events/${event.slug}/register`, { teamName, members: [] }, a.cookie)).json.field, 'teamName', teamName);
  }
  assert.equal((await call('POST', '/api/auth/signup', { ...person(), name: 'S. Arun Kumar' })).status, 201);
});

const hook = (data, { secret = process.env.EMS_WEBHOOK_SECRET, time = Math.floor(Date.now() / 1000) } = {}) => {
  const raw = JSON.stringify(data);
  const sig = crypto.createHmac('sha256', secret).update(`${time}.${raw}`).digest('hex');
  return fetch(`${base}/api/payments/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-yuktaha-timestamp': String(time), 'x-yuktaha-signature': sig }, body: raw });
};

test('the webhook refuses forged, altered and old calls', async () => {
  const data = { id: 'T1', phone: '9876543210', paymentId: 5 };
  assert.equal((await hook(data, { secret: 'a guess at the secret, which is wrong' })).status, 401);
  assert.equal((await hook(data, { time: Math.floor(Date.now() / 1000) - 600 })).status, 401);
  assert.equal((await call('POST', '/api/payments/webhook', data)).status, 401);
  assert.equal(await Hook.countDocuments(), 0);
  assert.equal((await hook(data)).status, 202);
  assert.equal((await hook(data)).status, 202);
  assert.equal(await Hook.countDocuments(), 1);
  assert.equal((await getQueue().getJobs(['waiting'])).filter((j) => j.name === 'hook').length, 1);
});

test('a webhook call confirms a team only if the portal agrees', async () => {
  const event = await makeEvent();
  const a = await account();
  const { id } = (await join(event, a)).json.registration;
  const paymentId = event.stages[0].paymentId;
  await hook({ id: 'T1', phone: a.phone, paymentId });
  await assert.rejects(processHook('T1', false));
  await processHook('T1', true);
  assert.equal((await Registration.findById(id)).status, 'pending');
  assert.equal((await Issue.findById('hook:T1')).kind, 'webhook');

  portal.paid.set(a.phone, [paymentId]);
  await hook({ id: 'T2', phone: a.phone, paymentId });
  await Promise.all([processHook('T2', false), sweepPending(), act(a, id, 'check-payment')]);
  assert.equal((await Registration.findById(id)).status, 'confirmed');
  assert.equal((await Hook.findById('T2')).state, 'confirmed');
  assert.equal(await Payment.countDocuments(), 1);
});

test('money that arrives after a team was released is never lost', async () => {
  const event = await makeEvent();
  const [a, b] = [await account(), await account()];
  const late = (await join(event, a)).json.registration.id;
  const gone = (await join(event, b)).json.registration.id;
  await Registration.updateOne({ _id: late }, { holdUntil: new Date(0) });
  await sweepPending();
  await call('DELETE', `/api/me/registrations/${gone}`, undefined, b.cookie);
  for (const p of [a, b]) portal.paid.set(p.phone, [event.stages[0].paymentId]);
  assert.deepEqual(await recheckReleased(), { restored: 1, flagged: 1 });
  assert.equal((await Registration.findById(late)).status, 'confirmed');
  assert.equal(await seats(event), 1);
  assert.equal((await Issue.find({ open: true })).map((i) => i.kind).join(), 'cancelled');
  await recheckReleased();
  assert.equal(await Issue.countDocuments(), 1);
});

test('a reversed payment and a stranger’s payment are both flagged', async () => {
  const event = await makeEvent();
  const a = await account();
  const { id } = (await join(event, a)).json.registration;
  portal.paid.set(a.phone, [event.stages[0].paymentId]);
  portal.who.set(a.phone, { Name: 'Somebody Else', Email: 'else@example.com' });
  await act(a, id, 'check-payment');
  assert.equal(await recheckConfirmed(), 0);
  portal.paid.set(a.phone, []);
  assert.equal(await recheckConfirmed(), 1);
  assert.deepEqual((await Issue.find().sort({ kind: 1 })).map((i) => i.kind), ['payer', 'reversed']);
});

test('the same receipt cannot be recorded for two teams', async () => {
  const event = await makeEvent();
  const admin = await account({ role: 'admin' });
  const ids = [];
  for (let i = 0; i < 2; i++) ids.push((await join(event, await account())).json.registration.id);
  const record = (id, reference) => call('POST', `/api/staff/registrations/${id}/confirm-offline`, { how: 'cash', reference }, admin.cookie);
  assert.equal((await record(ids[0], 'desk 118')).status, 204);
  assert.equal((await record(ids[1], 'DESK118')).json.error, 'payment-used');
  assert.equal((await Registration.findById(ids[1])).status, 'pending');
});

test('the portal report finds short, repeated and unknown payments', async () => {
  const event = await makeEvent({ title: 'Mind Heist' });
  const admin = await account({ role: 'admin' });
  const [ok, short, never] = [await account(), await account(), await account()];
  for (const p of [ok, short]) {
    const { id } = (await join(event, p)).json.registration;
    portal.paid.set(p.phone, [event.stages[0].paymentId]);
    await act(p, id, 'check-payment');
  }
  const row = (receiptNo, p, amount) => ({ receiptNo, name: p.name, phone: `+91 ${p.phone}`, email: p.email, entry: 'Non-Technical: Mind-Heist', amount, paidAt: '2027-01-05T10:00:00Z' });
  const send = async (rows) => {
    assert.equal((await call('POST', '/api/staff/admin/receipts', { rows }, admin.cookie)).status, 204);
    return (await call('POST', '/api/staff/admin/receipts/match', {}, admin.cookie)).json;
  };
  const rows = [row('R1', ok, 350), row('R2', ok, 350), row('R3', short, 100), row('R4', never, 350), { ...row('R5', never, 50), entry: 'Something else' }];
  assert.deepEqual(await send(rows), { receipts: 5, matched: 2, problems: 4 });
  const kinds = async () => (await Issue.find({ open: true })).map((i) => i.kind).sort();
  assert.deepEqual(await kinds(), ['duplicate', 'missing', 'receipt', 'short']);
  // Sending the same report again changes nothing, and a corrected row clears its problem.
  await send(rows);
  await send([row('R3', short, 350)]);
  assert.deepEqual(await kinds(), ['duplicate', 'missing', 'receipt']);
});

test('only admins see the dashboard, and its numbers add up', async () => {
  const event = await makeEvent();
  const [a, b] = [await account(), await account()];
  const admin = await account({ role: 'admin' });
  const c = await account({ role: 'coordinator', events: [event.slug] });
  const { id } = (await join(event, a, [details(b)])).json.registration;
  await join(event, await account());
  await call('POST', `/api/staff/registrations/${id}/confirm-offline`, { how: 'upi', reference: 'UPI1' }, admin.cookie);
  const get = (path, who = admin) => call('GET', `/api/staff/admin/${path}`, undefined, who.cookie);
  for (const path of ['overview', 'registrations', 'payments', 'people', 'issues', 'audit', 'hooks', 'payments.csv', 'registrations.csv']) {
    assert.equal((await get(path, c)).status, 403, path);
    assert.equal((await get(path, a)).status, 403, path);
    assert.equal((await get(path)).status, 200, path);
  }
  const { json } = await get('overview');
  assert.deepEqual([json.teams.confirmed, json.teams.pending], [1, 1]);
  assert.deepEqual([json.money.offline, json.money.portal, json.money.expected], [350, 0, 350]);
  assert.deepEqual([json.members.places, json.members.approved], [3, 2]);
  assert.equal((await get('registrations?team=waiting')).json.total, 1);
  assert.equal((await get(`registrations?status=pending&event=${event.slug}`)).json.total, 1);
  assert.equal((await get(`registrations?q=${b.phone}`)).json.rows[0].id, id);
  assert.equal((await get('payments?q=upi1')).json.amount, 350);
  assert.equal((await get('people?q=.*')).json.total, 0);
  assert.equal((await get('registrations?q[$ne]=x')).status, 200);
});

test('staff can take a member out, and removing a paid team asks about a refund', async () => {
  const event = await makeEvent();
  const [a, b] = [await account(), await account()];
  const admin = await account({ role: 'admin' });
  const { id } = (await join(event, a, [details(b)])).json.registration;
  await act(b, id, 'approve');
  const staffDo = (path, body) => call('POST', `/api/staff/registrations/${id}/${path}`, body, admin.cookie);
  assert.equal((await staffDo('members/remove', { email: a.email, reason: 'test reason' })).status, 409);
  assert.equal((await staffDo('members/remove', { email: b.email, reason: 'approved by mistake' })).status, 204);
  assert.equal((await mine(a))[0].emptyPlaces, 1);
  await staffDo('confirm-offline', { how: 'cash', reference: 'desk 9' });
  await staffDo('cancel', { reason: 'asked to withdraw' });
  assert.deepEqual((await Issue.find()).map((i) => i.kind), ['refund']);
});

test('one account cannot hold seats without limit', async () => {
  const a = await account();
  for (let i = 0; i < 10; i++) assert.equal((await join(await makeEvent(), a)).status, 201);
  assert.equal((await join(await makeEvent(), a)).json.error, 'too-many-unpaid');
});

test('coordinators can remove an unpaid team, but only an admin a paid one', async () => {
  const event = await makeEvent();
  const a = await account();
  const c = await account({ role: 'coordinator', events: [event.slug] });
  const admin = await account({ role: 'admin' });
  const { id } = (await join(event, a)).json.registration;
  await Registration.updateOne({ _id: id }, { $set: { status: 'confirmed' } });
  const remove = (who) => call('POST', `/api/staff/registrations/${id}/cancel`, { reason: 'Duplicate entry' }, who.cookie);
  assert.equal((await remove(c)).status, 409);
  assert.equal((await remove(admin)).status, 204);
  assert.equal(await seats(event), 0);
});

test('sign-ups that never confirmed are deleted after a week', async () => {
  const p = person();
  await call('POST', '/api/auth/signup', p);
  const kept = await account();
  await User.updateMany({}, { $set: { updatedAt: new Date(Date.now() - 8 * 24 * 3600_000) } }, { timestamps: false });
  assert.equal(await purgeUnconfirmed(), 1);
  assert.ok(await User.exists({ email: kept.email }));
});

test('a fee per person is owed once, by the leader, for the whole team', async () => {
  const event = await makeEvent({ stages: [{ name: 'Entry', fee: 150, feeUnit: 'person', paymentId: 77 }] });
  const a = await account();
  await join(event, a, [member(), member()]);
  const { registrations } = (await call('GET', '/api/me', undefined, a.cookie)).json;
  assert.equal(registrations[0].amountDue, 450);
  const c = await account({ role: 'coordinator', events: [event.slug] });
  const res = await fetch(`${base}/api/staff/events/${event.slug}/registrations.csv`, { headers: { cookie: c.cookie } });
  const fees = (await res.text()).trim().split('\r\n').slice(1).map((l) => l.split(',')[3].replace(/"/g, ''));
  assert.deepEqual(fees, ['450', '', '']);
});

const asAdmin = async () => {
  const admin = await account({ role: 'admin' });
  return (method, path, data) => call(method, `/api/staff/admin/${path}`, data, admin.cookie);
};
const payId = (event) => event.stages[0].paymentId;

test('paying for another event enters the team there, says so and sends the right email', async () => {
  const [chosen, bought] = [await makeEvent(), await makeEvent()];
  const [a, b] = [await account(), await account()];
  const { id } = (await join(chosen, a, [details(b)])).json.registration;
  portal.paid.set(a.phone, [payId(bought)]);
  const checks = await Promise.all([1, 2].map(() => call('POST', `/api/me/registrations/${id}/check-payment`, {}, a.cookie)));
  assert.ok(checks.every((c) => c.json.paid === false) && checks.some((c) => c.json.placedIn === bought.title));
  await sweepPending();
  const mine = (await call('GET', '/api/me', undefined, a.cookie)).json.registrations;
  const at = (e) => mine.find((r) => r.event.slug === e.slug);
  assert.equal(mine.length, 2);
  assert.deepEqual([at(bought).status, at(bought).paidInsteadOf, at(bought).members.length, at(chosen).status], ['confirmed', chosen.title, 2, 'pending']);
  assert.deepEqual(await mailed('paidInstead', a.email), { name: a.name, event: bought.title, chosen: chosen.title });
  assert.equal(await mailed('confirmed', a.email), undefined);
  assert.equal((await mailed('invite', b.email)).event, bought.title);
  assert.deepEqual([await seats(chosen), await seats(bought)], [2, 2]);
  assert.equal(await Payment.countDocuments(), 1);
  assert.equal(await Issue.countDocuments(), 0);
});

test('a wrong payment that cannot be placed safely goes to an admin', async () => {
  const run = await asAdmin();
  const [chosen, full, odd] = [await makeEvent(), await makeEvent({ capacity: 1, seatsTaken: 1 }), await makeEvent()];
  const [a, b] = [await account(), await account()];
  const { id } = (await join(chosen, a)).json.registration;
  await join(chosen, b);
  portal.paid.set(a.phone, [payId(full)]);
  portal.processing.set(a.phone, [payId(chosen)]);
  portal.paid.set(b.phone, [payId(odd)]);
  portal.who.set(b.phone, { Name: 'Quite Different', Email: 'other@example.com' });
  const check = await call('POST', `/api/me/registrations/${id}/check-payment`, {}, a.cookie);
  assert.deepEqual([check.json.processing, check.json.paidFor, check.json.placedIn], [true, full.title, undefined]);
  await sweepPending();
  assert.equal(await Registration.countDocuments(), 2);
  const issues = (await run('GET', 'issues')).json.rows;
  assert.equal(issues.length, 2);
  const issue = issues.find((i) => i.phone === a.phone);
  assert.deepEqual([issue.kind, issue.person.email, issue.teams[0].id, issue.canRegister], ['wrong-event', a.email, id, true]);
  await Issue.updateOne({ _id: issue._id }, { amount: 100 });
  assert.equal((await run('POST', 'issues/place', { id: issue._id, registration: id })).json.error, 'short');
  await Issue.updateOne({ _id: issue._id }, { amount: 350 });
  assert.equal((await run('POST', 'issues/place', { id: issue._id, registration: id })).json.status, 'confirmed');
  assert.equal((await Issue.findById(issue._id)).open, false);
  assert.equal(await mailed('paidInstead', a.email), undefined);
});

test('an admin can change a paid team to an event with the same price, and only that', async () => {
  const admin = await account({ role: 'admin' });
  const [chosen, bought, third, dear, full] = [await makeEvent(), await makeEvent(), await makeEvent(), await makeEvent({ stages: [{ name: 'Entry', fee: 900, paymentId: 31 }] }), await makeEvent({ capacity: 1 })];
  const [a, b] = [await account(), await account()];
  const { id } = (await join(chosen, a, [details(b)])).json.registration;
  await act(b, id, 'approve');
  portal.paid.set(a.phone, [payId(bought)]);
  await sweepPending();
  const paid = async () => Registration.findOne({ status: 'confirmed' });
  const change = async (event, who = admin) => call('POST', `/api/staff/registrations/${(await paid())._id}/change-event`, { event: event.slug, reason: 'paid for the wrong one' }, who.cookie);
  assert.equal((await change(chosen, a)).status, 403);
  const options = (await call('GET', `/api/staff/registrations/${(await paid())._id}/change-event`, undefined, admin.cookie)).json.events;
  assert.deepEqual(options.map((o) => [o.slug, o.chosen, o.full]).sort(), [[chosen.slug, true, false], [third.slug, false, false], [full.slug, false, true]].sort());
  assert.equal((await change(dear)).json.error, 'different-price');
  assert.equal((await change(full)).json.error, 'full');

  // The team waiting in the event they meant takes over the payment, with its approvals.
  assert.equal((await change(chosen)).status, 200);
  assert.deepEqual([String((await paid())._id), (await paid()).members[1].approvedAt instanceof Date], [id, true]);
  assert.deepEqual([await seats(chosen), await seats(bought)], [2, 0]);
  assert.deepEqual(await mailed('changedEvent', b.email), { name: b.name, from: bought.title, event: chosen.title });
  // With no team waiting, the whole team moves.
  assert.equal((await change(third)).status, 200);
  assert.deepEqual([await seats(chosen), await seats(third)], [0, 2]);
  assert.ok((await Payment.findOne()).event.equals(third._id));
  // Later checks leave it alone.
  await Promise.all([sweepPending(), recheckReleased(), recheckConfirmed()]);
  assert.deepEqual([await Registration.countDocuments({ active: true }), await Issue.countDocuments()], [1, 0]);
});

test('after an event change, every report still agrees with the portal’s ledger', async () => {
  const run = await asAdmin();
  const [from, to] = [await makeEvent({ title: 'Paper Trail' }), await makeEvent({ title: 'Circuit Hunt' })];
  const [a, b, c] = [await account(), await account(), await account()];
  const confirmed = async (who) => (await Registration.findOne({ leader: who.user._id, status: 'confirmed' }))._id;
  const change = async (who, event) => assert.equal((await run('POST', `../registrations/${await confirmed(who)}/change-event`, { event: event.slug, reason: 'wrong one' })).status, 200);
  for (const p of [a, b, c]) {
    await join(from, p);
    portal.paid.set(p.phone, [payId(from)]);
  }
  await sweepPending();
  await join(to, b);
  await change(a, to); // the whole team moves
  await change(b, to); // the payment moves to the team that was waiting
  const at = '2099-01-01T10:00:00Z';
  const receipt = (receiptNo, p, entry = from.title) => ({ receiptNo, name: p.name, phone: p.phone, email: p.email, entry, amount: 350, paidAt: at });
  const send = async (rows) => {
    await run('POST', 'receipts', { rows });
    return (await run('POST', 'receipts/match', {})).json;
  };
  const ledger = [receipt('L1', a), receipt('L2', b), receipt('L3', c)];
  assert.deepEqual(await send(ledger), { receipts: 3, matched: 3, problems: 0 });

  // The money is under the event the portal has it under, and the teams under the event they are in.
  const agrees = async () => {
    const events = (await run('GET', 'overview')).json.events;
    const pick = (e) => events.find((x) => x.slug === e.slug);
    assert.deepEqual([pick(from).collected, pick(from).movedOut, pick(from).confirmed], [1050, 700, 1]);
    assert.deepEqual([pick(to).collected, pick(to).movedIn, pick(to).confirmed], [0, 700, 2]);
    const checks = (await run('GET', 'checks')).json;
    const row = checks.events.find((x) => x.slug === from.slug);
    assert.deepEqual([row.payments, row.receipts, row.amount, row.receiptAmount, row.movedOut], [3, 3, 1050, 1050, 2]);
    assert.deepEqual(checks.checks.filter((x) => !x.ok && ['unpaid', 'orphans', 'misfiled', 'seats'].includes(x.id)), []);
    assert.equal((await run('GET', `payments?event=${from.slug}`)).json.amount, 1050);
    assert.equal((await run('GET', `payments?event=${to.slug}`)).json.amount, 0);
  };
  await agrees();
  const mine = (await run('GET', 'payments?q=L1')).json.rows;
  assert.deepEqual([mine.length, mine[0].event, mine[0].nowIn, mine[0].receipt, mine[0].moves.length], [1, from.title, to.title, 'L1', 1]);
  const lookup = (await run('GET', `people/${a.user.yuktahaId}/portal`)).json.entries[0];
  assert.deepEqual([lookup.here, lookup.usedFor], ['confirmed', to.title]);

  // Neither the timers nor the same report again find anything new, and the portal ID stays locked although its teams left.
  await Promise.all([sweepPending(), recheckReleased(), recheckConfirmed()]);
  assert.deepEqual(await send(ledger), { receipts: 3, matched: 3, problems: 0 });
  await change(c, to);
  assert.equal((await run('POST', 'payment-ids', { set: [{ slug: from.slug, stage: 0, paymentId: 77 }] })).json.error, 'payment-id-used');
  assert.equal(await Issue.countDocuments(), 0);

  // Real mistakes are still found: paying for the new event as well is a second payment.
  assert.deepEqual(await send([...ledger, receipt('L4', a, to.title)]), { receipts: 4, matched: 3, problems: 1 });
  assert.match((await Issue.findOne({ open: true })).message, /paid twice/);

  // A crash halfway leaves the payment behind. It follows its team again, and the ledger's side never changed.
  await Payment.updateOne({ receipt: 'L1' }, { $set: { event: from._id } });
  assert.equal((await run('GET', 'checks')).json.checks.find((x) => x.id === 'misfiled').ok, false);
  assert.equal(await repairPaymentEvents(), 1);
  assert.equal((await run('GET', 'checks')).json.checks.find((x) => x.id === 'misfiled').ok, true);
});

test('a portal payment recorded by hand matches its receipt, before and after an event change', async () => {
  const run = await asAdmin();
  const [from, to] = [await makeEvent({ title: 'Paper Trail' }), await makeEvent({ title: 'Circuit Hunt' })];
  const a = await account();
  const { id } = (await join(from, a)).json.registration;
  await run('POST', `../registrations/${id}/confirm-offline`, { how: 'upi', reference: 'psg 501' });
  await run('POST', `../registrations/${id}/change-event`, { event: to.slug, reason: 'wrong one' });
  await run('POST', 'receipts', { rows: [{ receiptNo: 'PSG501', name: a.name, phone: a.phone, email: a.email, entry: from.title, amount: 350, paidAt: '2099-01-01T10:00:00Z' }] });
  assert.deepEqual((await run('POST', 'receipts/match', {})).json, { receipts: 1, matched: 1, problems: 0 });
  const row = (await run('GET', 'checks')).json.events.find((x) => x.slug === from.slug);
  assert.deepEqual([row.payments, row.receipts, row.byHand], [1, 1, 0]);
});

test('an event can gain rounds, with their own dates, and cannot lose one in use', async () => {
  const admin = await account({ role: 'admin' });
  const event = await makeEvent({ stages: [{ name: 'Prelims', fee: 0 }] });
  const [a, b, c] = [await account(), await account(), await account()];
  const ids = [];
  for (const p of [a, b, c]) ids.push((await join(event, p)).json.registration.id);
  const send = (method, path, data) => call(method, `/api/staff/${path}`, data, admin.cookie);
  const round = (name, more) => ({ name, fee: 0, feeUnit: 'team', paymentId: null, ...more });
  const save = (...stages) => send('PATCH', `events/${event.slug}`, { stages });
  const final = round('Final', { startsAt: '2027-02-20T10:00', endsAt: '2027-02-20T12:00', venue: 'Main hall' });
  assert.equal((await save(round('Prelims'), round('prelims'))).status, 400);
  assert.equal((await save(round('Prelims'), final)).status, 204);
  assert.equal((await call('GET', `/api/events/${event.slug}`)).json.event.stages[1].date, 'Sat 20 Feb 2027');

  const checkin = (p) => send('POST', 'checkin', { event: event.slug, code: p.user.yuktahaId });
  assert.equal((await checkin(a)).json.round, 'Prelims');
  const finish = (preview) => send('POST', `events/${event.slug}/finish-round`, { stage: 0, preview });
  assert.equal((await finish(false)).json.error, 'nobody-qualified');
  for (const id of ids.slice(0, 2)) await send('POST', `registrations/${id}/advance`);
  assert.equal((await mailed('qualified', a.email)).when, 'Sat 20 Feb 2027, 10 am to 12 pm, Main hall');
  assert.equal((await save(round('Prelims'))).json.error, 'round-in-use');

  // A mistaken move is undone, attendance included.
  assert.equal((await send('POST', `registrations/${ids[0]}/back`)).status, 204);
  const reg = await Registration.findById(ids[0]);
  assert.deepEqual([reg.stage, reg.attendance.length, Boolean(reg.members[0].checkedInAt)], [0, 0, true]);
  await send('POST', `registrations/${ids[0]}/advance`);

  assert.equal((await finish(true)).json.teams, 1);
  assert.equal((await finish(false)).json.teams, 1);
  assert.equal((await finish(false)).json.teams, 0);
  assert.ok(await mailed('notSelected', c.email));
  assert.equal((await checkin(c)).json.error, 'out');
  const mine = async (p) => (await call('GET', '/api/me', undefined, p.cookie)).json.registrations[0];
  assert.deepEqual((await mine(a)).rounds.map((r) => r.state), ['done', 'now']);
  assert.deepEqual([(await mine(a)).event.venue, (await mine(c)).rounds[0].state], ['Main hall', 'out']);
  assert.match((await send('GET', `events/${event.slug}/registrations.csv`)).text, /Came to earlier rounds/);
});

test('paying for the wrong round of the same event is noticed', async () => {
  const run = await asAdmin();
  const event = await makeEvent({ stages: [{ name: 'One', fee: 200, paymentId: 51 }, { name: 'Two', fee: 200, paymentId: 52 }] });
  const a = await account();
  const { id } = (await join(event, a)).json.registration;
  portal.paid.set(a.phone, [52]);
  await sweepPending();
  const [issue] = (await run('GET', 'issues')).json.rows;
  assert.deepEqual([issue.canRegister, issue.teams[0].id], [false, id]);
  assert.equal((await run('POST', 'issues/place', { id: issue._id, registration: id })).json.status, 'confirmed');
});

test('someone who paid without registering is given a place, even in a full event', async () => {
  const run = await asAdmin();
  const event = await makeEvent({ capacity: 1, seatsTaken: 0, teamMin: 1, teamMax: 4, stages: [{ name: 'Entry', fee: 100, feeUnit: 'person', paymentId: 777 }] });
  await join(event, await account());
  const [known, stranger] = [await account(), person()];
  portal.paid.set(known.phone, [777]);
  portal.paid.set(stranger.phone, [777]);
  const rows = [known, stranger].map((p, i) => ({ receiptNo: `N${i}`, name: p.name, phone: p.phone, email: p.email, entry: `Workshop on - ${event.title}`, amount: 300 }));
  await run('POST', 'receipts', { rows });
  await run('POST', 'receipts/match', {});
  const issues = (await run('GET', 'issues')).json.rows;
  assert.equal(issues.length, 2);
  const of = (p) => issues.find((i) => i.phone === p.phone)._id;
  assert.equal((await run('POST', 'issues/place', { id: of(stranger) })).json.error, 'no-account');
  assert.equal((await run('POST', 'issues/email', { id: of(stranger) })).json.to, stranger.email);
  assert.equal((await run('POST', 'issues/email', { id: of(stranger) })).status, 429);
  assert.ok(await mailed('unplaced', stranger.email));
  const answers = await Promise.all([1, 2].map(() => run('POST', 'issues/place', { id: of(known) })));
  assert.ok(answers.some((r) => r.json.status === 'confirmed'));
  const regs = await Registration.find({ 'members.email': known.email, active: true });
  assert.deepEqual([regs.length, regs[0].size, regs[0].status], [1, 3, 'confirmed']);
  assert.equal(await seats(event), 4);
  assert.equal((await run('POST', 'receipts/match', {})).json.matched, 1);
});

test('portal IDs are matched by name, and two events can never share one', async () => {
  const run = await asAdmin();
  const a = await makeEvent({ title: 'Silicon Forge', stages: [{ name: 'Entry', fee: 100 }], status: 'announced' });
  const b = await makeEvent({ title: 'Data & Beyond', stages: [{ name: 'Entry', fee: 100, paymentId: 5 }] });
  const entries = [{ id: 5, name: 'Something Different' }, { id: 6, name: 'Workshop on - Data and Beyond' }, { id: 7, name: 'Silicon Forge: The FPGA Bootcamp' }];
  assert.equal((await run('POST', 'portal-entries', { entries })).status, 204);
  const { rows } = (await run('GET', 'payment-ids')).json;
  const row = (e) => rows.find((r) => r.slug === e.slug);
  assert.deepEqual([row(a).suggestion.id, row(a).suggestion.exact], [7, false]);
  assert.deepEqual([row(b).suggestion.id, row(b).suggestion.exact], [6, true]);
  assert.match(row(b).problem, /Something Different/);
  const set = (...list) => run('POST', 'payment-ids', { set: list.map(([e, paymentId]) => ({ slug: e.slug, stage: 0, paymentId })) });
  assert.equal((await set([a, 5])).json.error, 'shared-payment-id');
  assert.equal((await set([a, 7], [b, 6])).status, 204);
  assert.ok((await run('GET', 'payment-ids')).json.rows.every((r) => !r.problem));
  const admin = await account({ role: 'admin' });
  const patch = await call('PATCH', `/api/staff/events/${a.slug}`, { stages: [{ name: 'Entry', fee: 100, feeUnit: 'team', paymentId: 6 }] }, admin.cookie);
  assert.equal(patch.json.error, 'shared-payment-id');
  // Once money has come in under an ID, it stays.
  const payer = await account();
  portal.paid.set(payer.phone, [6]);
  await join(b, payer);
  await sweepPending();
  assert.equal((await set([b, 8])).json.error, 'payment-id-used');
});

test('colleges are counted once however they are spelled, and can be merged', async () => {
  const run = await asAdmin();
  const event = await makeEvent({ kind: 'workshop', stages: [{ name: 'Entry', fee: 0 }] });
  const other = await makeEvent({ stages: [{ name: 'Entry', fee: 0 }] });
  const names = ['Kongu Engg. College', 'KONGU ENGG COLLEGE', 'PSG iTech', 'psg i tech', 'KEC'];
  for (const college of names) await join(event, await account({ college }));
  const both = await account({ college: 'KEC' });
  await join(event, both);
  await join(other, both);
  await join(await makeEvent(), await account({ college: 'Unpaid College' }));
  const get = async () => (await run('GET', 'colleges')).json;
  const people = (r) => Object.fromEntries(r.rows.map((x) => [x.name, x.people]));
  assert.deepEqual(Object.values(people(await get())).sort(), [2, 2, 2]);
  await run('POST', 'colleges/merge', { names: ['KEC', 'KONGU ENGG COLLEGE', 'Kongu Engg. College'], name: 'Kongu Engineering College' });
  const after = await get();
  assert.deepEqual(people(after), { 'Kongu Engineering College': 4, 'PSG Institute of Technology and Applied Research': 2 });
  assert.deepEqual([after.total.people, after.total.entries, after.total.counts.slice(0, 2)], [6, 7, [6, 1]]);
  assert.match((await run('GET', 'colleges.csv')).text, /Kongu Engineering College/);
  // Merging again under another name carries the earlier merges along.
  await run('POST', 'colleges/merge', { names: ['Kongu Engineering College'], name: 'Kongu' });
  assert.equal(people(await get()).Kongu, 4);
});

test('the checks find each kind of mismatch and stay quiet otherwise', async () => {
  const run = await asAdmin();
  const event = await makeEvent();
  await account({ role: 'coordinator', events: [event.slug] });
  const a = await account();
  portal.paid.set(a.phone, [payId(event)]);
  const { id } = (await join(event, a)).json.registration;
  await sweepPending();
  const failing = async () => (await run('GET', 'checks')).json.checks.filter((c) => !c.ok).map((c) => c.id);
  assert.deepEqual(await failing(), []);
  const b = await account();
  const { id: second } = (await join(event, b)).json.registration;
  await Registration.updateOne({ _id: second }, { status: 'confirmed', size: 9, 'members.0.phone': a.phone });
  await Payment.updateOne({ registration: id }, { registration: new mongoose.Types.ObjectId() });
  await Event.updateOne({ _id: event._id }, { seatsChangedAt: new Date(0), 'stages.0.paymentId': null });
  await User.deleteMany({ role: 'coordinator' });
  await redis.del('payments:last-sweep');
  assert.deepEqual(await failing(), ['seats', 'size', 'unpaid', 'orphans', 'twice', 'ids', 'coordinators', 'sweep']);
  assert.equal((await run('POST', 'checks/fix-seats', {})).json.repaired, 1);
  assert.equal((await failing()).includes('seats'), false);
});

test('a results list moves each team on once', async () => {
  const event = await makeEvent({ stages: [{ name: 'Online', fee: 0 }, { name: 'Final', fee: 500, paymentId: 4242 }, { name: 'Last', fee: 0 }] });
  const c = await account({ role: 'coordinator', events: [event.slug] });
  const [a, b, d] = [await account(), await account(), await account()];
  await join(event, a, [details(b)]);
  await join(event, d);
  const rows = [{ who: `+91 ${b.phone}`, note: 'AI/ML: problem 3' }, { who: a.email }, { who: d.user.yuktahaId }, { who: '9999999999' }];
  const send = async (preview, who = c) => call('POST', `/api/staff/events/${event.slug}/qualify`, { stage: 0, preview, rows }, who.cookie);
  assert.equal((await send(true, a)).status, 403);
  assert.deepEqual((await send(true)).json.results.map((r) => r.state), ['ready', 'repeated', 'ready', 'not-found']);
  assert.equal(await Registration.countDocuments({ stage: 1 }), 0);
  assert.deepEqual((await send(false)).json.results.map((r) => r.state), ['moved', 'repeated', 'moved', 'not-found']);
  assert.deepEqual((await send(false)).json.results.map((r) => r.state), ['already', 'repeated', 'already', 'not-found']);
  assert.equal((await Registration.findOne({ 'members.email': a.email })).note, 'AI/ML: problem 3');
  assert.ok(await mailed('qualified', d.email));
});

test('coordinators are suggested from event contacts, and only added when chosen', async () => {
  const run = await asAdmin();
  const helper = await account();
  const event = await makeEvent({ contacts: [{ name: 'Helper', phone: `+91 ${helper.phone}` }] });
  const other = await makeEvent();
  const contact = async () => (await run('GET', 'coordinators')).json.events[0].contacts[0];
  assert.deepEqual([(await contact()).account.email, (await contact()).has], [helper.email, false]);
  assert.equal((await User.findById(helper.user._id)).role, 'user');
  assert.equal((await run('POST', 'coordinators', { set: [{ slug: event.slug, email: helper.email }] })).status, 204);
  assert.equal((await contact()).has, true);
  await run('POST', 'coordinators', { set: [{ slug: other.slug, email: helper.email }] });
  const user = await User.findById(helper.user._id);
  assert.deepEqual([user.role, user.events.toSorted(), user.tokenVersion], ['coordinator', [event.slug, other.slug].toSorted(), 1]);
});

test('event times are written the same way and cannot run backwards', async () => {
  const admin = await account({ role: 'admin' });
  const event = await makeEvent();
  const patch = (data) => call('PATCH', `/api/staff/events/${event.slug}`, data, admin.cookie);
  const read = async () => (await call('GET', `/api/events/${event.slug}`)).json.event;
  assert.equal((await patch({ startsAt: '2027-02-19T09:00', endsAt: '2027-02-19T16:30' })).status, 204);
  assert.deepEqual([(await read()).startsAt, (await read()).time], ['2027-02-19T03:30:00.000Z', '9 am to 4:30 pm']);
  assert.equal((await read()).date, 'Fri 19 Feb 2027');
  assert.equal((await patch({ endsAt: '2027-02-19T08:00' })).json.field, 'endsAt');
  assert.equal((await patch({ startsAt: null, endsAt: null })).status, 204);
  assert.equal((await read()).date, '');
});

test('test emails go to the admin who asked, and the portal lookup explains each payment', async () => {
  const run = await asAdmin();
  const { json } = await run('POST', 'test-emails', {});
  assert.ok(json.count > 8);
  assert.deepEqual(await mailed('unplaced', json.to), { test: true });
  const event = await makeEvent();
  const a = await account();
  portal.paid.set(a.phone, [payId(event), 31337]);
  const { entries } = (await run('GET', `people/${a.user.yuktahaId}/portal`)).json;
  assert.deepEqual(entries.map((e) => [e.name, e.here]), [[event.title, 'not registered'], ['Entry 31337', 'no event uses this ID']]);
});

test('errors are written down once each, without personal details, and closed with a cause and a fix', async () => {
  const run = await asAdmin();
  const send = (message, page = '/me') => call('POST', '/api/errors', { message, page });
  assert.equal((await send('Failed for asha@example.com, 9876543210, row 12')).status, 204);
  await send('Failed for asha@example.com, 9876543210, row 13');
  assert.equal((await send('x', 'https://elsewhere.test')).status, 400);
  const list = async () => (await run('GET', 'faults')).json;
  const [fault, ...rest] = (await list()).open;
  assert.deepEqual([rest.length, fault.count, fault.message], [0, 2, 'Failed for <email>, <phone>, row 13']);
  assert.equal((await run('POST', 'faults/close', { id: fault._id, cause: '', fix: 'x' })).status, 400);
  assert.equal((await run('POST', 'faults/close', { id: fault._id, cause: 'A typing mistake', fix: 'Corrected it' })).status, 204);
  assert.equal((await list()).closed[0].cause, 'A typing mistake');
  // If it comes back, it opens again and keeps its history.
  await send('Failed for asha@example.com, 9876543210, row 14');
  const [again] = (await list()).open;
  assert.deepEqual([again.count, again.history[0].fix, again.cause], [3, 'Corrected it', undefined]);
  assert.match((await run('GET', 'problem-log.csv')).text, /Closed, came back.*A typing mistake/);
  for (let i = 0; i < 5; i++) await send(`other ${i}`);
  assert.equal((await send('one more')).status, 204);
  assert.equal((await send('too many')).status, 429);
});
