# Hilora Academy Backend

Production-oriented backend API for Hilora Academy, built with Node.js 24, Express 5, MongoDB/Mongoose, Redis, BullMQ, Socket.IO, LiveKit, Cloudinary and Brevo email delivery.

> **Important deployment note:** This repository can be statically checked and its dependency-free domain tests can be run without external services. A real production-readiness sign-off still requires `npm ci`, live MongoDB/Redis, valid Brevo/LiveKit/AI credentials, webhook delivery tests, and end-to-end tests in the target deployment environment. Never treat placeholder values in `.env.example` as working credentials.

## Features

- Email/OTP registration, login, Google authentication, password reset and refresh-token rotation.
- Admin approval workflow for newly registered users.
- Role-based access for `admin`, `supervisor`, `teacher`, `student` and `parent`.
- User profiles, parent/child links and admin account management.
- Courses, country/curriculum-aware learning materials, evaluations and favorites.
- Groups, recurring schedules, class sessions, timezone-aware reminders and attendance tracking.
- LiveKit room provisioning, participant JWTs and signed webhook processing.
- Subscription balances, credit ledger, idempotent renewals/adjustments and absence deductions.
- Private and staff conversations, text/voice messages, read receipts and moderation incidents.
- External-contact moderation for phone numbers, URLs and social-media/contact references.
- AI-assisted audio transcription and image text extraction through an OpenAI-compatible provider.
- Email delivery through Brevo and background processing through BullMQ.
- Socket.IO for authenticated live chat transport (not for notification persistence).
- Docker, Nginx, GitHub Actions CI and Vercel serverless entry point.

## Notifications: email only

The application does **not** create or persist in-app notification records. Chat, account, moderation, evaluation, attendance and class reminder emails are queued through the `email-queue` and delivered by the email worker using Brevo.

Socket.IO still emits chat-domain events such as `new_message`, `message_updated` and `messages_seen` to clients currently participating in a chat. These are transport events for the live chat feature, not stored notification records. The separate `chat_notification` event and the missing notification-service dependency have been removed.

Email delivery jobs are temporarily stored in Redis/BullMQ until processed; this is queue infrastructure, not an in-app notification inbox. Configure Redis persistence/availability and Brevo credentials for reliable delivery.

## Requirements

- Node.js 24.x (the production Docker image uses `node:24-alpine`).
- npm compatible with the Node.js release.
- MongoDB replica set or MongoDB Atlas deployment. Subscription credit changes use MongoDB transactions.
- Redis reachable by both the API and BullMQ workers.
- Brevo SMTP API account and a verified sender.
- LiveKit project/server for real classrooms and signed webhooks.
- An OpenAI-compatible API provider with audio transcription and vision/chat-completions support if raw audio/image analysis is enabled.
- Cloudinary credentials for uploaded avatars and learning materials.

## Setup

1. Copy the example environment file:

   ```bash
   cp .env.example .env
   ```

2. Set real secrets and service URLs in `.env`. Never commit `.env`.
3. Install dependencies:

   ```bash
   npm ci
   ```

4. Run the API and workers:

   ```bash
   npm run dev
   ```

   or:

   ```bash
   npm start
   ```

The server connects to MongoDB and Redis, initializes Mongoose indexes, starts BullMQ workers and Socket.IO, schedules recurring timezone/attendance jobs, then starts accepting HTTP requests. Startup fails rather than serving requests when required database/Redis connections fail. The `api/index.js` Vercel adapter only initializes database/Redis for HTTP requests; it does not run the long-lived BullMQ workers or recurring scheduler. Do not use the serverless adapter as the only production process when email/attendance queues are required—run `server.js` as a long-running service or deploy a dedicated worker process alongside the serverless API.

## Environment variables

