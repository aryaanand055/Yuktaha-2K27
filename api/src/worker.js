import { Worker } from 'bullmq';
import { purgeUnconfirmed } from './auth.js';
import { connectDb, mongoose } from './db.js';
import { HttpError } from './http.js';
import { recordFault } from './faults.js';
import { sendMail } from './mail.js';
import { closeQueue, getQueue, QUEUE } from './queue.js';
import { queueConnection, redis } from './redis.js';
import { checkRegistration, processHook, recheckConfirmed, recheckReleased, repairPaymentEvents, sweepPending } from './payments.js';
import { repairSeats } from './registrations.js';

await connectDb();

// The queue keeps one copy of each schedule, however many workers run.
const queue = getQueue();
const tidy = { opts: { removeOnComplete: true, removeOnFail: 50 } };
await queue.upsertJobScheduler('sweep', { every: 15 * 60_000 }, { name: 'sweep', ...tidy });
await queue.upsertJobScheduler('repair-seats', { every: 60 * 60_000 }, { name: 'repair-seats', ...tidy });
await queue.upsertJobScheduler('recheck-released', { every: 60 * 60_000 }, { name: 'recheck-released', ...tidy });
await queue.upsertJobScheduler('recheck-confirmed', { every: 24 * 3600_000 }, { name: 'recheck-confirmed', ...tidy });
await queue.upsertJobScheduler('purge', { every: 24 * 3600_000 }, { name: 'purge', ...tidy });

const handlers = {
  hook: (job) => processHook(job.data.id, job.attemptsMade + 1 >= job.opts.attempts),
  'check-registration': (job) => checkRegistration(job.data.id),
  'recheck-released': async () => console.log('late payments', await recheckReleased()),
  'recheck-confirmed': async () => console.log('reversed payments:', await recheckConfirmed()),
  mail: (job) => sendMail(job.data),
  purge: async () => console.log('purged unconfirmed accounts:', await purgeUnconfirmed()),
  sweep: async () => console.log('sweep', await sweepPending()),
  'repair-seats': async () => {
    const n = await repairSeats();
    if (n) console.warn(`repaired seat counts on ${n} events`);
    const moved = await repairPaymentEvents();
    if (moved) console.warn(`put ${moved} payments back with their teams`);
  },
};
const connection = queueConnection();
const worker = new Worker(QUEUE, (job) => handlers[job.name](job), { connection, concurrency: 5 });
worker.on('failed', (job, err) => {
  console.error(`job ${job?.name} failed:`, err.message);
  // A webhook call is tried again until the portal agrees, and has its own list of problems.
  if (job?.name !== 'hook' && !(err instanceof HttpError)) recordFault(`worker: ${job?.name}${job?.data?.template ? ` ${job.data.template}` : ''}`, err);
});
worker.on('error', (err) => console.error('worker:', err.message));
console.log('worker ready');

async function stop() {
  await worker.close();
  connection.disconnect();
  await closeQueue();
  await mongoose.disconnect();
  redis.disconnect();
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
