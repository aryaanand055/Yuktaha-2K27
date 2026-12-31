import { Router } from 'express';
import { audit } from '../audit.js';
import { runChecks } from '../checks.js';
import { collegeReport, mergeColleges } from '../colleges.js';
import { csv } from '../csv.js';
import { Event, Fault, Issue, Payment, PortalEntry, Registration, User } from '../db.js';
import { askPortal, emsReady } from '../ems.js';
import { body, HttpError, limit } from '../http.js';
import { templateNames } from '../mail.js';
import { placePayment } from '../payments.js';
import { paymentIdReport, setPaymentIds } from '../portalEntries.js';
import { queueMail } from '../queue.js';
import { repairSeats } from '../registrations.js';
import * as schema from '../schemas.js';

// What last season needed one-off scripts for. Mounted by staff.js behind the admin check.
export const tools = Router();

tools.get('/checks', async (_req, res) => res.json(await runChecks()));
tools.post('/checks/fix-seats', async (req, res) => {
  const repaired = await repairSeats();
  await audit(req, 'fix seat counts', undefined, { events: repaired });
  res.json({ repaired });
});

// The site's own errors, each closed with its cause and its fix.
tools.get('/faults', async (_req, res) => {
  const [open, closed] = await Promise.all([Fault.find({ open: true }).sort({ lastAt: -1 }).limit(100).lean(), Fault.find({ open: false }).sort({ closedAt: -1 }).limit(100).lean()]);
  res.json({ open, closed });
});
tools.post('/faults/close', async (req, res) => {
  const { id, cause, fix } = body(schema.closeFault, req);
  const fault = await Fault.findOneAndUpdate({ _id: id, open: true }, { $set: { open: false, cause, fix, closedBy: req.user.email, closedAt: new Date() } });
  if (!fault) throw new HttpError(404, 'not-found', 'This error has already been closed.');
  await audit(req, 'close error', fault.message, { cause, fix });
  res.status(204).end();
});

// Everything that went wrong this season, in one file: errors, payment problems, what caused them and what was done.
tools.get('/problem-log.csv', async (req, res) => {
  const [faults, issues] = await Promise.all([Fault.find().lean(), Issue.find().lean()]);
  const lines = [
    ...faults.flatMap((f) => [
      ...f.history.map((h) => [f.firstAt, 'Site error', f.where, f.message, '', 'Closed, came back', h.cause, h.fix, h.closedBy, h.closedAt]),
      [f.firstAt, 'Site error', f.where, f.message, f.count, f.open ? 'Open' : 'Closed', f.cause, f.fix, f.closedBy, f.closedAt],
    ]),
    ...issues.map((i) => [i.at, 'Payment problem', i.event, i.message, 1, i.open ? 'Open' : 'Closed', i.kind, i.note, i.resolvedBy, i.resolvedAt]),
  ].sort((a, b) => a[0] - b[0]).map((l) => l.map((v) => (v instanceof Date ? v.toISOString() : v)));
  await audit(req, 'export', 'problem log');
  csv(res, 'yuktaha-problem-log', [['First seen', 'Type', 'Where', 'What happened', 'Times', 'State', 'Cause', 'What was done', 'Closed by', 'Closed at'], ...lines]);
});

tools.get('/payment-ids', async (_req, res) => res.json(await paymentIdReport()));
tools.post('/payment-ids', async (req, res) => {
  const { set } = body(schema.paymentIds, req);
  await setPaymentIds(set);
  await audit(req, 'set portal IDs', undefined, Object.fromEntries(set.map((s) => [`${s.slug} ${s.stage + 1}`, s.paymentId])));
  res.status(204).end();
});
tools.post('/portal-entries', async (req, res) => {
  const { entries } = body(schema.portalEntries, req);
  // Add the new list before dropping what is no longer on it, so that the list is never empty.
  await PortalEntry.bulkWrite(entries.map(({ id, name }) => ({ updateOne: { filter: { _id: id }, update: { $set: { name } }, upsert: true } })));
  await PortalEntry.deleteMany({ _id: { $nin: entries.map((e) => e.id) } });
  await audit(req, 'import portal event list', undefined, { entries: entries.length });
  res.status(204).end();
});