| Variable                                                               |         Required | Purpose                                                                                         |
| ---------------------------------------------------------------------- | ---------------: | ----------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                             |              Yes | `development`, `test` or `production`.                                                          |
| `PORT`, `HOST`                                                         |               No | HTTP bind address; defaults to `5000` and `0.0.0.0`.                                            |
| `MONGODB_URI`                                                          |       Production | MongoDB connection string. Use a replica-set-capable deployment for transactions.               |
| `REDIS_URL`                                                            |       Production | Redis URL (`redis://` or `rediss://`). Used by sessions, rate limits and BullMQ.                |
| `JWT_ACCESS_SECRET`                                                    |              Yes | Access-token signing secret.                                                                    |
| `JWT_SECRET_REFRESH`                                                   |              Yes | Separate refresh-token/session secret.                                                          |
| `JWT_ACCESS_EXP`, `JWT_REFRESH_EXP_DAYS`                               |               No | Access and refresh lifetimes.                                                                   |
| `DEV_ALLOWED_ORIGINS`                                                  |               No | Comma-separated development origins.                                                            |
| `PROD_ALLOWED_ORIGINS`                                                 |       Production | Comma-separated trusted HTTPS origins.                                                          |
| `BREVO_API_KEY`                                                        |       Production | Brevo API key for email delivery.                                                               |
| `BREVO_SENDER_NAME`, `BREVO_SENDER_EMAIL`                              |       Production | Verified Brevo sender identity.                                                                 |
| `OTP_TTL`                                                              |               No | OTP lifetime in seconds.                                                                        |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |      For uploads | Cloudinary upload credentials.                                                                  |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                             | For Google login | Google OAuth client credentials.                                                                |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`                 |   For classrooms | LiveKit server connection and token signing.                                                    |
| `LIVEKIT_WEBHOOK_SECRET`                                               |     For webhooks | LiveKit webhook signing secret. If omitted, the API secret is used as the configured fallback.  |
| `AI_SERVICE_URL`                                                       |           For AI | OpenAI-compatible API base URL, e.g. `https://api.openai.com/v1` or Groq's compatible base URL. |
| `AI_SERVICE_API_KEY` or `GROQ_API_KEY`                                 | For raw media AI | Provider API key. Use the key matching `AI_SERVICE_URL`.                                        |
| `AI_STT_MODEL`                                                         |               No | Audio transcription model; defaults to `whisper-1` (or Groq default when using `GROQ_API_KEY`). |
| `AI_VISION_MODEL`                                                      |               No | Vision-capable chat completion model; defaults to `gpt-4o-mini`.                                |
| `SUBSCRIPTION_DEFAULT_DAYS`                                            |               No | Default admin renewal period.                                                                   |
| `SUBSCRIPTION_SESSION_CREDITS_PER_CYCLE`                               |               No | Default credits granted by admin renewal.                                                       |
| `MONTHLY_ABSENCE_LIMIT`                                                |               No | Monthly absence allowance before balance deduction.                                             |

See `.env.example` for the complete variable list and placeholder values.

## API documentation

- OpenAPI YAML: `openapi.yaml`
- Swagger UI: `GET /api-docs`
- OpenAPI JSON: `GET /openapi.json`
- OpenAPI YAML served by the app: `GET /openapi.yaml`
- API base path: `/api/v1`
- Health check: `GET /api/v1/health`

The OpenAPI document follows the mounted Express route table. It documents the public/authenticated routes, expected request shapes, role boundaries, webhook authentication and the important LiveKit/AI behavior. Joi schemas and controllers remain the runtime source of truth; update the OpenAPI document whenever a route or validation contract changes.

## Main route groups

| Prefix                | Purpose                                                                   |
| --------------------- | ------------------------------------------------------------------------- |
| `/auth`               | Registration, OTP, login, Google login, refresh and session management.   |
| `/users`              | Current profile, children, user management, approvals and unbanning.      |
| `/chats`              | Conversations, messages, read receipts and moderation administration.     |
| `/academicEngagement` | Courses, materials, evaluations and favorites.                            |
| `/scheduleAttendance` | Groups, class sessions, joining/leaving and attendance.                   |
| `/livekit`            | Room provisioning, participant tokens and signed provider webhooks.       |
| `/ai`                 | Session AI monitoring configuration and submitted media analysis.         |
| `/subscriptions`      | Balance, admin renewals, credit ledger adjustments and session extension. |

## Authentication and account approval

- Protected REST routes use `Authorization: Bearer <accessToken>`.
- Refresh tokens are stored in an HTTP-only cookie named `refreshToken`.
- Newly registered accounts are created as `pending_approval`; the admin approval flow changes account status before protected access is allowed.
- Access tokens are checked against the active Redis session and the current MongoDB account status.
- Production JWT access and refresh secrets must be different and at least 32 characters long.

## Chat and moderation flow

1. A participant must belong to the conversation to join it or read/send messages.
2. Text and voice transcripts are scanned for phone numbers, URLs and external contact/social-platform details.
3. Violations are blocked and queued for moderation enforcement. Moderation jobs use stable queue/incident identifiers to avoid duplicate incident records during retries.
4. Account bans update the user record, revoke Redis sessions, disconnect active sockets where possible and send an email.
5. A class-level moderation ban is persisted on the class session, the participant is removed from LiveKit when possible, and future token requests/webhook re-joins are rejected.
6. Message emails are sent to active recipient accounts with email addresses. No in-app notification document is written.

## LiveKit flow

