import { Router } from 'express';
import { canManage, publicUser, readPass, requireRole, requireUser, requireVerified } from '../auth.js';
import { Event, Registration, User } from '../db.js';
import { body, HttpError } from '../http.js';
import { notify } from '../queue.js';
import { confirmPayment } from '../registrations.js';
import * as schema from '../schemas.js';

export const staff = Router();
staff.use(requireUser, requireVerified, requireRole('coordinator', 'admin'));
const admin = requireRole('admin');

async function managedEvent(req, slug) {
  if (!canManage(req.user, slug)) throw new HttpError(403, 'forbidden', 'You are not a coordinator for this event.');
  const event = await Event.findOne({ slug });
  if (!event) throw new HttpError(404, 'not-found', 'There is no such event.');
  return event;
}

async function managedRegistration(req) {
  const reg = /^[a-f\d]{24}$/.test(req.params.id) && (await Registration.findById(req.params.id).populate('event'));
  if (!reg || !canManage(req.user, reg.event.slug)) throw new HttpError(404, 'not-found', 'There is no such registration.');
  return reg;
}

staff.get('/events', async (req, res) => {
  const filter = req.user.role === 'admin' ? {} : { slug: { $in: req.user.events } };
  const [list, counts] = await Promise.all([
    Event.find(filter).sort({ order: 1 }).lean(),
    Registration.aggregate([
      { $match: { status: { $in: ['pending', 'confirmed'] } } },
      { $group: { _id: { event: '$event', status: '$status' }, teams: { $sum: 1 } } },
    ]),
  ]);
  const teams = (id, status) => counts.find((c) => String(c._id.event) === String(id) && c._id.status === status)?.teams ?? 0;
  res.json({
    events: list.map((e) => ({
      slug: e.slug, title: e.title, kind: e.kind, status: e.status, capacity: e.capacity, seatsTaken: e.seatsTaken,
      date: e.date ?? '', time: e.time ?? '', venue: e.venue ?? '', stages: e.stages,
      confirmed: teams(e._id, 'confirmed'), pending: teams(e._id, 'pending'),
    })),
  });
});

const rows = (event) => Registration.find({ event: event._id, status: { $in: ['pending', 'confirmed'] } }).sort({ createdAt: 1 }).lean();

staff.get('/events/:slug/registrations', async (req, res) => {
  const event = await managedEvent(req, req.params.slug);
  res.json({
    registrations: (await rows(event)).map((r) => ({
      id: String(r._id), teamName: r.teamName, status: r.status, stage: r.stage, stageName: event.stages[r.stage]?.name,
      canAdvance: r.status === 'confirmed' && r.stage < event.stages.length - 1, members: r.members, createdAt: r.createdAt,
    })),
  });
});

// Spreadsheets run cells that start with these characters as formulas.
const cell = (v) => {
  const s = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`;
};

staff.get('/events/:slug/registrations.csv', async (req, res) => {
  const event = await managedEvent(req, req.params.slug);
  const lines = [['Team', 'Status', 'Round', 'Name', 'Email', 'Phone', 'College', 'Checked in']];
  for (const r of await rows(event)) {
    for (const m of r.members) lines.push([r.teamName, r.status, event.stages[r.stage]?.name, m.name, m.email, m.phone, m.college, m.checkedInAt?.toISOString()]);
  }
  res.attachment(`${event.slug}.csv`).type('text/csv').send('\ufeff' + lines.map((l) => l.map(cell).join(',')).join('\r\n'));
});

staff.post('/checkin', async (req, res) => {
  const data = body(schema.checkin, req);
  const event = await managedEvent(req, data.event);
  let { email } = data;
  if (data.code) {
    const id = readPass(data.code);
    const person = id && (await User.findOne({ yuktahaId: id, emailVerified: true }));
    if (!person) throw new HttpError(404, 'unknown-pass', 'This pass is not valid.');
    email = person.email;
  }
  const match = { event: event._id, active: true, 'members.email': email, ...(data.registration && { _id: data.registration }) };
  const reg = await Registration.findOne(match);
  if (!reg) throw new HttpError(404, 'not-registered', `Not registered for ${event.title}.`);
  const member = reg.members.find((m) => m.email === email);
  if (reg.status !== 'confirmed') throw new HttpError(409, 'unpaid', `${member.name} has not paid yet.`);
  const done = await Registration.updateOne(
    { _id: reg._id, status: 'confirmed', members: { $elemMatch: { email, checkedInAt: { $exists: false } } } },
    { $set: { 'members.$.checkedInAt': new Date(), 'members.$.checkedInBy': req.user.email } },
  );
  res.json({ name: member.name, college: member.college, teamName: reg.teamName, already: done.modifiedCount === 0 });
});

staff.post('/registrations/:id/advance', async (req, res) => {
  const reg = await managedRegistration(req);
  const next = reg.event.stages[reg.stage + 1];
  if (!next) throw new HttpError(409, 'last-round', 'This team is already in the last round.');
  // Attendance starts afresh each round. There is no holdUntil: a qualified team keeps its place until staff decide otherwise.
  const r = await Registration.updateOne(
    { _id: reg._id, stage: reg.stage, status: 'confirmed' },
    { $set: { stage: reg.stage + 1, status: next.fee ? 'pending' : 'confirmed' }, $unset: { 'members.$[].checkedInAt': 1, 'members.$[].checkedInBy': 1 } },
  );
  if (!r.modifiedCount) throw new HttpError(409, 'not-confirmed', 'Only a confirmed team can move to the next round.');
  await notify('qualified', reg.members[0].email, { name: reg.members[0].name, event: reg.event.title, stage: next.name });
  res.status(204).end();
});

staff.post('/registrations/:id/confirm-offline', admin, async (req, res) => {
  const { note } = body(schema.offline, req);
  const reg = await managedRegistration(req);
  if (reg.status !== 'pending') throw new HttpError(409, 'not-pending', 'This team is not waiting for a payment.');
  await confirmPayment(reg, reg.event, { method: 'offline', note, recordedBy: req.user.email });
  res.status(204).end();
});

staff.patch('/events/:slug', admin, async (req, res) => {
  const data = body(schema.eventPatch, req);
  const event = await managedEvent(req, req.params.slug);
  if (data.status === 'open') {
    const unpayable = (data.stages ?? event.stages).find((s) => s.fee > 0 && !s.paymentId);
    if (unpayable) throw new HttpError(409, 'no-payment-id', `Add the payment portal ID for “${unpayable.name}” before opening registration.`);
  }
  await Event.updateOne({ _id: event._id }, { $set: data });
  res.status(204).end();
});

staff.put('/roles', admin, async (req, res) => {
  const { email, role, events } = body(schema.role, req);
  if (email === req.user.email) throw new HttpError(400, 'own-role', 'You cannot change your own role.');
  if (role === 'coordinator' && (await Event.countDocuments({ slug: { $in: events } })) !== new Set(events).size) {
    throw new HttpError(400, 'invalid', 'One of those events does not exist.');
  }
  const user = await User.findOneAndUpdate(
    { email, emailVerified: true },
    { $set: { role, events: role === 'coordinator' ? events : [] } },
    { returnDocument: 'after' },
  );
  if (!user) throw new HttpError(404, 'not-found', 'No confirmed account uses that email.');
  res.json({ user: publicUser(user) });
});

staff.get('/team', admin, async (_req, res) => {
  const users = await User.find({ role: { $ne: 'user' } }).sort({ role: 1, name: 1 });
  res.json({ users: users.map(publicUser) });
});
