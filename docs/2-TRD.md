# 2. Technical Requirements — Roshan Rozgar

Part of the five project documents in `docs/`.

| Layer | Choice |
|---|---|
| App | Next.js (App Router) + React + TypeScript, plain CSS. One project serves the pages and the REST API |
| API | Route handlers under `src/app/api`, calling the modules in `src/server` |
| Database | Postgres 16, `pg` (node-postgres), plain SQL |
| Queue | BullMQ on Redis |
| Updates | The open job and job-list screens poll the API every 4 to 5 seconds. There is no WebSocket |
| Media | Audio/photo files on a Docker volume, served at `/media/*` |
| Auth | Firebase Auth: phone number + SMS code, Google sign-in, and email + password. The API verifies the Firebase ID token |
| AI | Vercel AI Gateway, key in `AI_GATEWAY_API_KEY` |
| Run | `docker compose up -d --build` → `app` (site + API on port 3000), `worker` (same image, `RUN_WORKER=1`), `postgres`, `redis` |

**AI models**

| Task | Model | Called from |
|---|---|---|
| Speech-to-text | `microsoft/mai-transcribe-2` (`STT_MODEL`), fallback `google/gemini-3.5-transcribe`; comparison in the README | `POST https://ai-gateway.vercel.sh/v4/ai/transcription-model` |
| Transcript/photo → JSON, review summary | `anthropic/claude-haiku-5.5` | Gateway OpenAI-compatible chat endpoint |
| Every decision/classification | `typesafe-ai/jev` | Gateway decision HTTP API — read https://vercel.com/docs/ai-gateway/modalities/decision first |
| Urdu speech for the worker: job summaries and typed customer messages (text-to-speech) | `elevenlabs/eleven-v4` (`TTS_MODEL`), fallback `google/gemini-3.8-flash-tts` | Gateway speech endpoint, from the queue |

All AI is plain HTTP (`fetch`) from `src/server/ai`. No Python service: we call hosted models, we do not run any.

**Jev decisions** (if confidence < 0.6, the UI shows an icon picker instead of trusting it)
- Problem → trade (choice of 5 + `other`), urgency (`now` / `today` / `flexible`)
- Voice note contains a price? (yes/no) — only then is the LLM asked to extract the amount
- Review tags (yes/no each): `on_time`, `fair_price`, `clean_work`, `polite`; and `abusive_or_spam`

**Inline vs queue rule**
- **Inline** when the result is needed on the current screen: each onboarding answer (a short clip, sent in the background while the next question plays), problem classification.
- **Queue** when it is not: chat voice-note transcript + price detection, Urdu text and speech for job summaries and typed customer messages, review tags, profile trust summary. The open screen shows the result on its next poll.

**AI pipeline: fixed steps, Jev as the router (no agent framework)**
- **Shape:** transcribe → Jev decides → the LLM runs only when Jev says it is needed. The steps are known in advance, so they are code, not an agent choosing tools.
- **Timeouts and retries:** 15s per AI call. Queued steps retry 3 times with backoff (BullMQ does this); inline steps try the fallback model once.
- **Fallback model per step:** the losing speech-to-text model backs up the winner; `openai/gpt-6-luna` backs up `claude-haiku-5.5`.
- **Validation:** LLM JSON is checked field by field against the expected types; invalid output goes to the fallback model, then counts as empty fields.
- **Human fallback:** low Jev confidence or an empty field never blocks the user; the UI shows an icon picker.
- **Onboarding is four short questions, not one long recording:** name, work, area, years. The web app plays a recorded question, uploads the answer and immediately plays the next question; the answer is processed meanwhile, so the worker never waits. The client merges each `OnboardAnswer.profile` into its draft and skips a question whose field already arrived. A field still missing is asked once more, then gets an icon picker (trade) or is left empty.
- **Speech for the worker is prepared ahead, played on demand:** when a job is created or a customer types a message, the queue rewrites the text into short Urdu script (LLM) and generates its audio. Both are stored, so tapping the speaker button plays at once. Nothing auto-plays.

