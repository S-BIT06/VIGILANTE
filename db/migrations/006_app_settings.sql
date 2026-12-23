-- Settings saved from the web app (web/): tokens, the target repository, the model, and the job the
-- workers serve. One row. The payload is AES-256-GCM encrypted with SETTINGS_KEY, which only the
-- web app, the control process and the workers hold; PostgreSQL never sees a token in clear text.
-- scripts/supervise.js restarts a service when the version changes.
CREATE TABLE app_settings (
  id int PRIMARY KEY CHECK (id = 1),
  version bigint NOT NULL,
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
