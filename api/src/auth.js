import crypto from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { User } from './db.js';
import { HttpError } from './http.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'yk_session';
const WEEK = 7 * 24 * 3600;
const N = 2 ** 15;
const SCRYPT = { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

// scrypt runs on Node's thread pool, so a burst of sign-ups does not stall other requests.
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 32, SCRYPT);
  return `scrypt$${N}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function checkPassword(password, stored) {
  const [, n, salt, key] = stored.split('$');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), 32, { ...SCRYPT, N: Number(n) });
  return crypto.timingSafeEqual(actual, Buffer.from(key, 'base64'));
}

const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.siteUrl.startsWith('https://'), path: '/' };

export function signIn(res, user) {
  const token = jwt.sign({ sub: String(user._id), v: user.tokenVersion }, config.jwtSecret, { expiresIn: WEEK });
  res.cookie(COOKIE, token, { ...cookieOptions, maxAge: WEEK * 1000 });
}
export const signOut = (res) => res.clearCookie(COOKIE, cookieOptions);

export async function loadUser(req) {
  const token = req.cookies?.[COOKIE];
  if (!token) return null;
  let claims;
  try {
    claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
  const user = await User.findById(claims.sub);
  return user && user.tokenVersion === claims.v ? user : null;
}

export async function requireUser(req, _res, next) {
  req.user = await loadUser(req);
  if (!req.user) throw new HttpError(401, 'signed-out', 'Log in to continue.');
  next();
}

export function requireVerified(req, _res, next) {
  if (!req.user.emailVerified) throw new HttpError(403, 'unverified', 'Confirm your email address first.');
  next();
}

export const requireRole = (...roles) => (req, _res, next) => {
  if (!roles.includes(req.user.role)) throw new HttpError(403, 'forbidden', 'Your account cannot open this.');
  next();
};

export const canManage = (user, slug) =>
  user.role === 'admin' || (user.role === 'coordinator' && user.events.includes(slug));

const mac = (id) => crypto.createHmac('sha256', config.jwtSecret).update(`pass:${id}`).digest('base64url').slice(0, 16);
export const passCode = (yuktahaId) => `${yuktahaId}.${mac(yuktahaId)}`;

// Accepts a scanned pass, which must carry a valid signature, or an ID typed by staff.
export function readPass(code) {
  const [id, sig] = code.trim().split('.');
  if (sig === undefined) return id.toUpperCase();
  const expected = Buffer.from(mac(id));
  const given = Buffer.from(sig);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected) ? id : null;
}

export const publicUser = (u) => ({
  yuktahaId: u.yuktahaId, name: u.name, email: u.email, phone: u.phone, college: u.college,
  department: u.department, year: u.year, emailVerified: u.emailVerified, role: u.role, events: u.events,
});
