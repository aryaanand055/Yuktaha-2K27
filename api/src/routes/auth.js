import crypto from 'node:crypto';
import { Router } from 'express';
import { checkPassword, hashPassword, isStaff, loadUser, publicUser, requireUser, signIn, signOut } from '../auth.js';
import { nextSeq, User } from '../db.js';
import { body, HttpError, limit, refuseIfOver } from '../http.js';
import { notify, queueMail } from '../queue.js';
import { redis } from '../redis.js';
import * as schema from '../schemas.js';

export const auth = Router();
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const sixDigits = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

async function sendCode(user) {
  const code = sixDigits();
  await redis.multi().set(`code:${user._id}`, sha(code), 'EX', 900).del(`rl:code-try:${user._id}`).exec();
  await queueMail('code', user.email, { code });
}

// A whole campus can share one address, so per-address limits are loose and per-account ones are tight.
auth.post('/signup', async (req, res) => {
  await limit(`signup:${req.ip}`, 300, 900);
  const data = body(schema.signup, req);
  const existing = await User.findOne({ email: data.email });
  if (existing?.emailVerified) throw new HttpError(409, 'email-taken', 'This email already has an account. Log in instead.', { field: 'email' });
  if (await User.exists({ phone: data.phone, emailVerified: true })) {
    throw new HttpError(409, 'phone-taken', 'This phone number already has an account.', { field: 'phone' });
  }
  await limit(`signup-mail:${data.email}`, 5, 3600);
  const { password, ...profile } = data;
  const passwordHash = await hashPassword(password);
  let user;
  if (existing) {
    // Nobody proved they own this address yet, so the newest sign-up replaces the old one.
    user = await User.findOneAndUpdate(
      { _id: existing._id, emailVerified: false },
      { $set: { ...profile, passwordHash }, $inc: { tokenVersion: 1 } },
      { returnDocument: 'after' },
    );
    if (!user) throw new HttpError(409, 'email-taken', 'This email already has an account. Log in instead.', { field: 'email' });
  } else {
    const yuktahaId = `YUK2K27${String(await nextSeq('user')).padStart(4, '0')}`;
    try {
      user = await User.create({ ...profile, passwordHash, yuktahaId });
    } catch (err) {
      if (err.code === 11000) throw new HttpError(409, 'email-taken', 'This email already has an account. Log in instead.', { field: 'email' });
      throw err;
    }
  }
  await sendCode(user);
  signIn(res, user);
  res.status(201).json({ user: publicUser(user) });
});

let decoy;
auth.post('/login', async (req, res) => {
  const { email, password } = body(schema.login, req);
  await limit(`login:${req.ip}`, 600, 900);
  await limit(`login:${email}:${req.ip}`, 10, 900);
  // Catches guessing spread over many addresses.
  await refuseIfOver(`login-fail:${email}`, 50);
  const user = await User.findOne({ email }).select('+passwordHash');
  // Do the same work either way, so timing does not reveal which emails have accounts.
  decoy ??= await hashPassword('decoy');
  const ok = await checkPassword(password, user?.passwordHash ?? decoy);
  if (!user || !ok) {
    await limit(`login-fail:${email}`, 50, 3600);
    throw new HttpError(401, 'wrong-login', 'That email and password do not match.');
  }
  if (isStaff(user)) {
    // A stolen staff password alone must not open participants' details.
    await limit(`step-mail:${user._id}`, 10, 3600);
    const step = crypto.randomBytes(32).toString('base64url');
    const code = sixDigits();
    await redis.set(`step:${sha(step)}`, JSON.stringify({ id: String(user._id), v: user.tokenVersion, code: sha(code) }), 'EX', 600);
    await queueMail('login', user.email, { code });
    return res.status(202).json({ step });
  }
  signIn(res, user);
  res.json({ user: publicUser(user) });
});

auth.post('/login-code', async (req, res) => {
  const { step, code } = body(schema.loginCode, req);
  const key = `step:${sha(step)}`;
  await limit(`step-try:${sha(step)}`, 6, 900);
  const saved = JSON.parse(await redis.get(key));
  if (!saved) throw new HttpError(400, 'login-expired', 'That took too long. Log in again.');
  if (saved.code !== sha(code)) throw new HttpError(400, 'wrong-code', 'That code is wrong.', { field: 'code' });
  const user = (await redis.del(key)) && (await User.findById(saved.id));
  if (!user || user.tokenVersion !== saved.v) throw new HttpError(400, 'login-expired', 'That took too long. Log in again.');
  signIn(res, user);
  res.json({ user: publicUser(user) });
});

auth.post('/logout', (_req, res) => {
  signOut(res);
  res.status(204).end();
});

auth.get('/me', async (req, res) => {
  const user = await loadUser(req);
  res.json({ user: user ? publicUser(user) : null });
});

auth.post('/verify-email', requireUser, async (req, res) => {
  const { code } = body(schema.code, req);
  await limit(`code-try:${req.user._id}`, 6, 900);
  const stored = await redis.get(`code:${req.user._id}`);
  if (!stored || stored !== sha(code)) throw new HttpError(400, 'wrong-code', 'That code is wrong or has expired.', { field: 'code' });
  try {
    await User.updateOne({ _id: req.user._id }, { $set: { emailVerified: true } });
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'phone-taken', 'This phone number already has another account.');
    throw err;
  }
  await redis.del(`code:${req.user._id}`);
  req.user.emailVerified = true;
  res.json({ user: publicUser(req.user) });
});

auth.post('/resend-code', requireUser, async (req, res) => {
  if (!req.user.emailVerified) {
    await limit(`resend:${req.user._id}`, 4, 3600);
    await sendCode(req.user);
  }
  res.status(204).end();
});

auth.post('/forgot-password', async (req, res) => {
  const { email } = body(schema.forgot, req);
  await limit(`forgot:${req.ip}`, 100, 900);
  await limit(`forgot:${email}`, 4, 3600);
  const user = await User.findOne({ email });
  if (user) {
    const token = crypto.randomBytes(32).toString('base64url');
    await redis.multi().set(`reset:${sha(token)}`, String(user._id), 'EX', 1800).set(`reset-latest:${user._id}`, sha(token), 'EX', 1800).exec();
    await notify('reset', email, { token });
  }
  // The same answer whether or not the account exists.
  res.status(204).end();
});

auth.post('/reset-password', async (req, res) => {
  const { token, password } = body(schema.reset, req);
  await limit(`reset:${req.ip}`, 100, 900);
  const userId = await redis.getdel(`reset:${sha(token)}`);
  // Only the newest link works, so an old email is no use to anyone.
  if (!userId || (await redis.get(`reset-latest:${userId}`)) !== sha(token)) throw new HttpError(400, 'link-expired', 'This link has expired or was already used. Ask for a new one.');
  const user = await User.findByIdAndUpdate(
    userId,
    { $set: { passwordHash: await hashPassword(password) }, $inc: { tokenVersion: 1 } },
    { returnDocument: 'after' },
  );
  if (!user) throw new HttpError(400, 'link-expired', 'This account no longer exists. Sign up again.');
  await redis.del(`rl:login-fail:${user.email}`);
  signIn(res, user);
  res.json({ user: publicUser(user) });
});