1. Admin/supervisor may provision a room through `/livekit/rooms/{sessionId}/provision`.
2. Admin or the assigned teacher starts a class through `/scheduleAttendance/sessions/{id}/start`. This provisions/verifies a real room and schedules the finalization job.
3. An assigned participant requests a token through `/livekit/sessions/{sessionId}/token` or `/scheduleAttendance/sessions/{id}/join`.
4. LiveKit signs and sends webhooks to `/api/v1/livekit/webhook`. The API verifies the JWT and raw-body hash before processing events.
5. `participant_joined` and `participant_left` events are the source of truth for actual join/leave timestamps. The REST join/leave endpoints do not fabricate attendance.
6. `room_finished` triggers attendance finalization. Credit deductions use the same per-session/per-student idempotency key across both finalizers.

**Recording limitation:** The current room provisioner does not start Egress. `recordingStatus` changes to `recording` only after an actual `egress_started` webhook. A production Egress deployment still needs a configured durable output destination (for example S3-compatible storage), Egress credentials and an end-to-end test.

## AI media processing

`POST /api/v1/ai/analyze` accepts text already extracted by a trusted upstream service, or raw base64 audio/image data. Raw audio uses the configured provider's `/audio/transcriptions` endpoint; raw images use `/chat/completions` with a vision model. Provider errors return an error instead of silently pretending the analysis succeeded.

A LiveKit `track_published` webhook contains track metadata, not the actual audio/video bytes. Consequently, the current webhook handler does not claim that a track event was analyzed. Automatic live-stream STT/OCR requires a separate media ingestion/egress pipeline that forwards frames/audio to the AI endpoint. Configure and test that pipeline before advertising automatic in-call monitoring.

## Subscription and credit rules

- Subscription renewals and credit changes are written to `SubscriptionLedger` and executed transactionally.
- Operations accept an idempotency key; automatic absence deductions share the same key between scheduled and finalization workers.
- The current renewal endpoint is an admin operation. It does not charge a card or confirm payment.
- Automatic paid renewal requires a payment provider/webhook integration. `autoRenew` is a stored preference and must not be interpreted as successful payment capture.

## Background jobs and time zones

BullMQ queues are defined in `src/queues/files.queue.js`; workers live in `src/workers/`. Email delivery uses `email-queue`. Recurring daily schedule checks and attendance monitoring are scheduled from `server.js`. Class reminders use each user's stored timezone where applicable. Queue job IDs must not contain `:` because BullMQ reserves that character in custom job IDs.

## Tests and checks

```bash
npm test
npm run check
npm run lint
```

`npm test` runs the dependency-free unit tests for attendance rules and moderation text normalization/detection. The CI workflow also installs dependencies, checks syntax, runs Biome, validates OpenAPI parsing and builds the production Docker image.

For a real deployment, additionally test:

- MongoDB replica-set transactions and all Mongoose indexes.
- Redis session rotation, rate-limit storage, queue retry and graceful shutdown.
- Brevo email delivery for OTP, password reset, chat, moderation, evaluation, attendance and reminders.
- LiveKit room create/list, token join, webhook signature verification, participant join/leave, room finish and Egress callbacks.
- AI provider audio transcription and image OCR with supported MIME types and maximum payload sizes.
- Subscription concurrency: simultaneous deductions/renewals with duplicate idempotency keys.
- Role isolation for student, parent, teacher, supervisor and admin endpoints.

## Docker

Build and run the production image after setting the required environment variables:

```bash
docker compose up --build -d
```

The production Dockerfile runs as a non-root user and exposes port `5000`. The Compose and Nginx configurations are templates: review hostnames, TLS termination, Redis/MongoDB networking, secrets and health checks for your deployment before exposing the service publicly.

## Project structure

```text
api/                    Vercel serverless entry point
src/config/             Environment, constants and CORS configuration
src/controllers/        HTTP request handlers
src/db/                 MongoDB connection lifecycle
src/middlewares/        Authentication, validation, upload and security middleware
src/models/             Mongoose schemas and indexes
src/queues/             BullMQ queue definitions and queue factory
src/redis/              Redis client, OTP and session/token services
src/routes/             Express route registration
src/services/           Domain services and provider integrations
src/socket/             Socket.IO authentication and chat events
src/validation/         Joi request schemas
src/workers/            BullMQ background workers
test/                   Node.js built-in test suite
openapi.yaml            OpenAPI contract
server.js               API, workers and graceful shutdown bootstrap
```

## Security notes

- Keep `.env`, provider credentials, database URLs and JWT secrets out of source control.
- Use TLS for production API, Redis, LiveKit and AI provider connections.
- Restrict MongoDB/Redis network access and use least-privilege credentials.
- Configure request size limits, Cloudinary upload restrictions and production CORS origins.
- Verify LiveKit webhook signatures against the exact raw request body.
- Review retention and privacy requirements before enabling classroom recording or sending message content to an external AI provider.
