import { askPortal, emsReady } from './ems.js';
import { Event, Hook, Issue, Payment, Receipt, Registration, User } from './db.js';
import { HttpError } from './http.js';
import { getQueue, notify } from './queue.js';
import { redis } from './redis.js';
import { amountDue, changeSeats, DUPLICATE, release } from './registrations.js';

// A payment counts only when the portal itself says so, or an admin records it by hand.
// Everything else (the webhook, a returning visitor, the timers) only decides WHEN to ask the portal.

const BY_REPORT = 'the latest report';
const DAY = 24 * 3600_000;
const portalKey = (phone, paymentId) => `${phone}:${paymentId}`;

// Lists a problem for the admins. The same key is listed once, and reappears only if someone deletes it.
export const raiseIssue = (key, { event, reg, ...data }) =>
  Issue.updateOne({ _id: key }, { $setOnInsert: { ...data, event: event?.slug, registration: reg?._id } }, { upsert: true });

// Marks a registration's current stage as paid. Safe to call twice.
export async function confirmPayment(reg, event, payment) {
  try {
    await Payment.create({ registration: reg._id, event: event._id, stage: reg.stage, amount: amountDue(event, reg), ...payment });
  } catch (err) {
    if (err.code !== DUPLICATE) throw err;
    const existing = await Payment.findOne({ registration: reg._id, stage: reg.stage });
    if (!existing) {
      if (payment.reference) throw new HttpError(409, 'payment-used', 'That receipt or transaction number has already been recorded for another team.', { field: 'reference' });
      throw new HttpError(409, 'payment-used', 'That payment already confirmed a different team. Contact the event coordinators.');
    }
  }

  const paid = { $set: { status: 'confirmed', confirmedAt: new Date() }, $unset: { holdUntil: 1 } };
  let result = await Registration.findOneAndUpdate({ _id: reg._id, status: 'pending', stage: reg.stage }, paid, { returnDocument: 'after' });
  if (!result) {
    // The seats had lapsed, but the money arrived. A paid team always gets its place back.
    try {
      result = await Registration.findOneAndUpdate(
        { _id: reg._id, status: 'expired' },
        { ...paid, $set: { ...paid.$set, active: true } },
        { returnDocument: 'after' },
      );
    } catch (err) {
      // Let go of the payment, so the team's newer registration can use it.
      await Payment.deleteOne({ registration: reg._id, stage: reg.stage });
      if (err.code === DUPLICATE) throw new HttpError(409, 'already-registered', 'Someone on this team has since registered again. Contact the event coordinators.');
      throw err;
    }
    if (!result) return Registration.findById(reg._id);
    await changeSeats(event._id, result.size);
  }
  await notify('confirmed', result.members[0].email, { name: result.members[0].name, event: event.title });
  return result;
}

const shareAWord = (a = '', b = '') => {
  const words = (s) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2);
  const mine = new Set(words(a));
  return words(b).some((w) => mine.has(w));
};

// `ask` can be a shared lookup, so that a sweep asks about each phone number only once.
export async function checkPayment(reg, event, ask = askPortal) {
  if (reg.status === 'confirmed') return { reg, paid: true };
  const paymentId = event.stages[reg.stage]?.paymentId;
  if (!emsReady() || !paymentId) throw new HttpError(409, 'payment-not-set-up', 'Payment for this event is not set up yet.');
  const leader = reg.members[0];
  let portal;
  try {
    portal = await ask(leader.phone);
  } catch (err) {
    console.error('payment portal:', err.message);
    throw new HttpError(503, 'portal-down', 'The payment portal is not answering. If you have paid, your place is safe. Check again later.');
  }
  if (!portal.paid.has(paymentId)) return { reg, paid: false };
  const label = `${event.title}, ${reg.teamName || leader.name}`;
  let confirmed;
  try {
    confirmed = await confirmPayment(reg, event, { method: 'ems', emsKey: portalKey(leader.phone, paymentId) });
  } catch (err) {
    if (err instanceof HttpError) {
      await raiseIssue(`blocked:${reg._id}:${reg.stage}`, { kind: 'blocked', event, reg, phone: leader.phone, message: `${label}: the portal shows a payment, but it could not be used. ${err.message}` });
    }
    throw err;
  }
  if (portal.email && portal.email !== leader.email && !shareAWord(portal.name, leader.name)) {
    await raiseIssue(`payer:${reg._id}:${reg.stage}`, { kind: 'payer', event, reg, phone: leader.phone, message: `${label}: paid on the portal by ${portal.name || 'someone'} (${portal.email}), but the team leader is ${leader.name} (${leader.email}). Check that nobody is using another person's payment.` });
  }
  return { reg: confirmed, paid: true };
}

