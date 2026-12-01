-- RSVP Atelier schema. Idempotent: safe to run repeatedly.
CREATE TABLE IF NOT EXISTS events (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mode                  text NOT NULL CHECK (mode IN ('demo','live')),
  owner_session         text NOT NULL,
  access_token          text NOT NULL,
  event_code            text NOT NULL,
  event_name            text NOT NULL,
  venue_capacity        integer NOT NULL CHECK (venue_capacity > 0),
  host_email            text NOT NULL,
  reminder_gap_minutes  integer NOT NULL CHECK (reminder_gap_minutes > 0),
  rsvp_window_minutes   integer NOT NULL CHECK (rsvp_window_minutes > 0 AND rsvp_window_minutes <= 120),
  status                text NOT NULL DEFAULT 'READY' CHECK (status IN ('READY','RUNNING','CLOSED')),
  clock_offset_ms       bigint NOT NULL DEFAULT 0,
  started_at            timestamptz,
  deadline_at           timestamptz,
  closed_at             timestamptz,
  source_filename       text,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_owner_idx ON events(owner_session);
CREATE INDEX IF NOT EXISTS events_status_idx ON events(status);

CREATE TABLE IF NOT EXISTS guests (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id              uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  roster_index          integer NOT NULL,
  guest_code            text NOT NULL,
  name                  text NOT NULL,
  email                 text NOT NULL,
  vip                   boolean NOT NULL,
  reply_token           text NOT NULL UNIQUE,
  state                 text NOT NULL DEFAULT 'NOT_INVITED'
                        CHECK (state IN ('NOT_INVITED','AWAITING_REPLY','AWAITING_CLARIFICATION','CONFIRMED','DECLINED','OPTED_OUT')),
  decline_reason        text,
  opted_out             boolean NOT NULL DEFAULT false,
  plus_ones             integer CHECK (plus_ones IS NULL OR plus_ones >= 0),
  dietary               jsonb NOT NULL DEFAULT '[]'::jsonb,
  invited_at            timestamptz,
  first_reply_at        timestamptz,
  last_reply_at         timestamptz,
  confirmed_at          timestamptz,
  reminders_sent        integer NOT NULL DEFAULT 0 CHECK (reminders_sent BETWEEN 0 AND 2),
  clarifications_sent   integer NOT NULL DEFAULT 0 CHECK (clarifications_sent BETWEEN 0 AND 1),
  UNIQUE (event_id, guest_code),
  UNIQUE (event_id, roster_index)
);
CREATE INDEX IF NOT EXISTS guests_email_idx ON guests(lower(email));

CREATE TABLE IF NOT EXISTS inbound_messages (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id              uuid REFERENCES events(id) ON DELETE CASCADE,
  guest_id              uuid REFERENCES guests(id) ON DELETE CASCADE,
  channel               text NOT NULL CHECK (channel IN ('simulated','resend','gmail')),
  provider_message_id   text NOT NULL,
  from_email            text NOT NULL,
  to_email              text,
  subject               text NOT NULL DEFAULT '',
  body_text             text NOT NULL DEFAULT '',
  received_at           timestamptz NOT NULL,
  status                text NOT NULL DEFAULT 'received'
                        CHECK (status IN ('received','processed','unmatched','late_ignored','ignored_terminal')),
  match_method          text,
  note                  text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, provider_message_id)
);
CREATE INDEX IF NOT EXISTS inbound_event_idx ON inbound_messages(event_id);

CREATE TABLE IF NOT EXISTS parsed_replies (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inbound_id            uuid NOT NULL UNIQUE REFERENCES inbound_messages(id) ON DELETE CASCADE,
  guest_id              uuid REFERENCES guests(id) ON DELETE CASCADE,
  source                text NOT NULL,
  result                jsonb NOT NULL,
  decision              text NOT NULL,
  ai_error              text,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id              uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  kind                  text NOT NULL CHECK (kind IN ('reminder','close','parse_reply')),
  run_at                timestamptz NOT NULL,
  priority              integer NOT NULL DEFAULT 5,
  status                text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','cancelled')),
  attempts              integer NOT NULL DEFAULT 0,
  last_error            text,
  idempotency_key       text NOT NULL UNIQUE,
  payload               jsonb NOT NULL DEFAULT '{}'::jsonb,
  locked_until          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS jobs_due_idx ON jobs(event_id, status, run_at);

CREATE TABLE IF NOT EXISTS outbox (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq                   bigserial NOT NULL,
  event_id              uuid REFERENCES events(id) ON DELETE CASCADE,
  guest_id              uuid REFERENCES guests(id) ON DELETE CASCADE,
  owner_session         text,
  kind                  text NOT NULL,
  channel               text NOT NULL CHECK (channel IN ('simulated','resend','gmail')),
  to_email              text NOT NULL,
  subject               text NOT NULL,
  body_text             text NOT NULL,
  idempotency_key       text NOT NULL UNIQUE,
  status                text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','simulated','failed','suppressed')),
  suppress_reason       text,
  provider_message_id   text,
  error                 text,
  attempts              integer NOT NULL DEFAULT 0,
  virtual_at            timestamptz NOT NULL,
  locked_until          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  sent_at               timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_event_idx ON outbox(event_id, status);

CREATE TABLE IF NOT EXISTS reports (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id              uuid NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE,
  subject               text NOT NULL,
  body_text             text NOT NULL,
  lines                 jsonb NOT NULL,
  total_headcount       integer NOT NULL,
  dietary               jsonb NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS upload_rejections (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_session         text NOT NULL,
  mode                  text NOT NULL,
  filename              text,
  event_code            text,
  host_email            text,
  errors                jsonb NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id                    bigserial PRIMARY KEY,
  event_id              uuid REFERENCES events(id) ON DELETE CASCADE,
  guest_id              uuid REFERENCES guests(id) ON DELETE CASCADE,
  actor                 text NOT NULL,
  action                text NOT NULL,
  detail                jsonb NOT NULL DEFAULT '{}'::jsonb,
  virtual_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_event_idx ON audit_logs(event_id, id);

-- 002: allow the Gmail channel on databases created before it existed.
ALTER TABLE outbox DROP CONSTRAINT IF EXISTS outbox_channel_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_channel_check CHECK (channel IN ('simulated','resend','gmail'));
ALTER TABLE inbound_messages DROP CONSTRAINT IF EXISTS inbound_messages_channel_check;
ALTER TABLE inbound_messages ADD CONSTRAINT inbound_messages_channel_check CHECK (channel IN ('simulated','resend','gmail'));
