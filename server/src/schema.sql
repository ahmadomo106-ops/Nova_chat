CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- لوحة تحكم لمالك واحد فقط
CREATE UNIQUE INDEX IF NOT EXISTS users_single_owner ON users ((true));

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS ig_accounts (
  user_id int PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ig_user_id text NOT NULL,
  username text NOT NULL,
  token_enc text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS contests (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reel_url text NOT NULL DEFAULT '',
  media_id text,
  prize_name text NOT NULL,
  prize_image text,
  description text NOT NULL DEFAULT '',
  winners_count int NOT NULL CHECK (winners_count BETWEEN 1 AND 100),
  req_follow boolean NOT NULL DEFAULT false,
  req_like boolean NOT NULL DEFAULT false,
  req_comment boolean NOT NULL DEFAULT true,
  mentions_required int NOT NULL DEFAULT 0 CHECK (mentions_required BETWEEN 0 AND 20),
  allow_multiple_entries boolean NOT NULL DEFAULT false,
  allow_repeat_winner boolean NOT NULL DEFAULT false,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  timezone text NOT NULL,
  cancelled_at timestamptz,
  last_sync_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS participants (
  id serial PRIMARY KEY,
  contest_id int NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  username text NOT NULL,
  entry_key text NOT NULL,
  comment_id text,
  comment_text text NOT NULL DEFAULT '',
  commented_at timestamptz NOT NULL,
  source text NOT NULL CHECK (source IN ('instagram','manual')),
  status text NOT NULL CHECK (status IN ('pending','eligible','excluded')),
  reason text NOT NULL DEFAULT '',
  UNIQUE (contest_id, entry_key)
);

CREATE TABLE IF NOT EXISTS draws (
  id serial PRIMARY KEY,
  contest_id int NOT NULL REFERENCES contests(id),
  round int NOT NULL,
  winners jsonb NOT NULL,
  pool jsonb NOT NULL,
  reason text NOT NULL DEFAULT '',
  drawn_at timestamptz NOT NULL,
  prev_hash text NOT NULL,
  hash text NOT NULL,
  UNIQUE (contest_id, round)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id serial PRIMARY KEY,
  action text NOT NULL,
  contest_id int,
  details text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now()
);

-- نتائج السحب وسجل العمليات: إضافة فقط
CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS draws_append_only ON draws;
CREATE TRIGGER draws_append_only BEFORE UPDATE OR DELETE ON draws
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
DROP TRIGGER IF EXISTS audit_append_only ON audit_log;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