const askOnce = () => {
  const seen = new Map();
  return (phone) => {
    if (!seen.has(phone)) seen.set(phone, askPortal(phone));
    return seen.get(phone);
  };
};

const allEvents = async () => new Map((await Event.find()).map((e) => [String(e._id), e]));

// Confirms payments nobody came back to check, then frees seats whose hold ran out.
export async function sweepPending() {
  const stats = { confirmed: 0, expired: 0, unreachable: 0 };
  const events = await allEvents();
  const ask = askOnce();
  let failuresInARow = 0;
  const cursor = Registration.find({ status: 'pending' }).sort({ holdUntil: 1 }).cursor();
  for await (const reg of cursor) {
    const event = events.get(String(reg.event));
    if (!event) continue;
    try {
      const { paid } = await checkPayment(reg, event, ask);
      failuresInARow = 0;
      if (paid) stats.confirmed++;
      else if (reg.holdUntil && reg.holdUntil < new Date()) {
        if (await release(reg._id, 'expired', { holdUntil: { $lt: new Date() } })) stats.expired++;
      }
    } catch (err) {
      // Never drop a team while we cannot tell whether it has paid.
      if (!(err instanceof HttpError)) throw err;
      if (err.code !== 'portal-down') continue;
      stats.unreachable++;
      if (++failuresInARow === 5) break;
    }
  }
  await redis.set('payments:last-sweep', JSON.stringify({ at: new Date(), ...stats }));
  return stats;
}

// Money can arrive after a team lost its seats or was cancelled. Looks back over 14 days.
export async function recheckReleased() {
  const stats = { restored: 0, flagged: 0 };
  const events = await allEvents();
  const ask = askOnce();
  const cursor = Registration.find({ status: { $in: ['expired', 'cancelled'] }, updatedAt: { $gt: new Date(Date.now() - 14 * DAY) } }).cursor();
  for await (const reg of cursor) {
    const event = events.get(String(reg.event));
    const paymentId = event?.stages[reg.stage]?.paymentId;
    if (!emsReady() || !paymentId) continue;
    const { phone, name } = reg.members[0];
    // Nothing to do if that payment already belongs to a team, or the leader has a newer entry that will claim it.
    if (await Payment.exists({ emsKey: portalKey(phone, paymentId) })) continue;
    if (await Registration.exists({ event: reg.event, leader: reg.leader, active: true })) continue;
    try {
      if (reg.status === 'expired') {
        if ((await checkPayment(reg, event, ask)).paid) stats.restored++;
      } else if ((await ask(phone)).paid.has(paymentId)) {
        stats.flagged++;
        await raiseIssue(`cancelled:${reg._id}`, { kind: 'cancelled', event, reg, phone, message: `${event.title}, ${reg.teamName || name}: paid on the portal, but the registration was cancelled. Refund them or register them again.` });
      }
    } catch (err) {
      if (err instanceof HttpError && err.code !== 'portal-down') continue; // listed as a problem by checkPayment
      break; // the portal is down, so try again next time
    }
  }
  return stats;
}

