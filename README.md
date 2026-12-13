# EMBOX

EMBOX is a full-stack email scheduler built for the ReachInbox hiring assignment. It lets a signed-in user upload a
CSV or TXT list of leads, choose a test sender, write a message, schedule a campaign, and follow each message in the
**Scheduled** or **Sent** view. It also applies sender and campaign limits, sends Slack alerts when a limit defers a
message, and provides search over the activity list.

> [!TIP]
> **[Watch the EMBOX demo video (3 min 30 sec)](https://drive.google.com/file/d/1FtwApi4EaSl-2H3Oo9HQ4tZzCD0S1TnA/view?usp=drive_link)**<br>
> See email scheduling, worker restart recovery, and a live Slack alert.

This README starts with the local setup so a reviewer can run the project before reading about its internals.

## Run EMBOX on Windows

### 1. Get the repository

If this GitHub repository is private, ask the repository owner to grant your GitHub account access first. Then clone it
with Git and change into the project folder:

```powershell
git clone https://github.com/ShubhamKr100/EMBOX.git
cd EMBOX
```

### 2. Install prerequisites

Install these tools before continuing:

- Node.js **22.18 or newer**. The root `package.json` declares `node >=22.18`.
- npm, included with Node.js.
- Docker Desktop with Docker Compose, with the Docker engine running.
- A Google OAuth Web application client for sign-in.
- At least one Ethereal test mailbox for SMTP.

### 3. Install dependencies and configure credentials

Run these commands from the repository root. Configure `.env` before starting the API or worker:

```powershell
npm.cmd ci
Copy-Item .env.example .env
notepad .env
```

Use the account setup section below while editing `.env`. At minimum, replace `POSTGRES_PASSWORD`, put the same
password in `DATABASE_URL` (URL-encode special characters), set a `SESSION_SECRET` with at least 32 characters, and
provide your Google and Ethereal values. Keep `.env` local; it is ignored by Git.

### 4. Start the local services

Start PostgreSQL, Redis, and Elasticsearch with the repository's local Compose file:

```powershell
docker compose up -d --wait
docker compose ps
```

The `docker compose ps` output should show `postgres`, `redis`, and `elasticsearch` as healthy. The local Compose file
binds them to loopback only: PostgreSQL on `127.0.0.1:5432`, Redis on `127.0.0.1:6379`, and Elasticsearch on
`127.0.0.1:9200`.

### 5. Run migrations and build the app

```powershell
npm.cmd run migrate
npm.cmd run build
```

Run migrations after PostgreSQL is healthy and build before starting the API. The build compiles TypeScript and builds
the React frontend into `apps/web/dist`.

### 6. Start the API and worker

Open two PowerShell terminals. In each terminal, change to the project folder and run one command.

**Terminal 1 — API:**

```powershell
npm.cmd run api
```

**Terminal 2 — worker:**

```powershell
npm.cmd run worker
```

Open [http://localhost:3000](http://localhost:3000). The Express API serves the built React app, so `npm.cmd run web`
is not needed for the normal flow.

For frontend-only development, keep the API running and use `npm.cmd run web` in another terminal. Vite serves the
editable frontend and proxies API paths to `http://127.0.0.1:3000`. Run `npm.cmd run build` again when you want the API
to serve the newest built frontend.

### Stop and restart

Stop the API and worker with `Ctrl+C` in their terminals. Stop the containers without deleting their data with:

```powershell
docker compose stop
```

Restart them later with `docker compose start`, then run `npm.cmd run api` and `npm.cmd run worker` again. You can also
use `docker compose down`; it removes the containers but keeps the named volumes. Do **not** use `docker compose down -v`
unless you intentionally want to delete the local PostgreSQL, Redis, and Elasticsearch data.

## Connect your own accounts

All credentials below must be created by the person running EMBOX. The repository contains placeholders only.

### Local environment values

| Variable | Local value or purpose |
| --- | --- |
| `APP_ORIGIN` | Set to `http://localhost:3000`. It determines OAuth callback URLs and session cookie behavior. |
| `POSTGRES_PASSWORD` | Password for the local `reach` PostgreSQL database. |
| `DATABASE_URL` | `postgresql://reach:<url-encoded-password>@127.0.0.1:5432/reach`. |
| `REDIS_HOST`, `REDIS_PORT` | `127.0.0.1` and `6379`. |
| `ELASTICSEARCH_URL`, `ELASTICSEARCH_INDEX` | `http://127.0.0.1:9200` and `reach-emails`. |
| `SESSION_SECRET` | A private random value of at least 32 characters. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Your Google OAuth Web application credentials. |
| `SENDER_ACCOUNTS` | JSON map of sender IDs to Ethereal `user` and `pass` values. |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | Your Slack app credentials. |
| `SLACK_ENCRYPTION_KEY` | A separate stable random key used to encrypt stored Slack webhooks. |
| `ADMIN_EMAILS` | Comma-separated Google email addresses allowed to open BullMQ queues. |
| `WORKER_CONCURRENCY` | Worker concurrency; the default is `4`. |
| `MIN_SEND_DELAY_MS` | Minimum sender spacing; the default is `1000`. |
| `MAX_EMAILS_PER_HOUR_PER_SENDER` | Shared sender cap per fixed UTC hour; the default is `100`. |

### Google login

1. In Google Cloud, create an OAuth client of type **Web application**.
2. Add this authorized redirect URI exactly: `http://localhost:3000/auth/google/callback`.
3. If the Google project is in testing mode, add the Google account you will use as a test user.
4. Put the generated client ID and client secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
5. Set `SESSION_SECRET` to your own random value. Do not reuse `SLACK_ENCRYPTION_KEY`.

The app starts Google login at `/auth/google` and receives the callback at `/auth/google/callback`.

### Ethereal test SMTP

Create one or more test accounts at [ethereal.email/create](https://ethereal.email/create). Use the generated login
values in `.env` like this, replacing every placeholder with your own values:

```dotenv
SENDER_ACCOUNTS='{"primary":{"user":"<primary-user>@ethereal.email","pass":"<primary-password>"},"secondary":{"user":"<secondary-user>@ethereal.email","pass":"<secondary-password>"}}'
```

`primary` and `secondary` are the sender IDs shown in the app. The API and worker must use the same JSON map. EMBOX
uses Ethereal SMTP on port 587 with STARTTLS. It captures test messages instead of delivering mail to real recipients.
Open the message's preview link from the Ethereal mailbox page after the worker sends it.

### Slack alerts over HTTPS

Slack OAuth is intended for an HTTPS browser-facing origin. For a local HTTPS setup, use your own HTTPS tunnel or
reverse proxy and make the values and callbacks agree. Do not mix `localhost` in `APP_ORIGIN` with an HTTPS callback.

1. Create a Slack app for the workspace.
2. Enable **Incoming Webhooks**.
3. Configure the app's OAuth scope to include `incoming-webhook`.
4. Register the HTTPS URL ending in `/auth/slack/callback` as the app's redirect URL.
5. Set `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, and a separate random `SLACK_ENCRYPTION_KEY` in `.env`.
6. For this flow, set `APP_ORIGIN` to the same HTTPS origin used in the browser. Google must also use that origin,
   with its matching `/auth/google/callback` redirect URI.

After signing in with Google, click **Connect Slack** in EMBOX, approve the app, and choose the channel for the
incoming webhook. To confirm an alert, create a campaign that reaches a sender or campaign hourly limit and wait for
the worker to defer a message. The app records one alert per owner, sender, and UTC hour, then dispatches it to Slack.

### Admin queue dashboard

Set `ADMIN_EMAILS` to the Google email address used for sign-in:

```dotenv
ADMIN_EMAILS=<your-google-email@example.com>
```

After login, open [http://localhost:3000/admin/queues/](http://localhost:3000/admin/queues/). The dashboard is
BullMQ's read-only view of the `reach-emails` queue and is restricted to those admin addresses.

### Elasticsearch search

The local Compose service is a single-node Elasticsearch instance on `127.0.0.1:9200`. Keep
`ELASTICSEARCH_URL=http://127.0.0.1:9200` and `ELASTICSEARCH_INDEX=reach-emails` to enable it. The API creates the
index, backfills existing email rows, and consumes pending changes in the background.

To verify the backend, search from the signed-in dashboard and inspect the response to `GET /emails` in browser
developer tools. The API sets `X-Search-Backend: elasticsearch` when Elasticsearch serves the result and
`X-Search-Backend: postgresql` when it falls back. If `ELASTICSEARCH_URL` is empty, search uses PostgreSQL fallback.

## Troubleshooting

### Docker engine unavailable

If `docker compose up` says it cannot connect to the Docker daemon, start Docker Desktop, wait for the engine to show
running, and retry. Check with `docker info`.

### Port 3000 already in use

The API listens on port 3000. Stop the process using that port, or use a different `PORT` while starting the API and
update `APP_ORIGIN` plus the Google redirect URI to match. The frontend Vite proxy also points at port 3000 by default,
so changing it requires updating `apps/web/vite.config.ts`.

### Google `redirect_uri_mismatch`

The registered URI must exactly match `APP_ORIGIN/auth/google/callback`, including scheme, host, port, and path. For
the normal local setup it is exactly `http://localhost:3000/auth/google/callback`. Restart the API after changing `.env`.

### Slack callback errors

Make sure the Slack redirect URL, `APP_ORIGIN`, and the browser's origin all use the same HTTPS host. A callback that
starts on `localhost` and returns to an HTTPS tunnel will fail session or state checks. Confirm Incoming Webhooks and
the `incoming-webhook` scope are enabled, then reconnect Slack.

## Architecture

```mermaid
flowchart LR
  R[React dashboard] -->|OAuth and schedules| A[Express API]
  A --> P[(PostgreSQL)]
  A --> E[(Elasticsearch search)]
  A --> Q[BullMQ delayed jobs]
  Q -->|Redis| Rds[(Redis AOF)]
  Rds --> W[Worker]
  W --> P
  W --> S[Ethereal SMTP]
  W --> L[Slack webhook alerts]
```

The React dashboard is built with Vite and served by Express in the normal run mode. Express owns OAuth, sessions,
validation, scheduling, the email list API, static React files, and the admin BullMQ dashboard. PostgreSQL is the
source of truth for accounts, sessions, OAuth state, schedules, statuses, and alert records. Redis holds BullMQ's
delayed-job state and the atomic sender/campaign rate-limit buckets. The worker reads due rows, applies the limits,
and sends through Ethereal SMTP. Elasticsearch improves owner-scoped search; PostgreSQL remains the fallback when
Elasticsearch is unavailable. Slack OAuth stores an encrypted incoming-webhook destination, and the worker's alert
dispatcher posts a deduplicated alert when a message is deferred by a limit.

### Technologies

| Technology | What it does in EMBOX | Why it is used |
| --- | --- | --- |
| React | Renders sign-in, campaign composition, file upload, activity tabs, and search. | Gives the reviewer a small interactive dashboard. |
| TypeScript | Types the API, worker, shared database, limit, search, and frontend code. | Catches mistakes across the full-stack codebase. |
| Express | Serves the API, OAuth routes, sessions, static React files, and BullMQ dashboard. | Keeps the HTTP surface simple and in one Node process. |
| PostgreSQL | Stores users' sessions, OAuth state, email schedules, statuses, campaigns, and Slack connections. | Provides durable transactional state and the schedule of record. |
| Redis | Stores BullMQ state and atomic rate-limit buckets. | Provides fast shared coordination across worker processes. |
| BullMQ | Represents each scheduled email as a delayed `reach-emails` job. | Handles delivery timing and job recovery around Redis. |
| Elasticsearch | Indexes email content and status for owner-scoped search. | Makes search faster while allowing PostgreSQL fallback. |
| Ethereal SMTP | Accepts test messages over STARTTLS and provides previews. | Lets reviewers verify delivery without sending real outreach. |
| Google OAuth | Signs users in and supplies the account identity. | Avoids storing application passwords. |
| Slack OAuth | Lets an authenticated user connect an incoming webhook and channel. | Reports rate-limit deferrals in the user's workspace. |
| Docker Compose | Runs PostgreSQL, Redis, and Elasticsearch locally. | Gives the reviewer repeatable local dependencies with named volumes. |

### One email's path through the system

1. The browser reads a CSV or TXT file, splits on line breaks, commas, or semicolons, removes duplicates, and keeps
   valid email addresses.
2. The signed-in user selects a sender, subject, body, start time, delay, and optional campaign hourly limit. The
   browser converts the local start time to UTC and sends `POST /emails/bulk`.
3. The API validates the request and inserts the campaign's email rows in one PostgreSQL transaction. The UI shows
   the rows in **Scheduled**.
4. The worker scans scheduled rows at startup and every two seconds. It adds a delayed BullMQ job for each row using
   the email UUID as `jobId`. Scheduling uses delayed jobs; it does not use cron.
5. Before SMTP, Redis atomically checks the actual sender mailbox and campaign bucket. It applies the configured
   minimum delay, shared sender hourly cap, and any stricter campaign delay or cap.
6. If a job is too early or a cap is reached, the worker updates `scheduled_at`, moves the job to its next allowed
   time, and sends no SMTP request. A capped job waits for the next UTC hour. A Slack alert is inserted only when the
   user has Slack connected, and the unique owner/sender/hour record prevents duplicate alerts.
7. If 1,000 jobs become due together, they do not all send at once. The worker admits only the number allowed by the
   sender and campaign limits and defers the rest into later windows. Exact order is not guaranteed across concurrent
   workers.
8. Once admitted, the worker atomically claims the row as `sending`, sends it through Ethereal, and changes it to
   `sent` with a UUID-based Message-ID. An explicit SMTP rejection becomes `failed`.
9. If the SMTP result is ambiguous, the row becomes `review` rather than being retried automatically, because SMTP
   may already have accepted the message. A `sending` claim older than two minutes also becomes `review`.

On restart, PostgreSQL remains authoritative. The worker's reconciliation sweep reconstructs missing delayed jobs and
avoids duplicate claims with a database-clock check and an atomic status update. `WORKER_CONCURRENCY` controls how
many jobs one worker processes at once.

## Try it and verify it

After the API and worker are running:

1. Sign in with Google.
2. Create a file named `sample-leads.txt` containing one test address, for example `reviewer@example.test`.
3. Upload it, choose `primary`, use subject `EMBOX first run`, and write `This is an EMBOX delivery test.`
4. Leave the start time at about two minutes from now, or set it manually to two minutes ahead. Leave delay at `1`
   second and hourly limit at `100`.
5. Click **Schedule campaign**. The row should first appear in **Scheduled**.
6. Open `/admin/queues/` as an address in `ADMIN_EMAILS` to see the delayed `reach-emails` job.
7. Stop and restart only the worker with `Ctrl+C` and `npm.cmd run worker`. The worker should reconstruct the job and
   deliver it once.
8. Confirm the row in **Sent** and open its Ethereal preview. The API stores the Message-ID on the row.

## Demo and trade-offs

### Reviewer walkthrough

Run the local setup, sign in with Google, upload a small CSV or TXT lead list, and schedule a test message for about
two minutes ahead. Confirm that it first appears in **Scheduled**, inspect the delayed `reach-emails` job at
`/admin/queues/` if your account is in `ADMIN_EMAILS`, restart the worker, and then confirm the message appears in
**Sent** with its Ethereal preview. Search for the recipient or subject in the activity list and, if Slack is configured,
connect a channel and verify a rate-limit alert. These are the behaviors documented and implemented in this checkout;
no live hosted app URL is included because none has been verified here.

The main trade-off is avoiding duplicate mail when SMTP acceptance is uncertain: an ambiguous transport result becomes
`Review` and needs manual inspection instead of an automatic retry. Hourly limits use fixed UTC hours, not rolling
60-minute windows, and concurrent workers do not promise strict FIFO order. PostgreSQL is authoritative for schedules;
BullMQ provides execution timing, while Elasticsearch improves search but is optional because the API has a PostgreSQL
fallback.

## Assignment coverage and trade-offs

The following status is based on the code and tests present in this checkout. A test script is not treated as a live
provider test unless its result was recorded.

| Area | Implementation and evidence |
| --- | --- |
| Google login | OAuth routes, session-backed login, callback validation, and dashboard identity are implemented. Real Google consent is not verified in this checkout. |
| CSV/TXT scheduling | The frontend parses `.csv` and `.txt` input, removes duplicates, validates addresses, and posts campaigns. An authenticated end-to-end campaign is not recorded here. |
| Multiple senders | `SENDER_ACCOUNTS` exposes configured sender IDs and the worker selects the matching Ethereal account. Delivery from two real mailboxes is not verified here. |
| Restart recovery | `npm.cmd run smoke -- --record-only` checks delayed-job recovery and one recorded transport call without SMTP. A live Ethereal restart demonstration is not recorded here. |
| Limits and burst behavior | `npm.cmd run test:phase2` is designed to defer 1,000 due jobs with two workers, make zero SMTP claims, and deduplicate a failed alert fixture. That live run is not recorded here. |
| Slack | OAuth, encrypted webhook storage, disconnect, and alert dispatch are implemented. The fixture test covers connection and access checks, but real Slack consent and a delivered alert are not verified here. The specific “7 leads, 3 sent, 4 deferred, 1 Slack alert” result is not supported by evidence in this checkout, so it is intentionally not claimed as a pass. |
| BullMQ dashboard | `/admin/queues/` is restricted to `ADMIN_EMAILS`; `npm.cmd run test:phase2` checks anonymous, ordinary, and admin access with fixtures. A live admin-browser check is not recorded here. |
| Elasticsearch | Startup backfill, pending-change sync, owner-scoped search, and PostgreSQL fallback are implemented. Run `node --env-file=.env scripts/search-live.mjs` for a live local-index check; a passing result is not recorded here. |
| SMTP outcomes | Confirmed acceptance becomes Sent, explicit rejection becomes Failed, and ambiguous transport results become Review. EMBOX does not automatically resend uncertain messages. |
| Trade-offs | PostgreSQL is the schedule of record; BullMQ provides execution timing; Elasticsearch is optional because PostgreSQL fallback exists. Hourly limits use fixed UTC hours, and concurrent workers do not promise strict FIFO order. |

### Repository test commands

From the project root, with the required local services and `.env` configured:

```powershell
npm.cmd test
npm.cmd run smoke -- --record-only
npm.cmd run smoke
npm.cmd run test:phase2
node --env-file=.env scripts/search-live.mjs
```

`npm.cmd test` runs the limits and credential-encryption tests; its live Redis admission test is skipped unless
`LIVE_REDIS` is enabled. The record-only smoke test avoids SMTP. The non-record-only smoke test uses Ethereal and
requires the worker, PostgreSQL, Redis, and real `SENDER_ACCOUNTS` values. The phase-two and search scripts also need
their dedicated migrated test services and credentials where applicable.

## What was verified for this README

The README commands and names were checked against the repository's root `package.json`, `compose.yaml`,
`.env.example`, migration script, API routes, worker, shared rate-limit/search code, and React frontend. In particular,
the local commands verified against the repo are `npm.cmd ci`, `Copy-Item .env.example .env`, `docker compose up -d --wait`,
`npm.cmd run migrate`, `npm.cmd run build`, `npm.cmd run api`, `npm.cmd run worker`, `npm.cmd run web`,
`docker compose stop`, and the test commands listed above.

The reviewer must provide their own private-repository access, Google client, Google test user if required, Ethereal
mailbox, Slack app and workspace, local secret values, and any HTTPS tunnel or hosted origin used for Slack. No real
credentials or hosted demo links are included here.