**Caching (Redis)**
- **Cached:** price range per trade (TTL 5 min); worker rating/jobs-done aggregates, including the three rating averages (deleted when a review is saved); AI results keyed by a hash of the input, so a retry never pays twice.
- **Never cached:** worker availability and search results. A stale "free" worker breaks the booking guarantee, so those always read Postgres.
- **Rate limits:** Redis token buckets (`src/server/app.ts`): per IP on everything, per user on sign-in, writes, chat and new jobs, and 20 calls a minute per user on the AI endpoints, to protect the gateway key. A daily cap (`AI_DAILY_CAP`) limits gateway calls across the site. Start-code tries: 5 per job, refilled over 10 minutes (`src/server/jobs/service.ts`, key `rl:startcode:<jobId>`).

**Queue and streaming**
- BullMQ: Redis-backed, retries with backoff, duplicate protection by task id. Four task types: `message:transcribe`, `message:speech`, `job:brief`, `review:analyze` (`src/server/platform/queue.ts`).
- The worker container runs them, five at a time, and finishes running tasks before it stops.
- No Kafka. Nothing here needs replay or multi-consumer event logs. Upgrade path: publish job events to a Kafka-compatible log (Redpanda) when a second consumer such as analytics appears.

**Auth (Firebase)**
- **Web:** Firebase JS SDK. `signInWithPhoneNumber(auth, '+92…', new RecaptchaVerifier(auth, el, {size: 'invisible'}))` then `confirmationResult.confirm(code)` for phone; `signInWithPopup(GoogleAuthProvider)` for Google; `signInWithEmailAndPassword` / `createUserWithEmailAndPassword` for password. Call `getIdToken()` before every request (the SDK refreshes it; tokens last one hour).
- **API:** `identity` verifies the ID token with the Firebase Admin SDK (`firebase-admin`, `verifyIdToken`) using `FIREBASE_PROJECT_ID`, then maps `uid` → `users.firebase_uid`. Name and picture (Google) or the phone number (phone sign-in, stored in `users.phone`) come from the token on first sign-in. All three methods give the same ID token, so the API does not care which was used.
- **Workers: phone number + code on the number pad, or one-tap Google.** Digits only, no reading, so outcome 1 still holds. Customers: phone, Google, or email + password.
- **SMS limit:** the Firebase project sends at most 10 SMS a day. The demo worker and customer use **Firebase test phone numbers** (console → Authentication → Sign-in method → Phone → test numbers, fixed code, no SMS sent); Google and email cover everyone else when the quota is used up. Say this in the README.
- **Setup (once, in the Firebase console):** create the project, enable the Phone, Google and Email/Password providers, add the test phone numbers, copy the web config into `.env`. For the phone demo, add the tunnel's domain under Authentication → Settings → Authorized domains, or Google sign-in will be refused.

**Admins and identity checks**
- **Admin rule:** `ADMINS` lists phone numbers and/or emails (with `AUTH_DEV=1` also dev tokens such as `dev:admin-e2e`). On every authenticated request the verified token's phone or confirmed email (case-insensitive, spaces ignored; an unconfirmed email never counts) is matched against it; a match makes the role `admin`, whatever is stored. Removing someone takes effect at their next request. `role: "admin"` in `/auth/session` is **400**. `withApi({ admin: true })` lets only admins in; every other `auth` route refuses admins with **403** (`GET /me` allows any role), so admins cannot post problems, book or chat, and search never lists them.
- **CNIC at rest:** AES-256-GCM (`node:crypto`), random 12-byte IV per value, auth tag stored (`iv ‖ tag ‖ ciphertext`). Keys come from `CNIC_KEY` (32 bytes, base64) by HKDF-SHA-256 with separate labels for encryption and for the duplicate check (HMAC-SHA-256 of the 13 digits, unique index). Only the last 4 digits are stored in clear. No key: submission is **503**; in dev mode with no key a fixed development key is used and a warning is logged at startup. The number is never logged, never in an error, never sent to the AI gateway, and returned in full only by `GET /admin/identity-checks/{id}`.
- **Card photo:** JPEG/PNG/WebP checked by content, at most 8 MB, stored under `PRIVATE_DIR/cnic/<random>`, never under `/media`. Served only by the admin photo route with the stored type, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. A resubmission deletes the old file. Submissions are limited to 5 an hour per user.
- Submissions and decisions are logged as `identity check: worker <id> submitted a card` / `... verified|rejected (<reason>) by admin <id>`.

