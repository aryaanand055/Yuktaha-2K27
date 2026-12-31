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

**Before the domain works,** leave `SITE_URL=http://localhost:8080` and open that address on the machine itself. Emails, including login codes, appear in `docker compose logs worker`.

**When yuktaha.psgitech.ac.in is active:**

1. Point the reverse proxy, which holds the certificate, at port 8080.
2. Set `SITE_URL=https://yuktaha.psgitech.ac.in` and `SMTP_URL` in `.env`, then run `docker compose up -d`. Logins and forms are refused from any other address.

If the reverse proxy runs on the same machine, `.env` is already right. If it runs on another machine, set `WEB_PORT=8080`, put the proxy's address in `TRUSTED_PROXY`, and use the firewall to let only the proxy reach port 8080. Docker Desktop on Windows or Mac may hide the proxy's own address, in which case keep `TRUSTED_PROXY=172.30.27.1`. To check, open the site from two devices and run `docker compose logs web`: each line should start with a different visitor's address, not the proxy's.

The proxy must replace the `X-Forwarded-For` header with the visitor's address (in nginx: `proxy_set_header X-Forwarded-For $remote_addr;`). If it does not, everyone shares one set of rate limits and sign-ups get blocked.

**More capacity:** `docker compose up -d --scale api=6 --no-recreate`. nginx finds new copies within five seconds. One copy per CPU core is a good ceiling. To spread over several machines, run MongoDB and Redis on one of them and point `MONGO_URL` and `REDIS_URL` at it.

**Backups:** a copy of the database is saved in `backups/` every 15 minutes. Every copy is kept for 2 days, then one a day for 14 days. If copies stop, `docker compose ps` shows `backup` as unhealthy. The copies contain participants' details, so never commit or share them. Copy them to a second machine as well, or a disk failure takes everything. To restore one:

```sh
docker compose stop api worker
docker compose exec -T mongo sh -c 'mongorestore --archive --gzip --drop --nsInclude "yuktaha2k27.*" -u root -p "$MONGO_INITDB_ROOT_PASSWORD"' < backups/yuktaha-DATE.gz
docker compose start api worker
```

## Before registration opens

1. Set the dates and remove the line-up note in `web/src/season.js`. Fill in `starts` and `ends` too: they let Google show Yuktaha as an event.
2. Check the events. `api/seed/events.json` is last season's line-up. The seed script only adds events that are missing, so edit the file before the first run.
3. Set `EMS_EVENT_ID` to this season's event on the PSG payment portal.
4. As an admin, open **Admin, Portal IDs**, paste the portal's event list and match each paid round to its ID. Then open each event under **Events and staff**, set its times and contacts, and open registration. An event with a missing ID cannot be opened, two events cannot share an ID, and an ID cannot change once money has come in under it.
5. Open **Admin, Checks** and press **Send me every email as a test**. Everything on that page should say Yes.
5. Add coordinators under **Staff**. Each sees only their own events.

## How registration works

- Seats are counted in people. They are taken in one database step when a team registers, so an event cannot be oversold.
- Every member the leader adds gets an email. They must log in with that address and approve before they can check in. The leader can swap a member until that member approves. Someone who declines frees their place for the leader to fill.
- The leader can pay as soon as the team exists. For a fee per person, the number of people is fixed once they pay.
- An unpaid team keeps its seats for `SEAT_HOLD_HOURS`. If the portal is down, nobody is released.
- For events with rounds, staff press **Qualify for next round**, and the team is asked for that round's fee.

## How payments are kept safe

A team is marked as paid only when the PSG portal itself says so, or when an admin records a payment by hand. These all just decide when to ask the portal:

| When | What happens |
| --- | --- |
| The leader comes back from the payment page | Checks at once, then after 1, 3, 6 and 10 minutes |
| The portal calls the webhook | Checks at once, and tries again for about 15 minutes. Off until `EMS_WEBHOOK_SECRET` is set, see `docs/payment-webhook.md` |
| Every 15 minutes | Checks every unpaid team |
| Every hour | Checks teams released or cancelled in the last 14 days |
| Every day | Checks that accepted payments have not been reversed |

