# EMBOX Ubuntu VPS deployment

This production path leaves the existing `compose.yaml` and local npm workflow unchanged. Production publishes only
Caddy's HTTP/HTTPS ports; PostgreSQL, Redis, Elasticsearch, API, and worker stay on the private Compose network.

## Prerequisites and DNS

Use Ubuntu with Docker Engine and the Compose plugin. Point the domain host at the VPS before starting Caddy:

| Record | Name | Value |
| --- | --- | --- |
| A | `app.example.com` (replace with your host) | VPS public IPv4 |
| AAAA | same host, only if configured | VPS public IPv6 |

Allow inbound TCP 80 and 443 in the VPS/cloud firewall. Do not open 3000, 5432, 6379, or 9200. Caddy needs 80/443
reachable for automatic certificate issuance and renewal.

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
newgrp docker
git clone <your-repository-url> embox
cd embox
```

## Secrets

```bash
cp .env.production.example .env.production
chmod 600 .env.production
openssl rand -base64 36
openssl rand -base64 36
nano .env.production
```

Set `APP_DOMAIN` to the exact DNS host and `APP_ORIGIN` to `https://` plus that host. Set a strong unique
`POSTGRES_PASSWORD`, use the same value URL-encoded in `DATABASE_URL`, and set unique `SESSION_SECRET` and
`SLACK_ENCRYPTION_KEY` values (at least 32 characters). Fill in Google, Slack, and Ethereal values. Keep
`.env.production` only on the VPS; it is ignored by Git. Never put credentials in Compose files or documentation.

## Google and Slack callbacks

For `app.example.com`, configure these exact URLs:

* Google OAuth authorized redirect URI: `https://app.example.com/auth/google/callback`
* Slack OAuth redirect URL: `https://app.example.com/auth/slack/callback`

Use production provider credentials in `.env.production`. The Slack app must have Incoming Webhooks enabled. OAuth
state and sessions are stored in PostgreSQL, so keep the database volume and secrets stable across deployments.

## Deploy and update

Run from the repository root on the VPS. `--env-file` is required because Compose interpolation for the domain and
database password occurs before the container `env_file` is loaded.

```bash
docker compose --env-file .env.production -f compose.production.yaml config
docker compose --env-file .env.production -f compose.production.yaml build
docker compose --env-file .env.production -f compose.production.yaml up -d
docker compose --env-file .env.production -f compose.production.yaml ps
docker compose --env-file .env.production -f compose.production.yaml logs --tail=100 migrate api worker caddy
```

The `migrate` service waits for healthy PostgreSQL and exits successfully. API and worker are blocked until that exit,
so migrations run before either application process. Long-running services use `restart: unless-stopped`. Named
volumes preserve PostgreSQL, Redis AOF/job state, Elasticsearch data, and Caddy certificates across reboot. Update with:

```bash
git pull --ff-only
docker compose --env-file .env.production -f compose.production.yaml build
docker compose --env-file .env.production -f compose.production.yaml up -d
```

Do not use `down -v`: it removes persistent data volumes.

## VPS verification checklist

These checks require VPS access, real DNS, and real provider credentials; they are not claimed as completed in this
checkout.

1. **HTTPS/API:** open `https://app.example.com`, confirm the certificate is valid, and run
   `curl -fsS https://app.example.com/auth/me` (logged out should return JSON with `user: null`).
2. **Google login:** complete consent and confirm the dashboard loads; inspect API logs if the callback fails.
3. **SMTP delivery:** configure an Ethereal sender, schedule a near-future test email, confirm the row becomes Sent,
   and confirm the message and Message-ID in Ethereal.
4. **Delayed job after reboot:** schedule a test email several minutes ahead, reboot the VPS, wait for services to be
   healthy, then confirm the scheduled row remains and is delivered once after its due time. PostgreSQL is the schedule
   of record and the worker reconciliation sweep reconstructs BullMQ jobs after restart.
5. **Exposure:** from another host confirm only 80/443 are reachable. No production service other than Caddy has a
   host port mapping.

```bash
DC='docker compose --env-file .env.production -f compose.production.yaml'
$DC ps
$DC logs --tail=100 api worker caddy
$DC exec redis redis-cli info persistence
```