**Safety (SOS)**
- **Emergency contact:** one per user (`users.emergency_name`, `users.emergency_phone`), returned only by `/me/emergency-contact` and to admins inside that user's SOS alerts. Never part of `User`, so the other party of a job never gets it.
- **SOS:** a party of a `confirmed` or `in_progress` job raises it from the job screen. The phone shows the help panel at once (call 15, an `sms:` link to the emergency contact with the location as a Google Maps link) without waiting for the server, using the contact and job kept on the phone; it then posts `/jobs/{id}/sos` with the position (browser geolocation, 5 s at most; otherwise none, and the alert falls back to the job address) and retries a failed post with backoff (2, 4, 8, 16, 30 s) while the panel is open. The app sends no SMS itself.
- An SOS changes nothing about the job. Raising again while the alert is open updates it (unique index on `(job_id, raised_by)` for open alerts). Admins see open alerts on `/app/admin` (polled every 5 s) and mark them handled. Logged as `sos: alert <id> raised|raised again on job <id> by user <id>` and `sos: alert <id> handled by admin <id>`, ids only.

**Module rule (modular monolith)**
- `src/server/{identity,workers,verification,jobs,problems,reviews,safety}`; each exposes one `Service` class. Modules talk only through `Service` methods; `src/server/app.ts` builds them and wires their dependencies.
- Each module owns its tables. One documented exception: the view `available_workers` reads `jobs`.
- `src/server/ai` is the AI gateway client. `src/server/platform` holds config, db, redis, auth, rate limits, media upload, errors and the queue client. `src/server/tasks` holds the BullMQ handlers and the worker.
- `src/app` holds the pages and the API route files; `src/screens` and `src/components` the UI; `src/lib` the browser-side API client, Firebase sign-in and helpers.

**Deliberate shortcuts (say these in Q&A; mark each in code with a `ponytail:` comment)**
- Media on a local volume. S3-compatible storage when the API runs on more than one host.
- Haversine in SQL. PostGIS index when workers exceed ~100k.
- Price range is per trade only. Per job-type when there is enough data.
- Seeded workers have no Firebase account (`firebase_uid` = `seed-<n>`), so nobody can log in as them. The demo worker and customer are real Firebase accounts on test phone numbers.
- Phone sign-in is capped at 10 SMS a day on our Firebase plan; demo accounts use Firebase test numbers. A paid plan or another SMS provider when there are real users.

---

## API contract

Base `/api`. JSON unless marked multipart. Auth: `Authorization: Bearer <Firebase ID token>` on every endpoint.
Errors: `{ "error": "code", "message": "..." }` with 400 / 401 / 403 / 404 / 409 / 429 / 503. `/admin/*` routes: 401 signed out, 403 `forbidden` for anyone but an admin.

