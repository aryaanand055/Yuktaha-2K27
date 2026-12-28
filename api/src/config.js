const env = process.env;
const production = env.NODE_ENV === 'production';
const local = /^http:\/\/localhost(:|$)/;

function required(name, devDefault) {
  if (env[name]) return env[name];
  if (production) throw new Error(`${name} must be set in production`);
  return devDefault;
}

export const config = {
  production,
  port: Number(env.PORT ?? 3000),
  mongoUrl: required('MONGO_URL', 'mongodb://127.0.0.1:27017/yuktaha2k27'),
  redisUrl: required('REDIS_URL', 'redis://127.0.0.1:6379'),
  jwtSecret: required('JWT_SECRET', 'dev-only-secret-do-not-use-in-production'),
  siteUrl: required('SITE_URL', 'http://localhost:5173').replace(/\/$/, ''),
  smtpUrl: env.SMTP_URL ?? '',
  mailFrom: env.MAIL_FROM || 'Yuktaha 2K27 <no-reply@localhost>',
  ems: {
    baseUrl: (env.EMS_BASE_URL ?? 'https://events.psginstitutions.in').replace(/\/$/, ''),
    // Each season gets its own event ID on the PSG payment portal.
    eventId: env.EMS_EVENT_ID ?? '',
    // Shared with the portal's team. The webhook stays off until it is set.
    webhookSecret: env.EMS_WEBHOOK_SECRET ?? '',
  },
  // How long an unpaid team keeps its seats.
  holdHours: Number(env.SEAT_HOLD_HOURS ?? 48),
};

if (production && config.jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters');
}
// Until there is a mail account, a site that only this machine can open prints its emails in the worker's log.
config.printMail = !config.smtpUrl && (!production || local.test(config.siteUrl));

if (config.ems.webhookSecret && config.ems.webhookSecret.length < 32) {
  throw new Error('EMS_WEBHOOK_SECRET must be at least 32 characters');
}
// Over plain HTTP, anyone on the same Wi-Fi could read passwords and take over logins.
if (production && !config.siteUrl.startsWith('https://') && !local.test(config.siteUrl)) {
  throw new Error('SITE_URL must start with https://');
}