- **No duplicates:** the database allows one payment per team and round, one team per portal payment, and one use of each receipt number typed by an admin.
- **Amounts:** the portal's check does not say how much was paid. Its Excel report does, so import that under **Admin, Payments** now and then. It finds teams that paid too little, paid twice, or paid without registering.
- Anything the site cannot settle appears under **Admin, Problems** until an admin closes it with a note.
- **Paid for another event by mistake:** the team gets its place in the event it paid for, sees that in **My pass** and is emailed. An admin can then use **Change event** on the team to move it to an event with the same price. The money stays under the event it was paid for in every report, as in the portal's ledger, and the payments spreadsheet also shows which event the team is in now, the portal receipt and who changed it. If that cannot be done safely, for example because the event is full or the portal gives another name, it is listed under Problems.
- **Paid without registering:** listed under Problems. An admin can use the payment for the team that is waiting, register the person where they paid, or email them to finish registering.

## What replaced last season's scripts

| Last season's script | Now |
|---|---|
| Marking people paid from transactions, re-checking everyone with the portal | Automatic, every 15 minutes |
| Mismatch, duplicate, team size and seat count scripts | **Admin, Checks** |
| Fixing payments made for the wrong event, adding missing participants | **Admin, Problems** |
| Comparing the portal's Excel report, revenue totals, paid lists | **Admin, Payments** and **Overview** |
| Matching events to portal payment IDs | **Admin, Portal IDs** |
| College-wise paid counts | **Admin, Colleges**, which can merge different spellings |
| Looking up what one person has paid for | **Admin, People** |
| Marking qualified hackathon teams from a list | The event's page, **Results of a round** |
| Creating coordinator logins | **Events and staff**. Everyone uses their own account and password |
| Turning typed times into real ones | Event settings use a date and time box. People are warned when two events clash |
| Testing each email | **Admin, Checks** |
| Backups and broken ID counters | Backups every 15 minutes. IDs come from one counter that cannot go backwards |

Scripts that reset every role or every payment were left out on purpose. A new season starts with an empty database.

## Events with several rounds

An event can have up to 5 rounds, each with its own fee, portal ID, time and venue. Add them under **Event settings**. After a round, open **Results of a round** on the event's page: paste the teams that go on, then email the ones that do not. Teams see where they are in **My pass**. Check-in starts afresh each round, and the spreadsheet keeps who came to earlier ones. A team moved on by mistake can be moved back until it pays or checks in.

## When something goes wrong

Errors on the server, in background jobs and in people's browsers are recorded under **Admin, Errors**, without personal details. Close each one with its cause and its fix. Once the site is live, every problem and fix is also written up in [`docs/problem-log.md`](docs/problem-log.md).

## Speed and search engines

- A small server (`pages`, from `web/src/server.jsx`) draws the home page, the event list and every event page, so search engines, WhatsApp previews and slow phones get the full page at once. nginx keeps each one for 5 seconds. If `pages` stops, browsers draw the pages themselves.
- Titles, descriptions and preview tags are in `web/src/head.js`. The preview picture is `web/public/share.png` (1200 x 630). Replace it and `apple-touch-icon.png` (180 x 180) when the logo is ready.
- `/sitemap.xml` and `/robots.txt` are made from the event list. Account, staff and admin pages are kept out of search results.
- Addresses from the 2K26 site are sent to the matching new page. The list is `$moved` in `web/nginx.conf`.
- Once the domain is live, add the site to Google Search Console and submit `/sitemap.xml`. Turn on HTTP/2 in the HTTPS proxy so files load side by side.

## Security

- **Staff** log in with their password and a code sent to their email, and are logged out after 12 hours. So email must be working before anyone can log in as staff.
- **Passes** are signed. A scanned QR code is accepted only with a valid signature. If staff type a Yuktaha ID instead, they must check the person's college ID, and it is recorded.
- **Records:** exports, payments, role changes, event edits, removed teams and typed check-ins are kept with who did them and when. Admins can search them under **Admin, Activity**.
- **Databases** need passwords, have no route to the internet, and cannot be reached from the web container. The passwords in `.env` are set when the databases are first created; changing the MongoDB one there later does not change it in the database.
- **Known limits:** phone numbers are not checked, so a team could sign up with someone else's number and claim their portal payment. Signing up reveals whether an email or phone already has an account. A large attack from many addresses needs a service such as Cloudflare in front.

## Updating a running site

`git pull && docker compose up -d --build` replaces every API copy at once, so visitors may see a few seconds of errors. Do it at a quiet time, never while registration is opening. The event list keeps working from nginx's memory while the API restarts, as long as `web` itself has not changed.
