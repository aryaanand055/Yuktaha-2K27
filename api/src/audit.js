import { Audit } from './db.js';

export const audit = (req, action, target, detail) =>
  Audit.create({ actor: req.user.email, action, target, detail, ip: req.ip }).catch((err) => console.error('audit:', action, err.message));
