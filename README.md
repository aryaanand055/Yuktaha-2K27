# Yuktaha 2K27

The main website of Yuktaha, the national-level technical symposium of PSG Institute of Technology and Applied Research, Coimbatore.

| Folder | What it is |
| --- | --- |
| `web/` | The site: React and Vite, served by nginx, which also balances load and caches the event list |
| `api/` | The backend: Express, MongoDB and Redis, plus a worker for email and payment checks |
| `compose.yml` | Runs everything together |

## Run it on your computer

You need Node 22 and Docker.

```sh
docker run -d -p 27017:27017 mongo:8
docker run -d -p 6379:6379 redis:8-alpine
cd api && npm install && npm run seed -- --open   # events, with registration open and made-up payment IDs
npm run dev                                       # in api/
npm run dev:worker                                # in api/, second terminal
cd ../web && npm install && npm run dev           # third terminal, then open http://localhost:5173
```

Without `SMTP_URL`, the worker prints emails in its terminal, including the code that confirms an account.

`npm test` in `api/` runs the tests against the same MongoDB and Redis, in a separate database.

## Put it on a server

```sh
deploy/make-env.sh        # creates .env with random secrets, then fill in the rest
docker compose up -d --build
docker compose exec api node scripts/seed.js                      # adds the events, not open yet
docker compose exec api node scripts/make-admin.js you@example.com  # after signing up on the site
```

The site listens on port 8080 of the machine itself, without HTTPS. Put the server that holds the certificate in front of it, and have it **set** `X-Forwarded-For` to the visitor's address, replacing whatever the visitor sent (in nginx: `proxy_set_header X-Forwarded-For $remote_addr;`). If that server is another machine, set `WEB_PORT=8080`, put its address in `TRUSTED_PROXY`, and let only it reach the port. Get this right: if the address is wrong, everyone shares one set of rate limits and sign-ups get blocked.

`SITE_URL` must be the exact public address, starting with `https://`. Logins and forms are refused from any other, and the API will not start without HTTPS.

**More capacity:** `docker compose up -d --scale api=6 --no-recreate`. nginx finds new copies within five seconds. One copy per CPU core is a good ceiling. To spread over several machines, run MongoDB and Redis on one of them and point `MONGO_URL` and `REDIS_URL` at it.

**Backups:** a copy of the database is saved in `backups/` when the site starts and every 24 hours, and deleted after 14 days. It contains participants' details, so never commit or share it. Copy it to a second machine as well, or a disk failure takes both. To restore one:

```sh
docker compose stop api worker
docker compose exec -T mongo sh -c 'mongorestore --archive --gzip --drop --nsInclude "yuktaha2k27.*" -u root -p "$MONGO_INITDB_ROOT_PASSWORD"' < backups/yuktaha-DATE.gz
docker compose start api worker
```

## Before registration opens

1. Set the dates and remove the line-up note in `web/src/season.js`.
2. Check the events. `api/seed/events.json` is last season's line-up. The seed script only adds events that are missing, so edit the file before the first run.
3. Set `EMS_EVENT_ID` to this season's event on the PSG payment portal.
4. As an admin, open **Staff**, choose an event, enter its payment portal ID for each paid round, then set registration to open. An event with a missing ID cannot be opened.
5. Add coordinators under **Staff**. Each sees only their own events.

## How registration works

- Seats are counted in people. They are taken in one database step when a team registers, so an event cannot be oversold.
- An unpaid team keeps its seats for `SEAT_HOLD_HOURS`. The worker checks the payment portal every 15 minutes, confirms teams that have paid and releases the ones that have not. If the portal is down, nobody is released.
- A payment is matched on the leader's phone number and the event's portal ID, and can confirm only one team. A team that pays after its seats were released gets its place back, even if that takes the event over its limit.
- For events with rounds, staff press **Qualify for next round**, and the team is asked for that round's fee.

## Security

- **Staff** log in with their password and a code sent to their email, and are logged out after 12 hours. So email must be working before anyone can log in as staff.
- **Passes** are signed. A scanned QR code is accepted only with a valid signature. If staff type a Yuktaha ID instead, they must check the person's college ID, and it is recorded.
- **Records:** exports, payments, role changes, event edits, removed teams and typed check-ins are kept with who did them and when. Admins can read the last 200 at `/api/staff/audit`.
- **Databases** need passwords, have no route to the internet, and cannot be reached from the web container. The passwords in `.env` are set when the databases are first created; changing the MongoDB one there later does not change it in the database.
- **Known limits:** phone numbers are not checked, so a team could sign up with someone else's number and claim their portal payment. Signing up reveals whether an email or phone already has an account. A large attack from many addresses needs a service such as Cloudflare in front.

## Updating a running site

`git pull && docker compose up -d --build` replaces every API copy at once, so visitors may see a few seconds of errors. Do it at a quiet time, never while registration is opening. The event list keeps working from nginx's memory while the API restarts, as long as `web` itself has not changed.
