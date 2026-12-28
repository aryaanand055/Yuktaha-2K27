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
cp .env.example .env      # fill it in
docker compose up -d --build
docker compose exec api node scripts/seed.js                      # adds the events, not open yet
docker compose exec api node scripts/make-admin.js you@example.com  # after signing up on the site
```

The site listens on port 8080 without HTTPS. Put the server that holds the certificate in front of it, set `WEB_PORT=127.0.0.1:8080`, and have it pass `X-Forwarded-For` with only the visitor's address. `SITE_URL` must be the exact public address, because logins and forms are refused from any other.

**More capacity:** `docker compose up -d --scale api=6 --no-recreate`. nginx finds new copies within five seconds. One copy per CPU core is a good ceiling. To spread over several machines, run MongoDB and Redis on one of them and point `MONGO_URL` and `REDIS_URL` at it.

**Backups:** `docker compose exec -T mongo mongodump --archive --gzip --db yuktaha2k27 > ~/yuktaha-$(date +%F).gz`. Keep these out of this repository, because they contain participants' details.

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

## Updating a running site

`git pull && docker compose up -d --build` replaces every API copy at once, so visitors may see a few seconds of errors. Do it at a quiet time, never while registration is opening. The event list keeps working from nginx's memory while the API restarts, as long as `web` itself has not changed.
