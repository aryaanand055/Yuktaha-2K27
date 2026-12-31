import mongoose from 'mongoose';
import { config } from './config.js';

const { Schema } = mongoose;

const counterSchema = new Schema({ _id: String, seq: { type: Number, default: 0 } });
export const Counter = mongoose.model('Counter', counterSchema);

const userSchema = new Schema(
  {
    yuktahaId: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    phone: { type: String, required: true },
    college: { type: String, required: true },
    department: String,
    year: String,
    passwordHash: { type: String, required: true, select: false },
    emailVerified: { type: Boolean, default: false },
    // Raised to sign the user out everywhere.
    tokenVersion: { type: Number, default: 0 },
    role: { type: String, enum: ['user', 'coordinator', 'admin'], default: 'user' },
    // Slugs of the events a coordinator looks after.
    events: [String],
  },
  { timestamps: true },
);
// An unverified sign-up must not be able to block someone else's number.
userSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { emailVerified: true } });
userSchema.index({ createdAt: -1 });
export const User = mongoose.model('User', userSchema);

const eventSchema = new Schema(
  {
    slug: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['flagship', 'technical', 'non-technical', 'workshop'], required: true },
    title: { type: String, required: true },
    tagline: String,
    club: String,
    summary: String,
    description: String,
    rules: [String],
    rounds: [{ _id: false, title: String, points: [String] }],
    prerequisites: [String],
    bring: [String],
    prizes: [{ _id: false, place: String, amount: Number }],
    status: { type: String, enum: ['announced', 'open', 'closed'], default: 'announced' },
    startsAt: Date,
    endsAt: Date,
    // How startsAt and endsAt read on the site.
    date: String,
    time: String,
    venue: String,
    contacts: [{ _id: false, name: String, phone: String }],
    teamMin: { type: Number, default: 1 },
    teamMax: { type: Number, default: 1 },
    // Seats are counted in people, not teams.
    capacity: { type: Number, required: true },
    seatsTaken: { type: Number, default: 0 },
    seatsChangedAt: { type: Date, default: Date.now },
    // One entry per paid (or free) round. Teams move to the next stage when staff qualify them.
    stages: [
      {
        _id: false,
        name: String,
        fee: { type: Number, default: 0 },
        feeUnit: { type: String, enum: ['team', 'person'], default: 'team' },
        paymentId: { type: Number, default: null },
        // When and where this round is held, if that differs from the event as a whole.
        startsAt: Date,
        endsAt: Date,
        date: String,
        time: String,
        venue: String,
      },
    ],
    order: { type: Number, default: 0 },
  },
  { timestamps: true },
);
eventSchema.index({ order: 1 });
export const Event = mongoose.model('Event', eventSchema);

const registrationSchema = new Schema(
  {
    event: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    leader: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    teamName: String,
    // The leader is always members[0].
    members: [
      {
        _id: false,
        name: String,
        email: String,
        phone: String,
        college: String,
        // Set when the person logs in and approves being on the team.
        approvedAt: Date,
        checkedInAt: Date,
        checkedInBy: String,
      },
    ],
    // Places the team holds and pays for. More than members.length while a place waits to be filled.
    size: { type: Number, required: true },
    // People who turned the invitation down, so the leader can see why a place is empty.
    declined: [{ _id: false, name: String, at: Date }],
    stage: { type: Number, default: 0 },
    status: { type: String, enum: ['pending', 'confirmed', 'cancelled', 'expired'], required: true },
    // True while the team occupies seats. Backs the one-entry-per-person index.
    active: { type: Boolean, default: true },
    holdUntil: Date,
    confirmedAt: Date,
    // For example the problem statement a team qualified with.
    note: String,
    // Set when the team was told that it is not going on to the next round.
    outAt: Date,
    // Who came to the rounds before this one.
    attendance: [{ _id: false, stage: Number, members: [{ _id: false, email: String, at: Date, by: String }] }],
    // The event they had chosen, when the site entered them here because this is what they paid for.
    paidInsteadOf: String,
  },
  { timestamps: true },
);
// One person, one active entry per event, enforced by the database so that
// two requests landing on different servers cannot both succeed.
registrationSchema.index(
  { event: 1, 'members.email': 1 },
  { unique: true, partialFilterExpression: { active: true } },
);
registrationSchema.index({ 'members.email': 1 });
registrationSchema.index({ status: 1, holdUntil: 1 });
registrationSchema.index({ leader: 1, status: 1 });
registrationSchema.index({ 'members.0.phone': 1 });
registrationSchema.index({ createdAt: -1 });
registrationSchema.index({ event: 1, createdAt: -1 });
export const Registration = mongoose.model('Registration', registrationSchema);