// Asks the portal again about payments already accepted, in case one was reversed.
export async function recheckConfirmed() {
  const ask = askOnce();
  let flagged = 0;
  for await (const p of Payment.find({ method: 'ems' }).populate('event').cursor({ batchSize: 500 })) {
    const [phone, paymentId] = p.emsKey.split(':');
    let portal;
    try {
      portal = await ask(phone);
    } catch {
      break;
    }
    // An empty answer more likely means trouble on the portal than a reversed payment.
    if (!portal.known || portal.paid.has(Number(paymentId))) continue;
    flagged++;
    await raiseIssue(`reversed:${p._id}`, { kind: 'reversed', event: p.event, reg: { _id: p.registration }, phone, message: `${p.event?.title}: the portal no longer shows this payment as paid. It may have been refunded or reversed.` });
  }
  return flagged;
}

export async function checkPhone(phone, paymentId) {
  const ask = askOnce();
  const regs = await Registration.find({ 'members.0.phone': phone, status: { $in: ['pending', 'expired'] } }).sort({ createdAt: -1 }).populate('event');
  for (const reg of regs) {
    if (!reg.event || (paymentId && reg.event.stages[reg.stage]?.paymentId !== paymentId)) continue;
    try {
      await checkPayment(reg, reg.event, ask);
    } catch (err) {
      if (!(err instanceof HttpError) || err.code === 'portal-down') throw err;
    }
  }
  return (await ask(phone)).paid;
}

// Acts on a webhook call. The call is only a hint: the portal is asked before anything is confirmed,
// so a forged or mistaken call cannot confirm a team. Throws to be tried again later.
export async function processHook(id, lastTry) {
  const hook = await Hook.findById(id);
  if (!hook || hook.state === 'confirmed') return;
  let problem;
  try {
    const paid = await checkPhone(hook.phone, hook.paymentId);
    const matched = await Payment.exists({
      emsKey: hook.paymentId ? portalKey(hook.phone, hook.paymentId) : { $in: [...paid].map((p) => portalKey(hook.phone, p)) },
    });
    if (matched) return void (await Hook.updateOne({ _id: id }, { state: 'confirmed' }));
    const seen = hook.paymentId ? paid.has(hook.paymentId) : paid.size > 0;
    problem = seen
      ? 'paid on the portal, but no team here is waiting for this payment. They may not have registered yet, or used a different phone number.'
      : 'the portal reported a payment, but does not show it as paid when asked.';
  } catch (err) {
    if (!lastTry) throw err;
    problem = 'the portal reported a payment, but could not be reached to check it.';
  }
  if (!lastTry) throw new Error(`webhook ${id}: ${problem}`);
  await Hook.updateOne({ _id: id }, { state: 'problem' });
  await raiseIssue(`hook:${id}`, { kind: 'webhook', phone: hook.phone, message: `${hook.phone}${hook.receiptNo ? `, receipt ${hook.receiptNo}` : ''}: ${problem}` });
}

// Someone has gone to pay, so look for their payment soon instead of waiting for the next sweep.
export const watchForPayment = (reg) =>
  getQueue().addBulk(
    [1, 3, 6, 10].map((min) => ({
      name: 'check-registration',
      data: { id: String(reg._id) },
      opts: { delay: min * 60_000, jobId: `watch-${reg._id}-${min}`, removeOnComplete: true, removeOnFail: true },
    })),
  );

export async function checkRegistration(id) {
  const reg = await Registration.findOne({ _id: id, status: { $in: ['pending', 'expired'] } }).populate('event');
  if (reg) await checkPayment(reg, reg.event);
}

