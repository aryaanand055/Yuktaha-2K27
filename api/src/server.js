import { app } from './app.js';
import { config } from './config.js';
import { connectDb, mongoose } from './db.js';
import { closeQueue } from './queue.js';
import { redis } from './redis.js';

await connectDb();
const server = app.listen(config.port, () => console.log(`api listening on ${config.port}`));
// Must outlast nginx's idle connections, or nginx can reuse one as we close it.
server.keepAliveTimeout = 75_000;

// Finish requests in progress, so a deploy does not cut anyone off. nginx reuses connections, so first
// hand them back one reply at a time. Once the port closes, nginx sends new requests to another copy.
let draining = false;
server.prependListener('request', (_req, res) => {
  if (draining) res.setHeader('Connection', 'close');
});

function stop() {
  if (draining) return;
  draining = true;
  setTimeout(() => {
    server.close(async () => {
      await closeQueue();
      await mongoose.disconnect();
      redis.disconnect();
      process.exit(0);
    });
    server.closeIdleConnections();
  }, config.production ? 3000 : 0);
  setTimeout(() => process.exit(1), 12_000).unref();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
