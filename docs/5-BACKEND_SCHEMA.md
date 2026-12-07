# 5. Backend Schema — Roshan Rozgar

Part of the five project documents in `docs/`.

The same SQL is in `db/schema.sql`, which Postgres runs when the database is first created (see `docker-compose.yml`). Change both together. Demo data is in `db/seed.sql`.

```sql
CREATE TABLE users (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  firebase_uid TEXT NOT NULL UNIQUE,   -- Firebase Auth user id; seeded users use 'seed-<n>'
  email      TEXT,
  phone      TEXT,                    -- E.164, from Firebase phone sign-in
  role       TEXT NOT NULL CHECK (role IN ('worker','customer')),  -- 'admin' is never stored: it comes from ADMINS
  name       TEXT,                    -- prefilled from the Google account
  photo_url  TEXT,                    -- prefilled from the Google account
  emergency_name  TEXT CHECK (char_length(emergency_name) BETWEEN 1 AND 60),  -- the user's emergency contact, for SOS
  emergency_phone TEXT CHECK (emergency_phone ~ '^\+92[1-9][0-9]{7,9}$'),     -- Pakistani mobile or landline, +92 form
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((emergency_name IS NULL) = (emergency_phone IS NULL))
);

CREATE TABLE worker_profiles (
  user_id         BIGINT PRIMARY KEY REFERENCES users(id),
  trade           TEXT NOT NULL CHECK (trade IN ('electrician','plumber','ac_technician','carpenter','mechanic')),
  skills          TEXT[] NOT NULL DEFAULT '{}',
  years_exp       INT,
  area            TEXT,
  lat             DOUBLE PRECISION NOT NULL,
  lng             DOUBLE PRECISION NOT NULL,
  photo_url       TEXT,
  intro_audio_url TEXT,
  is_online       BOOLEAN NOT NULL DEFAULT false,
  trust_summary   TEXT,
  team_size       INT NOT NULL DEFAULT 1 CHECK (team_size BETWEEN 1 AND 20)  -- the worker plus helpers; 1 = works alone
);
CREATE INDEX ON worker_profiles (trade) WHERE is_online;

CREATE TABLE jobs (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id  BIGINT NOT NULL REFERENCES users(id),
  worker_id    BIGINT NOT NULL REFERENCES users(id),
  trade        TEXT NOT NULL,
  description  TEXT NOT NULL,
  urgency      TEXT NOT NULL CHECK (urgency IN ('now','today','flexible')),
  photo_url    TEXT,
  lat          DOUBLE PRECISION NOT NULL,
  lng          DOUBLE PRECISION NOT NULL,
  status       TEXT NOT NULL DEFAULT 'requested'
               CHECK (status IN ('requested','confirmed','in_progress','completed','cancelled')),
  days         INT NOT NULL DEFAULT 1 CHECK (days BETWEEN 1 AND 30),  -- working days, fixed when the request is made
  agreed_price INT,              -- per day when days > 1; the job's total is agreed_price * days
  start_code   TEXT CHECK (start_code ~ '^[0-9]{4}$'),  -- 4 digits, set when an offer is accepted; the worker needs it to start
  brief_ur        TEXT,          -- short Urdu summary for the worker, filled by the queue
  brief_audio_url TEXT,          -- its audio, played when the worker taps the speaker
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
-- The booking guarantee: a worker can hold at most one active job.
CREATE UNIQUE INDEX one_active_job_per_worker
  ON jobs (worker_id) WHERE status IN ('confirmed','in_progress');
CREATE INDEX ON jobs (customer_id);

CREATE TABLE messages (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id          BIGINT NOT NULL REFERENCES jobs(id),
  sender_id       BIGINT NOT NULL REFERENCES users(id),
  kind            TEXT NOT NULL CHECK (kind IN ('text','voice','offer')),
  body            TEXT,          -- text, or transcript once the queue fills it
  audio_url       TEXT,
  body_ur         TEXT,          -- typed text rewritten in Urdu script, filled by the queue
  speech_url      TEXT,          -- its audio, so the worker can listen to a typed message
  suggested_price INT,           -- price heard in a voice note; sender taps to turn it into an offer
  offer_price     INT,
  offer_status    TEXT CHECK (offer_status IN ('pending','accepted','rejected')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ON messages (job_id, id);

CREATE TABLE reviews (
  job_id     BIGINT PRIMARY KEY REFERENCES jobs(id),   -- one review per job
  quality     INT NOT NULL CHECK (quality BETWEEN 1 AND 5),       -- quality of the work
  punctuality INT NOT NULL CHECK (punctuality BETWEEN 1 AND 5),   -- came when agreed
  price       INT NOT NULL CHECK (price BETWEEN 1 AND 5),         -- the price was fair
  body       TEXT,
  audio_url  TEXT,
  tags       TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A worker's identity check (CNIC), one row per worker. The number is stored only encrypted; seeded
-- workers are verified with no number or photo.
CREATE TABLE identity_checks (
  worker_id    BIGINT PRIMARY KEY REFERENCES worker_profiles(user_id),
  status       TEXT NOT NULL CHECK (status IN ('pending','verified','rejected')),
  cnic_enc     BYTEA,             -- AES-256-GCM: 12-byte IV, 16-byte auth tag, then the ciphertext
  cnic_lookup  BYTEA UNIQUE,      -- keyed HMAC-SHA-256 of the 13 digits: one CNIC, one worker; cleared when not accepted
  cnic_last4   TEXT CHECK (cnic_last4 ~ '^[0-9]{4}$'),  -- for the masked number shown to the worker
  photo_file   TEXT,              -- random file name in PRIVATE_DIR/cnic, never under /media
  photo_type   TEXT CHECK (photo_type IN ('image/jpeg','image/png','image/webp')),  -- from the file's content
  reason       TEXT CHECK (reason IN ('photo_unclear','number_mismatch','not_cnic')),
  submitted_at TIMESTAMPTZ,
  decided_at   TIMESTAMPTZ,
  decided_by   BIGINT REFERENCES users(id),  -- the admin who decided
  CHECK (status <> 'pending' OR (cnic_enc IS NOT NULL AND cnic_lookup IS NOT NULL AND photo_file IS NOT NULL)),
  CHECK ((status = 'rejected') = (reason IS NOT NULL))
);
CREATE INDEX ON identity_checks (submitted_at) WHERE status = 'pending';

-- SOS alerts raised by a party during a confirmed or in-progress job. One open alert per person per job:
-- raising again updates it. Handled alerts stay as a record.
CREATE TABLE sos_alerts (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id     BIGINT NOT NULL REFERENCES jobs(id),
  raised_by  BIGINT NOT NULL REFERENCES users(id),
  lat        DOUBLE PRECISION CHECK (lat BETWEEN -90 AND 90),    -- the phone's position; NULL = none was sent
  lng        DOUBLE PRECISION CHECK (lng BETWEEN -180 AND 180),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  raised_at  TIMESTAMPTZ NOT NULL DEFAULT now(),                 -- the latest raise
  handled_at TIMESTAMPTZ,
  handled_by BIGINT REFERENCES users(id),                        -- the admin who handled it
  note       TEXT CHECK (char_length(note) <= 500),
  CHECK ((lat IS NULL) = (lng IS NULL)),
  CHECK ((handled_at IS NULL) = (handled_by IS NULL))
);
CREATE UNIQUE INDEX one_open_alert_per_person_job ON sos_alerts (job_id, raised_by) WHERE handled_at IS NULL;
CREATE INDEX ON sos_alerts (handled_at);

-- Availability is derived, never stored.
CREATE VIEW available_workers AS
  SELECT w.* FROM worker_profiles w
  WHERE w.is_online
    AND NOT EXISTS (SELECT 1 FROM jobs j
                    WHERE j.worker_id = w.user_id AND j.status IN ('confirmed','in_progress'));
```

**Ownership rules (enforced in each `Service`)**
- A user edits only their own profile; only the two parties of a job can read it or post to it.
- Only the *other* party can accept an offer. Accepting sets `start_code`. Only the worker moves `confirmed → in_progress → completed`, and `in_progress` needs the start code, which only the customer is ever sent.
- `jobs.days` is set when the job is created and never updated. On a multi-day job `agreed_price` is the daily rate; the API adds `total_price = agreed_price × days`. A worker with a team (`team_size > 1`) still holds at most one active job, for the whole job.
- Only the worker submits their own identity check; only admins read the full number, see the photo and decide, and only a `pending` check can be decided. "Not accepted" clears `cnic_lookup` so the number can be used again. `identity_checks` belongs to the `verification` module; workers reads `verified` through it.
- A user reads and changes only their own emergency contact; admins see it inside that user's SOS alerts. Only a party of a `confirmed` or `in_progress` job raises an SOS, which never changes the job; only admins list and handle alerts, and only an open alert can be handled. `sos_alerts` belongs to the `safety` module, which reads jobs and users through their modules.
- Only the job's customer can review, and only when status is `completed`. The overall rating of a review is the average of its three ratings; it is computed, not stored.
