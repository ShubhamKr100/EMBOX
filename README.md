# EMBOX
Full-stack email scheduler built for the ReachInbox hiring assignment.

## Overview

I built EMBOX to schedule outreach without losing track of what is waiting, sent, or held back by sending limits. A signed-in user can upload a CSV or TXT lead list, choose an Ethereal sender, schedule a campaign, and search its Scheduled and Sent results. PostgreSQL keeps the schedule, while Redis and BullMQ coordinate delivery and rate limits.

## Local setup

Prerequisites: Node.js 22.18 or newer, npm, Docker Desktop with Compose, a Google OAuth web client, and at least one Ethereal test mailbox. Run these commands in PowerShell from a fresh clone's project root:

```powershell
npm.cmd install
Copy-Item .env.example .env
notepad .env
docker compose up -d --wait
npm.cmd run migrate
npm.cmd run build
```

Fill in `.env` before starting Docker or migrations. In particular, set `POSTGRES_PASSWORD` and use the same password in `DATABASE_URL` (URL-encode special characters in the URL). Replace the example OAuth and sender values with your own; do not commit credentials. For the full signed-in dashboard, configure the Google values below.

Start the two long-running processes in **separate PowerShell terminals**, both at the project root:

```powershell
npm.cmd run api
```

```powershell
npm.cmd run worker
```

Open **http://localhost:3000/**. The API serves the built frontend, so `npm.cmd run web` is not needed for normal local use. If you edit frontend code, rerun `npm.cmd run build` and refresh the page; restart the API after changing its environment. Stop the processes with Ctrl+C. `docker compose down` stops the local services without removing their named volumes.

## Configuration

The following names are used by the app or local Compose setup. Secret examples below are placeholders, not usable credentials.

| Variable | What I set it to |
| --- | --- |
| `POSTGRES_PASSWORD`, `DATABASE_URL` | Local PostgreSQL password and connection URL for database `reach`. |
| `REDIS_HOST`, `REDIS_PORT` | Redis address; the local defaults are `127.0.0.1` and `6379`. |
| `APP_ORIGIN` | Browser-facing origin, such as `http://localhost:3000` locally or `https://<host>` when hosted. |
| `SESSION_SECRET` | A private random string of at least 32 characters. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Credentials for a Google OAuth web application. |
| `SENDER_ACCOUNTS` | JSON map of sender IDs to Ethereal `user` and `pass` values; see below. |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | Credentials for the Slack app with Incoming Webhooks enabled. |
| `SLACK_ENCRYPTION_KEY` | A separate, stable random key for stored Slack webhook encryption. |
| `ADMIN_EMAILS` | Comma-separated Google email addresses allowed to view BullMQ queues. |
| `ELASTICSEARCH_URL`, `ELASTICSEARCH_INDEX` | Search service URL (locally `http://127.0.0.1:9200`) and index name (`reach-emails` by default). Leave the URL unset to disable indexing. |
| `WORKER_CONCURRENCY` | BullMQ worker concurrency; default `4`. |
| `MIN_SEND_DELAY_MS` | Minimum spacing for a sender; default `1000`. |
| `MAX_EMAILS_PER_HOUR_PER_SENDER` | Shared sender cap per fixed UTC hour; default `100`. |

Register `APP_ORIGIN/auth/google/callback` as the Google redirect URI. For local use this is `http://localhost:3000/auth/google/callback`; hosted use needs the hosted origin. Register `APP_ORIGIN/auth/slack/callback` with Slack. For Slack, use an HTTPS browser-facing origin and an HTTPS callback, even if a reverse proxy forwards to the local API. Connecting Slack selects the incoming-webhook destination; Disconnect removes the stored connection. Keep `SESSION_SECRET` and `SLACK_ENCRYPTION_KEY` different.

Create Ethereal mailboxes at https://ethereal.email/create. The IDs in `SENDER_ACCOUNTS` are the dropdown values and are stored with each scheduled email. For example, replace every placeholder here with your own mailbox values:

```dotenv
SENDER_ACCOUNTS='{"primary":{"user":"<first>@ethereal.email","pass":"<first-password>"},"secondary":{"user":"<second>@ethereal.email","pass":"<second-password>"}}'
```

Both the API and worker must start with the same sender map. Delivery uses Ethereal SMTP with required STARTTLS; it captures test messages rather than delivering them to real recipients. The local Compose file starts PostgreSQL, Redis, and a single-node Elasticsearch instance on loopback. Search can fall back to PostgreSQL if Elasticsearch is unavailable.

## How it works

The dashboard sends an authenticated `POST /emails/bulk` request with sender ID, leads, message, start time, delay, and optional hourly limit. The browser converts its local start time to UTC once; the API validates the request and inserts the campaign's email rows in one PostgreSQL transaction. The single-email `POST /emails` route also accepts an `Idempotency-Key`: repeating the same key and payload returns the existing row, while changing the payload with that key returns 409. A 202 means the schedule was saved, not that SMTP accepted the message.

The worker scans scheduled rows at startup and every two seconds, then puts delayed jobs in the `reach-emails` BullMQ queue. Each job is keyed by its email UUID. This scan reconstructs missing queue jobs after a restart or Redis interruption; PostgreSQL remains the schedule of record. A database-clock check and atomic claim prevent an early or duplicate queue job from sending the same scheduled row twice.

