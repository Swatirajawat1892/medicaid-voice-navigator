-- Integration-boundary hardening before TASK-003D.

-- What a creation request asked for, so the same request ID cannot be reused for something else.
ALTER TABLE application_access ADD COLUMN request_start text;
UPDATE application_access x SET request_start = e.metadata ->> 'start'
  FROM application_events e WHERE e.application_id = x.application_id AND e.event_type = 'application.created';
ALTER TABLE application_access ALTER COLUMN request_start SET NOT NULL;
ALTER TABLE application_access ADD CONSTRAINT application_access_request_start CHECK (request_start IN ('empty', 'example'));

-- Permission for one voice session to work on one application (docs/INTEGRATION_CONTRACT.md).
-- A row starts as a short-lived, single-use grant and becomes a binding when it is redeemed.
CREATE TABLE voice_bindings (
  id               uuid PRIMARY KEY,
  application_id   uuid        NOT NULL,
  session_id       uuid        NOT NULL,
  -- Only a SHA-256 hash of the grant is stored.
  grant_hash       bytea       NOT NULL UNIQUE CHECK (octet_length(grant_hash) = 32),
  grant_expires_at timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  redeemed_at      timestamptz,
  expires_at       timestamptz,
  ended_at         timestamptz,
  CHECK ((redeemed_at IS NULL) = (expires_at IS NULL)),
  CHECK (ended_at IS NULL OR redeemed_at IS NOT NULL),
  -- Losing access to the application ends the permission too.
  FOREIGN KEY (application_id, session_id) REFERENCES application_access (application_id, session_id) ON DELETE CASCADE
);
-- At most one voice session works on an application at a time.
CREATE UNIQUE INDEX voice_bindings_one_active ON voice_bindings (application_id) WHERE redeemed_at IS NOT NULL AND ended_at IS NULL;
