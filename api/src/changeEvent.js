import { Event, Payment, Registration } from './db.js';
import { HttpError } from './http.js';
import { notify } from './queue.js';
import { alreadyRegistered, amountDue, changeSeats, DUPLICATE, invite, release } from './registrations.js';

const roomFor = (n) => ({ $expr: { $lte: [{ $add: ['$seatsTaken', n] }, '$capacity'] } });
const waitingIn = (reg, events) => Registration.find({ event: { $in: events }, leader: reg.leader, status: { $in: ['pending', 'expired'] }, stage: 0 }).sort({ createdAt: -1 });

async function paidAmount(reg) {
  if (!reg.active || reg.status !== 'confirmed') throw new HttpError(409, 'not-confirmed', 'Only a team that has paid can change its event. An unpaid team can cancel and register again.');
  if (reg.stage > 0) throw new HttpError(409, 'qualified', 'This team has already gone on to a later round, so it cannot change its event.');
  if (reg.members.some((m) => m.checkedInAt)) throw new HttpError(409, 'checked-in', 'Someone on this team has already checked in, so it cannot change its event.');
  return (await Payment.findOne({ registration: reg._id, stage: 0 }))?.amount ?? 0;
}

// The team they already have waiting in that event, if its price is right. Otherwise the team they are in now, if it fits there.
function teamFor(event, reg, waiting, amount) {
  const same = (team) => team.size >= event.teamMin && team.size <= event.teamMax && amountDue(event, { stage: 0, size: team.size }) === amount;
  if (waiting && same(waiting)) return waiting;
  return !waiting?.active && same(reg) ? reg : null;
}

// Every event this team could move to: the same price for the same people.
export async function changeOptions(reg) {
  const amount = await paidAmount(reg);
  const events = await Event.find({ _id: { $ne: reg.event._id } }).sort({ title: 1 });
  const waiting = await waitingIn(reg, events.map((e) => e._id));
  return events.flatMap((e) => {
    const theirs = waiting.find((w) => w.event.equals(e._id));
    const team = teamFor(e, reg, theirs, amount);
    if (!team) return [];
    const needs = team.active && team !== reg ? 0 : team.size;
    return [{ slug: e.slug, title: e.title, chosen: Boolean(theirs), full: e.capacity - e.seatsTaken < needs }];
  });
}

export async function changeEvent(reg, slug, { reason, by } = {}) {
  const from = reg.event;
  const target = await Event.findOne({ slug });
  if (!target || target._id.equals(from._id)) throw new HttpError(400, 'invalid', 'Choose another event.', { field: 'event' });
  const amount = await paidAmount(reg);
  const [waiting] = await waitingIn(reg, [target._id]);
  const team = teamFor(target, reg, waiting, amount);
  if (!team) throw new HttpError(409, 'different-price', `This team cannot move to ${target.title}. The team size and the price, ₹${amount}, must be the same.`);
  const move = { from: from.title, to: target.title, reason, by, at: new Date() };
  const moved = team === reg ? await moveTeam(reg, from, target, move) : await movePayment(reg, from, target, team, move);
  // Anyone who has not approved yet gets an invitation to the new event instead.
  await Promise.all(moved.members.map((m) => (m.approvedAt ? notify('changedEvent', m.email, { name: m.name, from: from.title, event: target.title }) : invite(target, moved, m))));
  return { target, team: moved };
}

const full = (event) => new HttpError(409, 'full', `${event.title} does not have enough seats left. Raise its number of seats first if you want to let them in.`);

async function moveTeam(reg, from, target, move) {
  if (!(await changeSeats(target._id, reg.size, roomFor(reg.size))).modifiedCount) throw full(target);
  let moved;
  try {
    moved = await Registration.findOneAndUpdate(
      { _id: reg._id, event: from._id, status: 'confirmed', stage: 0, size: reg.size },
      { $set: { event: target._id, teamName: target.teamMax > 1 ? reg.teamName || `${reg.members[0].name}’s team` : undefined }, $unset: { paidInsteadOf: 1, outAt: 1 } },
      { returnDocument: 'after' },
    );
  } catch (err) {
    await changeSeats(target._id, -reg.size);
    if (err.code === DUPLICATE) throw await alreadyRegistered(target, reg.members);
    throw err;
  }
  if (!moved) {
    await changeSeats(target._id, -reg.size);
    throw new HttpError(409, 'changed', 'This team has just changed. Reload the page and try again.');
  }
  await Payment.updateOne({ registration: reg._id, stage: 0 }, { $set: { event: target._id }, $push: { moves: move } });
  await changeSeats(from._id, -reg.size);
  return moved;
}

// They already have an unpaid team in the event they meant, so that team gets the payment and this one is closed.
async function movePayment(reg, from, target, team, move) {
  const back = !team.active;
  if (back && !(await changeSeats(target._id, team.size, roomFor(team.size))).modifiedCount) throw full(target);
  const payment = await Payment.findOneAndUpdate({ registration: reg._id, stage: 0 }, { $set: { registration: team._id, event: target._id }, $push: { moves: move } });
  let moved;
  try {
    moved = await Registration.findOneAndUpdate(
      { _id: team._id, status: team.status, stage: 0, size: team.size },
      { $set: { status: 'confirmed', active: true, confirmedAt: new Date() }, $unset: { holdUntil: 1 } },
      { returnDocument: 'after' },
    );
  } catch (err) {
    if (err.code !== DUPLICATE) throw err;
  }
  if (!moved) {
    if (payment) await Payment.updateOne({ _id: payment._id }, { $set: { registration: reg._id, event: from._id }, $pop: { moves: 1 } });
    if (back) await changeSeats(target._id, -team.size);
    throw new HttpError(409, 'changed', 'Their team in the other event has just changed. Reload the page and try again.');
  }
  await release(reg._id, 'cancelled', { status: 'confirmed' });
  return moved;
}