```ts
type Trade = 'electrician' | 'plumber' | 'ac_technician' | 'carpenter' | 'mechanic';
type Urgency = 'now' | 'today' | 'flexible';
type JobStatus = 'requested' | 'confirmed' | 'in_progress' | 'completed' | 'cancelled';

type User = { id: number; email: string | null; phone: string | null; role: 'worker' | 'customer' | 'admin'; name: string | null; photo_url: string | null };
                                      // 'admin' comes from ADMINS, never from sign-up

type OnboardField = 'name' | 'trade' | 'area' | 'years_exp';
type OnboardAnswer = {                // AI reading of one spoken answer; nothing is saved yet
  field: OnboardField;                // the question that was asked
  profile: { name?: string; trade?: Trade; skills?: string[]; area?: string; years_exp?: number };
                                      // whatever was understood; may include other fields, empty if nothing
  confidence: number; transcript: string; audio_url: string;
};

type WorkerCard = {
  id: number; name: string; trade: Trade; area: string | null; years_exp: number | null;
  team_size: number;                  // the worker plus helpers, 1 to 20; 1 = works alone
  photo_url: string | null; intro_audio_url: string | null;
  is_online: boolean; available: boolean; distance_km: number | null;
  rating_avg: number | null; jobs_done: number; trust_summary: string | null; tags: string[];
  verified: boolean;                  // identity (CNIC) checked; nothing else about the check is exposed
};
type PriceRange = { low: number; high: number; sample: number } | null;
type RatingParts = { quality: number; punctuality: number; price: number };   // stars 1 to 5, or their averages
type Review = { job_id: number; rating: number;                 // rating: overall, the average of the three, one decimal
                quality: number; punctuality: number; price: number;
                body: string | null; audio_url: string | null; tags: string[]; created_at: string };
type WorkerDetail = WorkerCard & { rating_parts: RatingParts | null; reviews: Review[]; price_range: PriceRange };
                                      // rating_avg: mean of the overall ratings; rating_parts: mean of each, null without reviews

type Problem = { trade: Trade | null; trade_confidence: number; urgency: Urgency;
                 description: string; photo_url: string | null; price_range: PriceRange };

type Job = { id: number; customer: User; worker: WorkerCard; trade: Trade; description: string;
             urgency: Urgency; photo_url: string | null; status: JobStatus;
             days: number;                // working days, 1 to 30, fixed when the request is made
             agreed_price: number | null; // the daily rate when days > 1
             total_price: number | null;  // agreed_price × days; null until a price is agreed
             start_code: string | null;   // 4 digits, made when an offer is accepted; only the customer gets it, only while confirmed
             location: Place | null;      // the job address; to both parties, only while confirmed or in progress
             brief_ur: string | null; brief_audio_url: string | null;   // short Urdu summary + its audio; filled in by the queue
             created_at: string; completed_at: string | null; reviewed: boolean };
type Message = { id: number; job_id: number; sender_id: number; kind: 'text' | 'voice' | 'offer';
                 body: string | null; audio_url: string | null;
                 body_ur: string | null; speech_url: string | null;   // typed text in Urdu script + its audio, for the worker
                 suggested_price: number | null;
                 offer_price: number | null; offer_status: 'pending' | 'accepted' | 'rejected' | null;
                 created_at: string };

type CheckStatus = 'none' | 'pending' | 'verified' | 'rejected';
type CheckReason = 'photo_unclear' | 'number_mismatch' | 'not_cnic';
type OwnCheck = { available: boolean; status: CheckStatus; cnic_masked: string | null;   // *****-****567-1
                  reason: CheckReason | null; submitted_at: string | null; decided_at: string | null };
type PendingCheck = { worker_id: number; name: string; trade: Trade; area: string | null; submitted_at: string };
type AdminCheck = PendingCheck & { status: 'pending' | 'verified' | 'rejected'; cnic: string | null;   // 12345-1234567-1
                  has_photo: boolean; reason: CheckReason | null; decided_at: string | null };

type Place = { lat: number; lng: number };
type EmergencyContact = { name: string; phone: string };   // phone in +92 form: +923001234567
type SosAck = { id: number; raised_at: string };
type SosParty = { id: number; name: string | null; role: 'worker' | 'customer'; phone: string | null };
type SosAlert = { id: number; job: { id: number; trade: Trade; status: JobStatus };
                  raised_by: SosParty; other: SosParty; emergency_contact: EmergencyContact | null;   // the raiser's
                  location: Place & { source: 'position' | 'job' };   // the phone's position, or the job address
                  raised_at: string; handled_at: string | null;
                  handled_by: { id: number; name: string | null } | null; note: string | null };
type SosAlerts = { open: SosAlert[]; handled: SosAlert[] };
```

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/auth/session` | `{role}` | `{user: User, worker: WorkerCard \| null}` — call once after every Firebase sign-in. Creates the user on first call; `role` is ignored for an existing user |
| GET | `/me` | — | `{user: User, worker: WorkerCard \| null}` |
| POST | `/workers/onboard` | multipart `audio`, `field` (`name` \| `trade` \| `area` \| `years_exp`) | `OnboardAnswer` for that one spoken answer (inline AI). Saves nothing; the client merges answers and then calls `PUT /workers/me`, using the `trade` answer's `audio_url` as `intro_audio_url` |
| PUT | `/workers/me` | `{name, trade, skills, years_exp, area, lat, lng, intro_audio_url, team_size?}` | `WorkerCard`. `team_size` is the worker plus helpers, an integer 1 to 20 (else **400** `team_size must be 1 to 20`); left out or `null` keeps the stored size, 1 for a new profile |
| PUT | `/workers/me/online` | `{is_online}` | `WorkerCard` |
| GET | `/workers?trade=&lat=&lng=&radius_km=5&team=` | — | `WorkerCard[]`, available only, nearest first. `team=1` keeps only teams (`team_size > 1`); `team=0` or none lists everyone; any other value is **400** `team must be 0 or 1` |
| GET | `/workers/{id}` | — | `WorkerDetail` |
| POST | `/problems` | multipart: any of `audio`, `photo`, `text` | `Problem` (inline AI) |
| POST | `/jobs` | `{worker_id, trade, description, urgency, lat, lng, photo_url?, days?}` | `Job`. `days`: working days, an integer 1 to 30, default 1 (else **400** `days must be 1 to 30`). Fixed once the job exists |
| GET | `/jobs` | — | `Job[]` (mine, newest first) |
| GET | `/jobs/{id}` | — | `{job: Job, messages: Message[], price_range: PriceRange}` — the trade's usual range, for the fair-price meter on offers |
| POST | `/jobs/{id}/messages` | JSON `{kind:'text', body}` or `{kind:'offer', offer_price}`; multipart `audio` for voice | `Message` (voice returns at once with `body: null`) |
| POST | `/jobs/{id}/offers/{message_id}/accept` | — | `Job` (now `confirmed`), or **409 `worker_busy`** |
| POST | `/jobs/{id}/offers/{message_id}/reject` | — | `Message` |
| POST | `/jobs/{id}/status` | `{status: 'in_progress' \| 'completed' \| 'cancelled', code?}` | `Job`. `in_progress` is worker only and needs `code`, the job's start code: wrong or missing → **400 `wrong_code`**; after 5 tries → **429 `too_many_attempts`** until the bucket refills |
| GET | `/workers/me/verification` | — | `OwnCheck` (worker only) |
| POST | `/workers/me/verification` | multipart `cnic` (13 digits, dashes allowed), `photo` | `OwnCheck` (worker only, 5 an hour). **400** `invalid_cnic`, `invalid_photo`, `photo_too_large`; **409** `cnic_taken` (another account has it; whose is never said), `already_submitted`, `already_verified`; **503** `verification_unavailable` |
| GET | `/admin/identity-checks` | — | `PendingCheck[]`, oldest first (admin only) |
| GET | `/admin/identity-checks/{worker_id}` | — | `AdminCheck` (admin only) |
| GET | `/admin/identity-checks/{worker_id}/photo` | — | The card photo (admin only, `no-store`, `nosniff`) |
| POST | `/admin/identity-checks/{worker_id}/decision` | `{decision: 'verified' \| 'rejected', reason?}` | `AdminCheck`. `reason` is required for `rejected`. Not waiting → **409** `not_pending` |
| GET | `/price-range?trade=` | — | `PriceRange` for the trade (`null` with fewer than 3 completed jobs), for a trade picked by hand. Bad trade → **400** |
| GET | `/me/emergency-contact` | — | `EmergencyContact \| null`, the caller's own |
| PUT | `/me/emergency-contact` | `{name, phone}` | `EmergencyContact`. `name` 1 to 60 characters (**400** `bad_request`); `phone` a Pakistani mobile or landline (`03001234567`, `+92 300 1234567`, `051-1234567`; spaces and dashes allowed), stored as `+92…` (**400** `invalid_phone`) |
| DELETE | `/me/emergency-contact` | — | 204 |
| POST | `/jobs/{id}/sos` | `{lat?, lng?}` (both or neither; body may be empty) | `SosAck`: **201** new alert, **200** when the caller's open alert on this job was raised again (time moves on; a new position replaces the old, none keeps it). Party only (else **404**), job `confirmed` or `in_progress` (else **409** `job_not_active`). Bad position → **400**. Limit 60 per 10 minutes per user. The job and the other party see nothing |
| GET | `/admin/sos` | — | `SosAlerts`: open alerts newest first, the last 20 handled (admin only) |
| POST | `/admin/sos/{id}/handle` | `{note?}` (up to 500 characters) | `SosAlert`, now handled (admin only). Already handled → **409** `already_handled` |
| POST | `/jobs/{id}/review` | multipart: `quality`, `punctuality`, `price` (each 1 to 5, all required), optional `audio`, optional `body` | `Review` |

Also `GET /api/healthz` (no auth): `200` with the Postgres and Redis status, `503` when either is down.

**Multi-day jobs and teams:** when `days > 1`, every price in the chat (`offer_price`, `suggested_price`) and `agreed_price` is a daily rate, and `total_price` is `agreed_price × days`. A team (`worker.team_size > 1`) is booked as one unit: one job, one offer, one price for the whole team. `price_range` is built from `agreed_price`, so it is a price for one day of one worker's job.

**Updates:** there is no push channel. Fields filled in by the queue (transcript, `suggested_price`, `body_ur`, `speech_url`, `brief_ur`, `brief_audio_url`) appear on the next `GET /jobs/{id}` or `GET /jobs`.

**Contract changes:** edit this section and `src/contract.ts` in the same PR. Nobody changes a shape silently.