`WORKER_CONCURRENCY` controls how many jobs a worker can process at once. Before SMTP, a Redis Lua operation admits jobs against one shared bucket for the actual sender mailbox and a campaign bucket. It enforces `MIN_SEND_DELAY_MS`, the fixed-UTC-hour `MAX_EMAILS_PER_HOUR_PER_SENDER`, and any stricter campaign spacing or hourly cap. A campaign cannot raise the server-wide sender cap. If admission is too early or a cap is reached, the worker updates `scheduled_at` and moves the job back to delayed without claiming an SMTP attempt. If 1,000 jobs become due together, they do not all send together: workers admit only the jobs allowed by the shared and campaign limits, then defer the others. Exact order is not guaranteed across concurrent workers.

On a capped deferral, the worker inserts a Slack alert only when that owner has a connection. The `(owner, sender, hour)` record is unique, so repeated deferrals in the same hour produce one alert record. A separate dispatcher posts the webhook and records sent, failed, or disconnected status. It does not automatically repeat an uncertain webhook call.

The API backfills existing email IDs into Elasticsearch when it starts and processes pending PostgreSQL changes, including worker status transitions. Search is scoped to the signed-in owner and the Scheduled or Sent tab; it can match subject, body, sender, or a full recipient address. `GET /emails` reports `X-Search-Backend: elasticsearch` when the index serves the response and `postgresql` when the fallback does. The UI also has paginated results.

SMTP and PostgreSQL cannot commit as one transaction. A confirmed SMTP response becomes Sent; an explicit SMTP rejection becomes Failed. An ambiguous transport error becomes Review, and a claim stuck in Sending for more than two minutes is also moved to Review. These rows are not automatically resent, because SMTP may have accepted the message before the process failed. The UUID-based Message-ID can be checked in Ethereal before deciding what to do.

## Assignment coverage and verification

The checks below describe what is in the repository and what I can substantiate from this checkout. A test script being present is not the same as a recorded live pass.

| Requirement | Implementation and verification status |
| --- | --- |
| Google login | OAuth routes and session-backed dashboard are implemented. The `test:phase2` script uses fixture identities; real Google consent/login is **not verified here**. |
| CSV/TXT upload and Scheduled/Sent | The frontend parses valid unique addresses and shows both tabs. Frontend layout and states were browser-checked with mocked responses; an authenticated end-to-end campaign is **not verified here**. |
| Multiple Ethereal senders | The authenticated `/senders` endpoint exposes configured IDs; scheduling stores the selected ID and the worker selects its matching SMTP account. Delivery from both real mailboxes is **not verified here**. |
| Restart recovery | `npm.cmd run smoke -- --record-only` checks recovery and one recorded transport call without SMTP. `npm.cmd run smoke` can exercise Ethereal, but a live Ethereal restart demonstration is **not recorded here**. Run smoke checks against dedicated PostgreSQL/Redis services with no other workers. |
| Limits and burst | The `test:phase2` script is written to defer 1,000 due jobs with two workers, zero SMTP claims, and one deduplicated failed alert fixture. This run is **not recorded here**. `npm.cmd test` passed the credential-encryption test in this checkout; its live Redis admission test was skipped because `LIVE_REDIS` was not enabled. |
| Slack connect/disconnect and alerts | OAuth, encrypted webhook storage, disconnect, and alert dispatch are implemented. The fixture-based `test:phase2` script covers connection and access checks. Real Slack consent and a live delivered alert are **not verified here**. |
| BullMQ dashboard | `/admin/queues/` is restricted to `ADMIN_EMAILS`; `test:phase2` checks anonymous, ordinary, and admin access with fixture sessions. A live admin-browser check is **not recorded here**. |
| Elasticsearch | Index backfill, pending-change sync, owner-scoped search, and PostgreSQL fallback are implemented. `scripts/search-live.mjs` checks backfill and signed-in searches on a local index; a passing run is **not recorded here**. |

I have not included the proposed “7 leads, 3 sent, 4 deferred, 1 Slack alert” example as a result, because this checkout does not contain evidence of that live run.

## Demo and trade-offs

For a reviewer walkthrough, I would sign in at the hosted app, choose an Ethereal sender, upload a small lead list, and schedule one email a little ahead of the current time. I would show the delayed job in `/admin/queues/` from an authorized account, restart the worker, then show the Sent row and its matching Message-ID in Ethereal. I would search for the recipient or subject on the dashboard, and separately trigger a sender cap with Slack connected to show the actual alert. A live demo should show observed results rather than assuming these steps passed.

- Hosted app: `<add hosted app URL>`
- Demo video: `<add video URL>`

The main trade-off is avoiding duplicate mail when SMTP acceptance is uncertain: Review needs manual inspection instead of automatic retries. Hourly limits use fixed UTC hours, not rolling 60-minute windows, and concurrent workers do not promise strict FIFO order. PostgreSQL is authoritative for schedules; BullMQ provides execution timing, while Elasticsearch improves search but is optional because the API has a PostgreSQL fallback.