const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Compares every receipt in the portal's report with the payments recorded here.
export async function matchReceipts() {
  const [receipts, events, payments, people] = await Promise.all([
    Receipt.find().sort({ paidAt: 1, _id: 1 }).lean(),
    Event.find().lean(),
    Payment.find({ method: 'ems' }).sort({ stage: 1 }).lean(),
    User.find({ emailVerified: true }, { phone: 1 }).lean(),
  ]);
  const titles = events.map((e) => ({ event: e, key: squash(e.title) })).sort((a, b) => b.key.length - a.key.length);
  const byKey = new Map(payments.map((p) => [p.emsKey, p]));
  const phones = new Set(people.map((p) => p.phone));
  const used = new Set();
  const found = new Set();
  const flag = async (key, kind, data) => {
    found.add(key);
    await raiseIssue(key, { kind, ...data });
    // It was cleared by an earlier report and is back.
    await Issue.updateOne({ _id: key, open: false, resolvedBy: BY_REPORT }, { $set: { open: true }, $unset: { resolvedAt: 1, resolvedBy: 1, note: 1 } });
  };
  const stats = { receipts: receipts.length, matched: 0, problems: 0 };

  for (const r of receipts) {
    const who = `Receipt ${r._id}, ${r.name || r.phone}, ₹${r.amount} for “${r.entry}”`;
    const base = { phone: r.phone };
    const entry = squash(r.entry);
    const event = titles.find((t) => t.key && entry.includes(t.key))?.event;
    if (!event) {
      await flag(`receipt-entry:${r._id}`, 'receipt', { ...base, message: `${who}: no event here has this name.` });
      continue;
    }
    // Rounds have their own payment IDs. Use the round the report names, or the first one still without a receipt.
    const stages = event.stages.filter((s) => s.paymentId);
    const mine = stages.map((s) => ({ s, p: byKey.get(portalKey(r.phone, s.paymentId)) })).filter((x) => x.p);
    const named = stages.length > 1 ? mine.filter((x) => entry.includes(squash(x.s.name))) : [];
    const free = (named.length ? named : mine).filter((x) => !used.has(String(x.p._id)));
    const pick = (free.find((x) => x.p.amount === r.amount) ?? free[0])?.p;
    if (pick) {
      used.add(String(pick._id));
      stats.matched++;
      if (r.amount < pick.amount) {
        await flag(`receipt-short:${r._id}`, 'short', { ...base, event, reg: { _id: pick.registration }, message: `${who}: the team should have paid ₹${pick.amount}.` });
      }
    } else if (mine.length) {
      await flag(`receipt-twice:${r._id}`, 'duplicate', { ...base, event, reg: { _id: mine[0].p.registration }, message: `${who}: this team's payment is already matched to another receipt. They may have paid twice and need a refund.` });
    } else {
      const reg = await Registration.findOne({ event: event._id, 'members.0.phone': r.phone }).sort({ createdAt: -1 });
      const why = reg ? `their registration is ${reg.status}. Check the payment from the registration.`
        : phones.has(r.phone) ? 'they have an account but have not registered for this event.' : 'nobody here uses this phone number.';
      await flag(`receipt-missing:${r._id}`, 'missing', { ...base, event, reg, message: `${who}: ${why}` });
    }
  }

  // A report covers everything up to its newest receipt, so an older payment without one is suspicious.
  const newest = receipts.reduce((max, r) => (r.paidAt > max ? r.paidAt : max), new Date(0));
  for (const p of payments) {
    if (used.has(String(p._id)) || p.createdAt >= newest) continue;
    const event = events.find((e) => String(e._id) === String(p.event));
    await flag(`no-receipt:${p._id}`, 'no-receipt', { phone: p.emsKey.split(':')[0], event, reg: { _id: p.registration }, message: `${event?.title}, ${p.emsKey.split(':')[0]}: marked as paid here, but not in the portal's report.` });
  }
  // Close what the newest report has cleared up.
  await Issue.updateMany(
    { _id: { $nin: [...found] }, open: true, kind: { $in: ['receipt', 'short', 'duplicate', 'missing', 'no-receipt'] } },
    { $set: { open: false, resolvedAt: new Date(), resolvedBy: BY_REPORT, note: 'No longer a problem' } },
  );
  stats.problems = found.size;
  return stats;
}