const openIssue = async (id) => {
  const issue = await Issue.findOne({ _id: id, open: true, paymentId: { $exists: true } });
  if (!issue) throw new HttpError(404, 'not-found', 'This problem has already been closed.');
  return issue;
};
tools.post('/issues/place', async (req, res) => {
  const { id, registration } = body(schema.place, req);
  const issue = await openIssue(id);
  const reg = await placePayment(issue, registration);
  await Issue.updateOne({ _id: id, open: true }, { $set: { open: false, resolvedAt: new Date(), resolvedBy: req.user.email, note: 'Gave the payment a team' } });
  const event = await Event.findById(reg.event._id ?? reg.event);
  await audit(req, 'place payment', `${event.slug}: ${reg.teamName || reg.members[0].name} (${reg._id})`, { phone: issue.phone, portalId: issue.paymentId });
  res.json({ event: event.title, team: reg.teamName || reg.members[0].name, status: reg.status });
});
tools.post('/issues/email', async (req, res) => {
  const { id } = body(schema.issueId, req);
  const issue = await openIssue(id);
  const event = await Event.findOne({ 'stages.paymentId': issue.paymentId });
  const to = schema.email.safeParse(issue.email).data;
  if (!event || !to) throw new HttpError(409, 'no-email', 'The portal gave no email address for this payment. Call them instead.');
  await limit(`unplaced:${id}`, 1, 24 * 3600);
  await queueMail('unplaced', to, { event: event.title, slug: event.slug, phone: issue.phone });
  await audit(req, 'email payer', to, { event: event.slug, phone: issue.phone });
  res.json({ to });
});

const events = () => Event.find({}, { slug: 1, title: 1, kind: 1, stages: 1 }).sort({ order: 1 }).lean();
tools.get('/colleges', async (_req, res) => {
  const { columns, rows, total } = await collegeReport(await events());
  res.json({ columns, rows, total });
});
tools.get('/colleges.csv', async (req, res) => {
  const { columns, rows, total } = await collegeReport(await events());
  await audit(req, 'export', 'college counts');
  csv(res, 'yuktaha-colleges', [
    ['College', ...columns, 'All entries', 'People'],
    ...rows.map((r) => [r.name, ...r.counts, r.entries, r.people]),
    ['Total', ...total.counts, total.entries, total.people],
  ]);
});
tools.get('/colleges-by-event.csv', async (req, res) => {
  const { perEvent } = await collegeReport(await events());
  await audit(req, 'export', 'college counts by event');
  csv(res, 'yuktaha-colleges-by-event', [['College', 'Event', 'People'], ...perEvent]);
});
tools.post('/colleges/merge', async (req, res) => {
  const { names, name } = body(schema.mergeColleges, req);
  await mergeColleges(names, name);
  await audit(req, 'merge colleges', name, { names });
  res.status(204).end();
});

