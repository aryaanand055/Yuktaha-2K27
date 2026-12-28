// Adds events from seed/events.json. Events that already exist are left alone, so it is safe to run again.
// `--open` opens registration and gives each paid round a made-up payment ID, for local development only.
import { readFile } from 'node:fs/promises';
import { config } from '../src/config.js';
import { connectDb, Event, mongoose } from '../src/db.js';

const open = process.argv.includes('--open');
if (open && config.production) throw new Error('--open is for local development only');

const events = JSON.parse(await readFile(new URL('../seed/events.json', import.meta.url)));
await connectDb();
let paymentId = 9000;
let added = 0;
for (const e of events) {
  if (open) {
    e.status = 'open';
    for (const s of e.stages) if (s.fee) s.paymentId = ++paymentId;
  }
  const r = await Event.updateOne({ slug: e.slug }, { $setOnInsert: e }, { upsert: true });
  added += r.upsertedCount;
}
console.log(`${added} events added, ${events.length - added} already there`);
await mongoose.disconnect();
