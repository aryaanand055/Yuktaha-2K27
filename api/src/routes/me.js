import { Router } from 'express';
import { passCode, requireUser, requireVerified } from '../auth.js';
import { Event, Registration } from '../db.js';
import { payUrl } from '../ems.js';
import { HttpError, limit } from '../http.js';
import { amountDue, checkPayment, leaveTeam, release } from '../registrations.js';

export const me = Router();
me.use(requireUser, requireVerified);

const view = (reg, event, user) => ({
  id: String(reg._id),
  event: { slug: event.slug, title: event.title, kind: event.kind, date: event.date, time: event.time, venue: event.venue },
  teamName: reg.teamName,
  members: reg.members.map((m) => ({ name: m.name, checkedIn: Boolean(m.checkedInAt) })),
  isLeader: reg.leader.equals(user._id),
  status: reg.status,
  stage: event.stages.length > 1 ? event.stages[reg.stage]?.name : undefined,
  amountDue: reg.status === 'pending' || reg.status === 'expired' ? amountDue(event, reg) : 0,
  payReady: Boolean(payUrl() && event.stages[reg.stage]?.paymentId),
  holdUntil: reg.holdUntil,
});

me.get('/', async (req, res) => {
  // Matching on email is safe because this router only admits confirmed addresses.
  const regs = await Registration.find({ 'members.email': req.user.email, status: { $ne: 'cancelled' } }).sort({ createdAt: -1 }).populate('event');
  res.json({
    pass: passCode(req.user.yuktahaId),
    payUrl: payUrl(),
    registrations: regs.filter((r) => r.event).map((r) => view(r, r.event, req.user)),
  });
});

async function ownRegistration(req) {
  const reg = /^[a-f\d]{24}$/.test(req.params.id) && (await Registration.findOne({ _id: req.params.id, leader: req.user._id }));
  if (!reg) throw new HttpError(404, 'not-found', 'Only the team leader can do this.');
  return reg;
}

me.post('/registrations/:id/check-payment', async (req, res) => {
  await limit(`check:${req.user._id}`, 20, 600);
  const reg = await ownRegistration(req);
  if (reg.status === 'cancelled') throw new HttpError(409, 'cancelled', 'This registration was cancelled.');
  const event = await Event.findById(reg.event);
  const result = await checkPayment(reg, event);
  res.json({ paid: result.paid, registration: view(result.reg, event, req.user) });
});

me.post('/registrations/:id/leave', async (req, res) => {
  if (!/^[a-f\d]{24}$/.test(req.params.id) || !(await leaveTeam(req.params.id, req.user.email))) {
    throw new HttpError(409, 'cannot-leave', 'You can only leave a team that has not paid yet. Contact the event coordinators.');
  }
  res.status(204).end();
});

me.delete('/registrations/:id', async (req, res) => {
  const reg = await ownRegistration(req);
  if (reg.stage > 0) throw new HttpError(409, 'qualified', 'Your team has qualified for the next round. Contact the event coordinators to withdraw.');
  if (!(await release(reg._id, 'cancelled', { stage: 0 }))) throw new HttpError(409, 'not-pending', 'Only an unpaid registration can be cancelled here.');
  res.status(204).end();
});