const paymentSchema = new Schema(
  {
    registration: { type: Schema.Types.ObjectId, ref: 'Registration', required: true },
    event: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    stage: { type: Number, required: true },
    amount: { type: Number, required: true },
    method: { type: String, enum: ['ems', 'offline'], required: true },
    // Set for portal payments: `${phone}:${paymentId}`, so one payment confirms one team.
    emsKey: String,
    // Set for payments recorded by an admin: the receipt or UPI number, so none is entered twice.
    how: { type: String, enum: ['cash', 'upi', 'bank'] },
    reference: String,
    note: String,
    recordedBy: String,
    // What was paid for on the portal, or when it was recorded. `event` follows the team if it changes event. This never changes,
    // so money is always counted where the portal's ledger has it.
    bought: { event: { type: Schema.Types.ObjectId, ref: 'Event' }, stage: Number },
    moves: [{ _id: false, from: String, to: String, reason: String, by: String, at: { type: Date, default: Date.now } }],
    // The matching row of the portal's report, once one has been imported.
    receipt: String,
  },
  { timestamps: true },
);
paymentSchema.index({ emsKey: 1 }, { unique: true, partialFilterExpression: { emsKey: { $type: 'string' } } });
paymentSchema.index({ reference: 1 }, { unique: true, partialFilterExpression: { reference: { $type: 'string' } } });
paymentSchema.index({ createdAt: -1 });
paymentSchema.index({ registration: 1, stage: 1 }, { unique: true });
export const Payment = mongoose.model('Payment', paymentSchema);

// Every call the payment portal makes to our webhook. Its own ID is the key, so a repeat is recognised.
const hookSchema = new Schema({
  _id: String,
  phone: { type: String, required: true },
  paymentId: Number,
  receiptNo: String,
  amount: Number,
  state: { type: String, enum: ['received', 'confirmed', 'problem'], default: 'received' },
  at: { type: Date, default: Date.now },
});
hookSchema.index({ at: -1 });
export const Hook = mongoose.model('Hook', hookSchema);

// Rows of the portal's own payment report, which has the amounts and receipt numbers.
const receiptSchema = new Schema({
  _id: String,
  name: String,
  phone: { type: String, required: true },
  email: String,
  entry: { type: String, required: true },
  amount: { type: Number, required: true },
  paidAt: Date,
  importedBy: String,
  importedAt: { type: Date, default: Date.now },
});
receiptSchema.index({ phone: 1 });
export const Receipt = mongoose.model('Receipt', receiptSchema);

// The portal's own list of what can be paid for. The key is its Participant_ID, which we call paymentId.
export const PortalEntry = mongoose.model('PortalEntry', new Schema({ _id: Number, name: { type: String, required: true } }));

// Spellings that an admin has merged: the key is a squashed spelling, the name is how reports show it.
export const College = mongoose.model('College', new Schema({ _id: String, name: { type: String, required: true } }));

// Something about money that a person has to look at. The key stops the same problem being listed twice.
const issueSchema = new Schema({
  _id: String,
  kind: { type: String, required: true },
  event: String,
  registration: Schema.Types.ObjectId,
  phone: String,
  // Set when a payment has no team yet, so that an admin can give it one.
  paymentId: Number,
  amount: Number,
  email: String,
  message: { type: String, required: true },
  open: { type: Boolean, default: true },
  at: { type: Date, default: Date.now },
  resolvedAt: Date,
  resolvedBy: String,
  note: String,
});
issueSchema.index({ open: 1, at: -1 });
issueSchema.index({ phone: 1 });
export const Issue = mongoose.model('Issue', issueSchema);

// Errors in the site itself. The same error is one entry with a count, so a busy hour does not bury the others.
const faultSchema = new Schema({
  _id: String,
  where: { type: String, required: true },
  message: { type: String, required: true },
  stack: String,
  count: { type: Number, default: 0 },
  firstAt: Date,
  lastAt: Date,
  open: { type: Boolean, default: true },
  cause: String,
  fix: String,
  closedBy: String,
  closedAt: Date,
  // Earlier times this was closed and then came back.
  history: [{ _id: false, cause: String, fix: String, closedBy: String, closedAt: Date }],
});
faultSchema.index({ open: 1, lastAt: -1 });
export const Fault = mongoose.model('Fault', faultSchema);

// What staff did, and when. The API only ever adds to this.
const auditSchema = new Schema({
  at: { type: Date, default: Date.now },
  actor: { type: String, required: true },
  action: { type: String, required: true },
  target: String,
  detail: Schema.Types.Mixed,
  ip: String,
});
auditSchema.index({ at: -1 });
export const Audit = mongoose.model('Audit', auditSchema);

export async function connectDb() {
  await mongoose.connect(config.mongoUrl, { maxPoolSize: 20, autoIndex: false });
  // Registration safety depends on these indexes, so finish building them before serving.
  await Promise.all([User, Event, Registration, Payment, Audit, Hook, Receipt, Issue, Fault].map((m) => m.createIndexes()));
}

export async function nextSeq(name) {
  const c = await Counter.findByIdAndUpdate(name, { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true });
  return c.seq;
}
export { mongoose };
