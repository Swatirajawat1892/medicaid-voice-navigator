-- TASK-003C: canonical application state, access, idempotency and audit.
-- Synthetic data only. Timestamps are set by the database.

CREATE TABLE applications (
  id             uuid PRIMARY KEY,
  form_id        text        NOT NULL,
  schema_version text        NOT NULL,
  revision       integer     NOT NULL CHECK (revision >= 0),
  -- The whole FormState. Nothing else in this schema is a source of answers.
  state          jsonb       NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  -- in_review is reserved: nothing sets it yet. There is deliberately no submitted or approved status.
  status         text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'archived')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  -- The columns are copies for locking and lookup; the database refuses any difference.
  CONSTRAINT applications_revision_matches_state CHECK (state -> 'revision' IS NOT DISTINCT FROM to_jsonb(revision)),
  CONSTRAINT applications_form_matches_state CHECK (state ->> 'formId' IS NOT DISTINCT FROM form_id AND state ->> 'schemaVersion' IS NOT DISTINCT FROM schema_version)
);

-- Demo browser sessions. Only a SHA-256 hash of the random token is stored.
CREATE TABLE demo_sessions (
  id         uuid PRIMARY KEY,
  token_hash bytea       NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

-- Which session may use which application. An application ID alone grants nothing.
CREATE TABLE application_access (
  application_id uuid        NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
  session_id     uuid        NOT NULL REFERENCES demo_sessions (id) ON DELETE CASCADE,
  -- Makes creation idempotent: the same request from the same session creates one application.
  request_id     uuid        NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, session_id),
  UNIQUE (session_id, request_id)
);

-- One row per command that changed an application. Rejected commands change nothing and are not stored.
CREATE TABLE application_commands (
  application_id      uuid        NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
  command_id          uuid        NOT NULL,
  -- Digest of the command and its expected revision. The command itself is not stored.
  command_fingerprint bytea       NOT NULL CHECK (octet_length(command_fingerprint) = 32),
  expected_revision   integer     NOT NULL,
  resulting_revision  integer     NOT NULL,
  outcome_code        text        NOT NULL,
  outcome_metadata    jsonb       NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, command_id),
  CHECK (resulting_revision > expected_revision)
);

-- Audit trail. Says what kind of change happened and where, never the answer.
CREATE TABLE application_events (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id      uuid        NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
  command_id          uuid,
  event_type          text        NOT NULL,
  previous_revision   integer,
  resulting_revision  integer     NOT NULL,
  affected_field_id   text,
  affected_record_id  text,
  actor_reference     text        NOT NULL,
  metadata            jsonb       NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (previous_revision IS NULL OR resulting_revision >= previous_revision),
  FOREIGN KEY (application_id, command_id) REFERENCES application_commands (application_id, command_id)
);
CREATE INDEX application_events_by_application ON application_events (application_id, id);
CREATE INDEX application_access_by_session ON application_access (session_id);
