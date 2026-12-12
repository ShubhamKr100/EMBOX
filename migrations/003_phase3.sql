ALTER TABLE emails ADD COLUMN IF NOT EXISTS campaign_id uuid;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS campaign_delay_ms integer NOT NULL DEFAULT 0 CHECK (campaign_delay_ms >= 0);
ALTER TABLE emails ADD COLUMN IF NOT EXISTS campaign_hourly_limit integer CHECK (campaign_hourly_limit IS NULL OR campaign_hourly_limit > 0);
CREATE INDEX IF NOT EXISTS emails_owner_scheduled_at ON emails(owner, scheduled_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS emails_owner_status ON emails(owner, status, scheduled_at DESC);