// Matches each event's contacts to accounts by phone. Phone numbers are not proof of who someone is,
// so this only suggests: an admin has to look at the name and email and choose.
tools.get('/coordinators', async (_req, res) => {
  const list = await Event.find({}, { slug: 1, title: 1, contacts: 1 }).sort({ order: 1 }).lean();
  const phones = list.flatMap((e) => (e.contacts ?? []).map((c) => c.phone?.replace(/\D/g, '').slice(-10)));
  const [accounts, staff] = await Promise.all([
    User.find({ phone: { $in: phones }, emailVerified: true }, { name: 1, email: 1, phone: 1, role: 1, events: 1 }).lean(),
    User.find({ role: 'coordinator' }, { name: 1, events: 1 }).lean(),
  ]);
  res.json({
    events: list.map((e) => ({
      slug: e.slug, title: e.title, coordinators: staff.filter((s) => s.events.includes(e.slug)).map((s) => s.name),
      contacts: (e.contacts ?? []).map((c) => {
        const u = accounts.find((a) => a.phone === c.phone?.replace(/\D/g, '').slice(-10));
        return { name: c.name, phone: c.phone, account: u && { name: u.name, email: u.email }, has: Boolean(u && (u.role === 'admin' || u.events.includes(e.slug))) };
      }),
    })),
  });
});
tools.post('/coordinators', async (req, res) => {
  const { set } = body(schema.assign, req);
  const slugs = [...new Set(set.map((s) => s.slug))];
  if ((await Event.countDocuments({ slug: { $in: slugs } })) !== slugs.length) throw new HttpError(400, 'invalid', 'One of those events does not exist.');
  for (const email of new Set(set.map((s) => s.email))) {
    const mine = set.filter((s) => s.email === email).map((s) => s.slug);
    // An admin already has every event. Anyone new to staff is signed out, so they log in again under the staff rules.
    const user = await User.findOneAndUpdate({ email, emailVerified: true, role: { $ne: 'admin' } }, [
      { $set: { tokenVersion: { $cond: [{ $eq: ['$role', 'user'] }, { $add: ['$tokenVersion', 1] }, '$tokenVersion'] }, role: 'coordinator', events: { $setUnion: [{ $ifNull: ['$events', []] }, mine] } } },
    ], { returnDocument: 'after', updatePipeline: true });
    if (user) await audit(req, 'set role', email, { role: 'coordinator', events: user.events });
  }
  res.status(204).end();
});

tools.post('/test-emails', async (req, res) => {
  await limit(`test-mail:${req.user._id}`, 3, 3600);
  for (const template of templateNames) await queueMail(template, req.user.email, { test: true });
  await audit(req, 'send test emails', req.user.email);
  res.json({ to: req.user.email, count: templateNames.length });
});

// Everything one person has paid for, straight from the portal, next to what this site has.
tools.get('/people/:id/portal', async (req, res) => {
  const user = await User.findOne({ yuktahaId: req.params.id });
  if (!user) throw new HttpError(404, 'not-found', 'There is no such account.');
  if (!emsReady()) throw new HttpError(409, 'payment-not-set-up', 'The payment portal is not set up yet.');
  let portal;
  try {
    portal = await askPortal(user.phone);
  } catch {
    throw new HttpError(503, 'portal-down', 'The payment portal is not answering. Try again later.');
  }
  const [all, names, payments, regs] = await Promise.all([Event.find().lean(), PortalEntry.find().lean(), Payment.find({ emsKey: { $in: [...portal.paid].map((id) => `${user.phone}:${id}`) } }).lean(), Registration.find({ 'members.0.phone': user.phone, status: { $ne: 'cancelled' } }).lean()]);
  const describe = (id, state) => {
    const event = all.find((e) => e.stages.some((s) => s.paymentId === id));
    const stage = event?.stages.findIndex((s) => s.paymentId === id);
    const reg = event && regs.find((r) => String(r.event) === String(event._id));
    // The team may have moved to another event since, and taken this payment along.
    const used = payments.find((p) => p.emsKey === `${user.phone}:${id}`);
    const usedFor = used && !(event && used.event.equals(event._id)) ? all.find((e) => e._id.equals(used.event))?.title : undefined;
    const here = usedFor ? 'confirmed' : !event ? 'no event uses this ID' : !reg ? 'not registered' : reg.stage > stage || reg.status === 'confirmed' ? 'confirmed' : 'not confirmed yet';
    return { id, name: event?.title ?? names.find((n) => n._id === id)?.name ?? `Entry ${id}`, state, here, usedFor };
  };
  res.json({ known: portal.known, name: portal.name, email: portal.email, entries: [...[...portal.paid].map((id) => describe(id, 'paid')), ...[...portal.processing].map((id) => describe(id, 'processing'))] });
});
