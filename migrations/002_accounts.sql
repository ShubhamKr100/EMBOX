CREATE TABLE "session"(sid varchar PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
CREATE INDEX ON "session"(expire);
CREATE TABLE oauth_states(state text PRIMARY KEY, sid text NOT NULL, provider text NOT NULL, expires timestamptz NOT NULL);
CREATE TABLE slack_connections(owner text PRIMARY KEY, hook text NOT NULL);
ALTER TABLE emails ADD COLUMN owner text NOT NULL DEFAULT '';
ALTER TABLE emails DROP CONSTRAINT emails_request_key_key;
ALTER TABLE emails ADD UNIQUE(owner,request_key);
CREATE INDEX due_emails ON emails(scheduled_at,id) WHERE status='scheduled';
CREATE TABLE rate_alerts(
 owner text NOT NULL, sender text NOT NULL, hour bigint NOT NULL,
 status text NOT NULL DEFAULT 'pending', PRIMARY KEY(owner,sender,hour)
);
