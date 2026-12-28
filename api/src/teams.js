import { Registration } from './db.js';
import { HttpError } from './http.js';
import { checkPayment } from './payments.js';
import { notify } from './queue.js';
import { alreadyRegistered, changeSeats, DUPLICATE, invite, release } from './registrations.js';

const details = ({ name, email, phone, college }) => ({ name, email, phone, college });
const waiting = (email) => ({ members: { $elemMatch: { email, approvedAt: { $exists: false } } } });
const LOCKED = 'They have already approved, so you can no longer change them. Contact the event coordinators.';

export const isComplete = (reg) => reg.members.length === reg.size && reg.members.every((m) => m.approvedAt);

// The number of places sets the fee, so it is fixed once a per-person fee is paid.
export const canResize = (event, reg) => {
  const stage = event.stages[reg.stage];
  return reg.active && reg.stage === 0 && (reg.status === 'pending' || !stage?.fee || stage.feeUnit === 'team');
};

export async function approve(id, user) {
  const reg = await Registration.findOneAndUpdate(
    { _id: id, active: true, ...waiting(user.email) },
    // The person's own account is more reliable than what the leader typed.
    { $set: { 'members.$.approvedAt': new Date(), 'members.$.name': user.name, 'members.$.phone': user.phone, 'members.$.college': user.college } },
    { returnDocument: 'after' },
  ).populate('event');
  if (!reg) throw new HttpError(409, 'no-invitation', 'This invitation is no longer open. Ask the team leader to add you again.');
  if (isComplete(reg)) await notify('teamReady', reg.members[0].email, { name: reg.members[0].name, event: reg.event.title });
}

export async function decline(id, user) {
  const reg = await Registration.findOneAndUpdate(
    { _id: id, active: true, ...waiting(user.email) },
    { $pull: { members: { email: user.email } }, $push: { declined: { name: user.name, at: new Date() } } },
    { returnDocument: 'after' },
  ).populate('event');
  if (!reg) throw new HttpError(409, 'no-invitation', 'This invitation is no longer open.');
  await notify('declined', reg.members[0].email, { name: reg.members[0].name, member: user.name, event: reg.event.title });
}

// Swaps someone who has not approved yet for someone else. Allowed even after paying, because the number of places stays the same.
export async function replaceMember(event, reg, email, member) {
  await save(event, member, { _id: reg._id, active: true, 'members.email': { $ne: member.email }, ...waiting(email) }, { $set: { 'members.$[m]': details(member) } }, [
    { 'm.email': email },
  ], LOCKED);
}

export async function addMember(event, reg, member) {
  const guard = { _id: reg._id, active: true, size: reg.size, 'members.email': { $ne: member.email } };
  if (reg.members.length < reg.size) {
    return save(event, member, { ...guard, $expr: { $lt: [{ $size: '$members' }, '$size'] } }, { $push: { members: details(member) } });
  }
  if (reg.size >= event.teamMax) throw new HttpError(409, 'team-size', `A team for ${event.title} has at most ${event.teamMax} people.`);
  await mayResize(event, reg);
  const seated = await changeSeats(event._id, 1, { status: 'open', $expr: { $lt: ['$seatsTaken', '$capacity'] } });
  if (!seated.modifiedCount) throw new HttpError(409, 'full', 'There are no seats left to add another person.');
  try {
    await save(event, member, { ...guard, status: reg.status, stage: 0 }, { $push: { members: details(member) }, $inc: { size: 1 } });
  } catch (err) {
    await changeSeats(event._id, -1);
    throw err;
  }
}

// Gives up one place: an empty one, or that of someone who has not approved yet.
export async function removePlace(event, reg, email) {
  if (reg.size <= event.teamMin) throw new HttpError(409, 'team-size', `A team for ${event.title} needs at least ${event.teamMin} people. Change the member instead.`);
  await mayResize(event, reg);
  const guard = { _id: reg._id, active: true, size: reg.size, status: reg.status, stage: 0 };
  const done = email
    ? await Registration.updateOne({ ...guard, ...waiting(email) }, { $pull: { members: { email } }, $inc: { size: -1 } })
    : await Registration.updateOne({ ...guard, $expr: { $lt: [{ $size: '$members' }, '$size'] } }, { $inc: { size: -1 } });
  if (!done.modifiedCount) throw new HttpError(409, 'locked', email ? LOCKED : 'There is no empty place to give up.');
  await changeSeats(event._id, -1);
}

// Staff can take out anyone but the leader, for example after someone approved by mistake.
export async function removeMember(reg, email) {
  const done = await Registration.updateOne(
    { _id: reg._id, active: true, members: { $elemMatch: { email, checkedInAt: { $exists: false } } }, 'members.0.email': { $ne: email } },
    { $pull: { members: { email } } },
  );
  if (!done.modifiedCount) throw new HttpError(409, 'cannot-remove', 'The leader, and people who have checked in, cannot be taken out of a team.');
}

// Looks for a payment first: if the leader has just paid, dropping the team would lose their money.
export async function cancelTeam(event, reg) {
  await refuseIfPaid(event, reg);
  if (!(await release(reg._id, 'cancelled', { stage: 0 }))) throw new HttpError(409, 'not-pending', 'Only an unpaid registration can be cancelled here.');
}

async function mayResize(event, reg) {
  if (!canResize(event, reg)) throw new HttpError(409, 'already-paid', 'Your team has paid, so the number of people is fixed. You can still change members who have not approved.');
  if (event.stages[0]?.feeUnit === 'person') await refuseIfPaid(event, reg);
}

async function refuseIfPaid(event, reg) {
  if (reg.status !== 'pending') return;
  try {
    if (!(await checkPayment(reg, event)).paid) return;
  } catch (err) {
    if (err.code === 'payment-not-set-up') return; // nobody can have paid yet
    throw err;
  }
  throw new HttpError(409, 'already-paid', 'Your payment has just reached us, so your team is confirmed. Contact the event coordinators to change it.');
}

async function save(event, member, filter, update, arrayFilters, message) {
  let reg;
  try {
    reg = await Registration.findOneAndUpdate(filter, update, { returnDocument: 'after', ...(arrayFilters && { arrayFilters }) });
  } catch (err) {
    if (err.code === DUPLICATE) throw await alreadyRegistered(event, [member]);
    throw err;
  }
  if (reg) return invite(event, reg, member);
  if (await Registration.exists({ _id: filter._id, 'members.email': member.email })) throw new HttpError(400, 'repeated-member', `${member.name} is already on this team.`);
  throw new HttpError(409, 'changed', message ?? 'Your team has just changed. Reload the page and try again.');
}
