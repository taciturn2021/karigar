# Karigar

A hyper-local marketplace connecting households with nearby skilled trade workers (electrician, plumber, AC technician, carpenter, mechanic). Workers sign up by answering four spoken Urdu questions; customers describe a problem by voice, text or photo, pick a nearby free worker, agree a price in a voice-note chat (each offer is shown against the usual price for the trade; a job can run for several days at a daily rate, and a worker can be booked with their own team as one unit), give the worker a 4-digit code on arrival so work starts only with the right person, and rate the job for quality, punctuality and price. Workers can have their CNIC checked by an admin and then carry an "ID verified" badge. During a booked job either party can press SOS: the phone offers a call to 15 and a ready-made SMS with their location to their saved emergency contact, and the admin screen shows the alert. Built for the CUI Tech Fest AI Web Forge hackathon.

## Stack

Next.js (App Router) + React + TypeScript, plain CSS · Firebase Auth (phone, Google, email/password) · Postgres 16 (`pg`) · Redis 7 · BullMQ · Vercel AI Gateway · Leaflet · Docker Compose.

One Next.js project serves the pages and the REST API. The same Docker image also runs as the background worker for slow AI tasks.

## Repository layout

| Path | What |
|---|---|
| `src/app` | Pages and the API route files (`src/app/api`) |
| `src/screens`, `src/components`, `src/styles` | The UI |
| `src/lib` | Browser-side API client, Firebase sign-in, helpers |
| `src/server` | Server modules: `identity`, `workers`, `verification` (CNIC checks), `jobs`, `problems`, `reviews`, `safety` (SOS alerts), `ai`, `platform` (config, db, redis, auth, rate limits, media, queue), `tasks` (queue worker) |
| `src/contract.ts` | API types shared by the screens |
| `public` | Spoken prompts, pictures, icon |
| `db/schema.sql`, `db/seed.sql` | Database schema and demo data |
| `e2e` | Playwright end-to-end tests |
| `scripts/test-local.sh` | Runs the Vitest suite against throwaway containers |
| `docs` | Product, technical, flow, UI and schema documents |

## Run with Docker

```bash
cp .env.example .env   # then fill in the AI Gateway key and the Firebase settings
docker compose up -d --build
```

Site and API: http://localhost:3000 (health check: http://localhost:3000/api/healthz).

Load the demo data (safe to run twice):

```bash
docker compose exec -T postgres psql -U karigar -d karigar < db/seed.sql
```

The schema in `db/schema.sql` is applied only when the database volume is first created. After changing it, reset with `docker compose down -v` (this deletes all data).

The server refuses to start unless `.env` has `FIREBASE_PROJECT_ID` or `AUTH_DEV=1` (see Dev sign-in).

## Run locally

Needs Node 24 and Docker (for Postgres and Redis).

```bash
npm ci
docker compose up -d postgres redis   # published on 127.0.0.1:5432 and 127.0.0.1:6379
npm run dev                           # http://localhost:3000
```

`next dev` reads `.env` from the repository root. The default `DATABASE_URL` and `REDIS_ADDR` point at the compose containers. Queued AI tasks (transcripts, Urdu speech, review tags) run only in a worker: start with `RUN_WORKER=1 npm run dev` to run it in the same process.

## Settings

Every setting is listed with a one-line description in [`.env.example`](.env.example). The main ones:

- `AI_GATEWAY_API_KEY` and the model names (`STT_MODEL`, `LLM_MODEL`, `JEV_MODEL`, `TTS_MODEL` and fallbacks)
- `FIREBASE_PROJECT_ID` (server) and `NEXT_PUBLIC_FIREBASE_*` (browser; written into the page code at build time, so rebuild after changing them)
- `CORS_ORIGINS` for extra browser origins allowed to call the API
- `POSTGRES_PASSWORD` for the compose database on a server
- `ADMINS`: who is an admin, as phone numbers (`+923001234567`) and/or email addresses, comma-separated. An email counts only when the account has confirmed it (Google sign-in, or a verified address). Matched against the signed-in account on every request, so removing someone takes effect at once. Nobody can pick the admin role at sign-up; admins sign in on the customer sign-in page and see only `/app/admin`
- `CNIC_KEY`: 32 random bytes in base64 (`openssl rand -base64 32`). Encrypts workers' CNIC numbers and keys the duplicate check. Without a usable key the site runs but CNIC submission answers 503; with `AUTH_DEV=1` and no key a fixed development key is used
- `PRIVATE_DIR`: where CNIC card photos are stored (default `./private`, `/private` in Docker). Never served at `/media`; only admins can fetch a photo, through the API

## Tests

```bash
npm test        # Vitest: unit and API tests against throwaway Postgres 16 + Redis 7 containers (needs Docker)
npm run lint    # oxlint
npm run typecheck
```

The Vitest suite includes the double-booking race test: two simultaneous accepts for one worker, exactly one confirms. It also checks that the start code never reaches the worker in any API response.

End-to-end tests run against a stack built with dev sign-in:

