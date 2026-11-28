# Event Manager

Invitation-only guest lists, RSVP and door check-in.
BUE 26CSCN29H Cloud Computing and Cloud Security, Group 6.

## Run it on your PC

Needs Node.js 20+ and a Postgres database (Neon, or a local Docker Postgres).

```bash
npm install
cp .env.example .env          # then fill in DATABASE_URL, MIGRATION_DATABASE_URL, EM_APP_DB_PASSWORD, JWT_SECRET, GEOAPIFY_API_KEY
npm run migrate               # creates the tables and the restricted em_app role
npm run dev                   # API on http://localhost:3000, pages on http://localhost:8080
```

- Organizer: http://localhost:8080/organizer/
- Staff: http://localhost:8080/staff/
- Health: http://localhost:3000/api/health
- Emails are written to `dev/outbox/*.html` (set `DEV_SEND_REAL_EMAIL=true` and `BREVO_API_KEY` to send real ones).
- Without Floci, rate limits and idempotency keys are kept in memory and SNS/SQS messages are delivered in-process.

Local Docker Postgres instead of Neon:

```bash
docker run -d --name em-postgres -e POSTGRES_PASSWORD=postgres -p 5433:5432 postgres:16
# .env:
# MIGRATION_DATABASE_URL=postgresql://postgres:postgres@localhost:5433/postgres
# DATABASE_URL=postgresql://em_app:<EM_APP_DB_PASSWORD>@localhost:5433/postgres
# DB_SSL=disable
```

## Deploy on Floci (the cloud version used for the demo)

Needs Docker Desktop, Git Bash, the AWS CLI and a filled `.env` (see the variables below).

```bash
docker compose -f infra/floci/docker-compose.yml up -d   # Floci = local AWS (Lambda, API Gateway, S3, SQS, SNS, DynamoDB, Secrets Manager, CloudWatch)
npm run migrate                                           # tables + restricted em_app role on Neon (once per database)
bash infra/run-floci.sh                                   # creates every AWS resource (scripts in infra/services/01..12)
bash infra/check.sh                                       # 70 automatic checks, all must PASS
```

- Website: http://em-frontend.s3-website-us-east-1.localhost:4566/
- API health: printed at the end of `run-floci.sh` (`.../restapis/<id>/prod/_user_request_/api/health`)
- Floci console: http://localhost:4566/_floci/ui
- Public HTTPS link for others: start two Cloudflare tunnels (see `infra/services/13-public-link.sh`), put the
  two `https://...trycloudflare.com` addresses in `.env` as `PUBLIC_API_URL` and `PUBLIC_WEB_URL`, then run
  `bash infra/services/13-public-link.sh`.
- Monitoring evidence: `npm run monitoring` (failed-login metric and alarm). Security tests:
  `node tests/security/abdelaziz-security-tests.js`.
- Never run `docker compose down -v`: it deletes all Floci data.

## Environment variables

Copy `.env.example` to `.env`. `.env` is git-ignored and must never be committed; `.env.example` holds placeholders only.
On Floci the secret values are copied into AWS Secrets Manager (`infra/services/05-secrets.sh`) and the Lambda
functions receive only the secret names.

| Variable | Required | What it is | Where to get it |
|-|-|-|-|
| `DATABASE_URL` | yes | App connection, user `em_app`, `sslmode=verify-full` | Neon pooled host + `EM_APP_DB_PASSWORD` |
| `MIGRATION_DATABASE_URL` | yes | Owner connection, used only by `npm run migrate` | Neon dashboard > Connect (role `neondb_owner`) |
| `EM_APP_DB_PASSWORD` | yes | Password set on the `em_app` role (16+ characters) | Generate: `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"` |
| `JWT_SECRET` | yes | HS256 signing key (32+ characters) | Generate as above with 32 bytes |
| `TURNSTILE_SECRET_KEY` | yes | Cloudflare Turnstile secret | Test key `1x0000000000000000000000000000000AA` (always passes) or dash.cloudflare.com |
| `GEOAPIFY_API_KEY` | yes | Venue address check when saving an event | myprojects.geoapify.com (free) |
| `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` | for real emails | Transactional email (invitations, confirmations) | brevo.com > SMTP & API (free) |
| `PUBLIC_API_URL`, `PUBLIC_WEB_URL` | for the public link | Cloudflare tunnel addresses | `cloudflared tunnel --url ...` |
| `TURNSTILE_SITE_KEY` | no | Public site key for the widget (test key used when empty) | dash.cloudflare.com |
| `ALERT_EMAIL` | no | Email subscribed to the security alarms topic | your address |
| others | no | Ports, log level, dev options, AWS names | defaults in `.env.example` work |

## Tests

```bash
npm run dev      # in one terminal
npm test         # in another: runs the four Postman collections in tests/postman with newman
```

The Postman collections read invitation links from the dev-only email outbox, so they run against the local
dev server. The deployed system is tested with `infra/check.sh`, `npm run monitoring` and `tests/security/`.

## Layout

| Folder | What | Owner |
|-|-|-|
| `shared/` | app factory (middleware order), errors, logger, db pool, validation, secrets, audit log, messaging | all |
| `shared/middleware/` | authenticate (JWT), invitation token, authorize (ownership), validate, rate limit | all |
| `services/auth` | register, login, staff setup, `/api/auth/me` | Abdelaziz |
| `services/events` | events, guest list (manual, pasted CSV, S3 CSV), plus-ones, staff, emails, scheduler | Osama |
| `services/rsvp` | guest RSVP, waitlist, capacity, organizer RSVP views | Abdelaziz |
| `services/checkin` | door list, check-in/undo, live attendance, report | Adham |
| `db/` | migrations (`001_schema.sql`, `002_app_role.sql`) and `migrate.js` | Adham |
| `frontend/` | organizer, staff and guest pages (vanilla HTML/CSS/JS) | Osama, Adham |
| `infra/` | Floci setup, one script per AWS service, IAM policies (one per function), checks | Osama (IAM policies: Abdelaziz, Adham) |

Each service has `index.js` (its routers, mounted by `dev-server.js`) and `lambdas/` (the Lambda handlers: `api.js` through serverless-http, plus the background functions).