```bash
AUTH_DEV=1 NEXT_PUBLIC_DEV_AUTH=e2e ADMINS=dev:admin-e2e docker compose up -d --build
npm run e2e     # Playwright; npx playwright install chromium once, or E2E_CHANNEL=chrome
AI_LIVE=1 npm run e2e   # also runs e2e/live-ai.e2e.ts: every AI feature against the real models (needs AI_GATEWAY_API_KEY in .env; costs gateway calls)
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck, build and the Vitest suite. It is started by hand only.

## Dev sign-in

For local testing without Firebase, set `AUTH_DEV=1` on the server. The API then accepts `Authorization: Bearer dev:<any-name>`. Building with `NEXT_PUBLIC_DEV_AUTH=<name>` makes the sign-in pages use such tokens instead of Firebase (`dev:<role>-<name>`). Adding `?dev_as=<who>` to a sign-in page sends `dev:<who>-<name>` instead: with `ADMINS=dev:admin-e2e`, `/login?dev_as=admin` signs in as the admin. A `dev:` entry in `ADMINS` counts only while `AUTH_DEV=1`. Never set either on a deployed server.

Demo sign-in with Firebase uses test phone numbers, so no SMS is sent: worker `+92 300 0000001`, customer `+92 300 0000002`, code `123456` for both.

## Deployment

- One image, two roles: `app` serves the site, the API and `/media` on port 3000; `worker` is the same image with `RUN_WORKER=1`. Both need the same Postgres, Redis and media volume. `docker compose up -d --build` on a server runs the whole stack.
- Set `POSTGRES_PASSWORD`, `FIREBASE_PROJECT_ID`, the `NEXT_PUBLIC_FIREBASE_*` values and `AI_GATEWAY_API_KEY` in `.env`. Leave `AUTH_DEV` and `NEXT_PUBLIC_DEV_AUTH` empty.
- TLS is not handled by the app. Put a TLS-terminating proxy or tunnel in front of port 3000 if you need HTTPS; which one is the deployer's choice. Add the public domain to Firebase Authentication's authorized domains.
- Client IP for the per-IP rate limit: the app trusts the `CF-Connecting-IP` header when present (a Cloudflare tunnel sets it), otherwise it uses the last `X-Forwarded-For` entry. Behind any other proxy, make sure clients cannot send their own `CF-Connecting-IP` (strip or overwrite it at the proxy).
- Uploads are limited to 20 MiB. A proxy in front must allow bodies of at least 25 MB.
- Media files are stored on the `media` volume, not in object storage.
- Set `CNIC_KEY` (`openssl rand -base64 32`) and `ADMINS` in `.env`. **Back up `CNIC_KEY`** somewhere outside the server: without it the stored CNIC numbers cannot be read, and changing it makes the old ones unreadable.
- CNIC card photos are on the `private` volume, mounted only in `app`. Back it up with the database; it is never served at `/media`.

## AI services

Every model is called through Vercel AI Gateway, from one module (`src/server/ai`).

| Step | Model | Fallback |
|---|---|---|
| Urdu speech to text | `microsoft/mai-transcribe-2` | `google/gemini-3.5-transcribe` |
| Decisions: trade, price mentioned, review tags, abuse | `typesafe-ai/jev` | `openai/gpt-6-luna-decisions` |
| Extraction and Urdu writing: profile fields, problem summary, job brief, message in Urdu, trust summary | `anthropic/claude-haiku-5.5` | `openai/gpt-6-luna` |
| Urdu text to speech | `elevenlabs/eleven-v4` | `google/gemini-3.8-flash-tts` |

Speech-to-text comparison on the same Urdu clip (one run each): the Microsoft model returned Urdu script in 1.9 s; the Gemini model took 3.6 s and returned Hindi script, which then needs one more model call to convert. The browser therefore records WAV, which the Microsoft model accepts.

Icons are Lucide (ISC). Fonts are Inter and Noto Nastaliq Urdu from Google Fonts.

## Seeded data

- **Seed data** (`db/seed.sql`): 40 workers, 8 customers, 95 past jobs and 90 reviews, all fictional. 8 of the workers work as a team of 2 to 6, and 4 past carpentry jobs ran over 2 to 5 days at a daily rate. Review tags and trust summaries of seeded workers are written by the seed, not by the AI. 27 seeded workers are ID-verified, with no stored CNIC number or photo. Seeded accounts cannot sign in.
- **Demo location**: the location screens offer "Use G-10, Islamabad", where the seeded workers are.
- **Spoken prompts** (`public/audio/`): made once with the text-to-speech model, not recorded by a person.

## Known limitations

- The screens poll every 4 to 5 seconds for new messages and job changes; there is no push channel.
- Urdu speech quality was checked with generated speech, not with a wide range of real speakers and accents.
- Media files are stored on the server's disk.
- SOS relies on the phone's own dialler and SMS app: the app sends no SMS and calls no one itself. The help panel needs the job screen to have been opened once (it keeps the job and the emergency contact on the phone); the alert reaches the team only when the phone can reach the server, and admins see it only while `/app/admin` is open.
- Location for SOS comes from the browser and needs permission; without it (or after 5 s) the message and the alert use the job address.
- The site is in English and Urdu, but text written by the AI (problem summaries, trust summaries) is English only, and the spoken prompts are Urdu only.
