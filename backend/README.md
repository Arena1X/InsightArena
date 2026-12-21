# InsightArena — Backend

NestJS REST API powering the InsightArena prediction market platform. Handles authentication, market management, predictions, leaderboards, competitions, analytics, and Soroban contract orchestration on the Stellar network.

---

## Tech Stack

| Layer           | Technology            |
| --------------- | --------------------- |
| Framework       | NestJS 11             |
| Language        | TypeScript 5          |
| Database        | PostgreSQL + TypeORM  |
| Auth            | JWT + Passport        |
| Blockchain      | Stellar SDK + Soroban |
| Package Manager | pnpm 9                |
| Testing         | Jest                  |
| Docs            | Swagger / OpenAPI     |

---

## Prerequisites

- Node.js 20+
- pnpm 9 — `npm install -g pnpm`
- PostgreSQL (local or Docker)
- Make

---

## Getting Started

```bash
# 1. Install dependencies
pnpm install

# 2. Configure environment
cp .env.example .env
# Edit .env with your DB credentials and secrets

# 3. Run database migrations
pnpm run migration:run

# 4. Start in development mode
pnpm run start:dev
```

API base URL: `http://localhost:3000/api/v1`  
Swagger UI: `http://localhost:3000/api/v1/docs`  
OpenAPI JSON: `http://localhost:3000/api/v1/docs-json`

---

## Environment Variables

| Variable              | Description                       |
| --------------------- | --------------------------------- |
| `DATABASE_URL`        | PostgreSQL connection string      |
| `JWT_SECRET`          | JWT signing secret (min 32 chars) |
| `JWT_EXPIRES_IN`      | Token expiry e.g. `7d`            |
| `STELLAR_NETWORK`     | `testnet` or `mainnet`            |
| `SOROBAN_CONTRACT_ID` | Deployed contract ID              |
| `PORT`                | Server port (default `3000`)      |

See `.env.example` for the optional variables and their defaults.

### Request body size limits

Request bodies over `MAX_REQUEST_BODY_SIZE` (default `100kb`) are rejected with `413` before they are parsed. Override the limit per route with `REQUEST_BODY_SIZE_OVERRIDES`, a comma-separated list of `[METHOD ]/path=size` entries:

```bash
REQUEST_BODY_SIZE_OVERRIDES=POST /admin/markets/bulk-import=5mb,/webhooks/*=256kb
```

- Paths omit the `/api/v1` prefix. `:id` matches one path segment; a trailing `/*` matches everything below.
- Sizes accept `b`, `kb` or `mb`. An override can raise or lower the default.
- The first matching entry wins, so list specific routes before wildcards.
- Malformed values stop the app from starting.

---

## Scripts

```bash
pnpm run start:dev     # Development with watch mode
pnpm run start:prod    # Production
pnpm run build         # Compile TypeScript
pnpm run lint          # Run ESLint (auto-fix)
pnpm run test          # Run unit tests
pnpm run test:cov      # Run tests with coverage
pnpm run test:e2e      # Run end-to-end tests
pnpm run format        # Format with Prettier
pnpm run swagger:export # Export OpenAPI spec and static API reference to docs/
pnpm run docs:generate # Alias for swagger:export
pnpm run docs:verify   # Validate OpenAPI spec and static docs generation
```

---

## API Documentation & Reference

InsightArena maintains a browsable, offline-capable static API reference in `docs/`:

- **Static HTML Reference**: Open `docs/index.html` in your browser.
- **OpenAPI 3.0 Spec**: `docs/openapi.json` (and `backend/docs/openapi.json`).
- **Live Swagger UI**: Accessible at `http://localhost:3000/api/v1/docs` when the app is running.

To regenerate the documentation after updating endpoints or DTOs:

```bash
pnpm run swagger:export
```

See [docs/README.md](../docs/README.md) for full instructions on regenerating and verifying the API reference.

---

---

## Database Migrations

```bash
# Run all pending migrations
pnpm run migration:run

# Generate a new migration from entity changes
pnpm run migration:generate -- src/migrations/MigrationName

# Revert the last migration
pnpm run migration:revert
```

---

## Project Structure

```
src/
├── auth/           # JWT authentication and wallet verification
├── users/          # User profiles and management
├── markets/        # Prediction market CRUD and lifecycle
├── predictions/    # Prediction submission and resolution
├── leaderboard/    # Rankings and scoring
├── competitions/   # Competition management
├── analytics/      # Platform analytics and history
├── achievements/   # User achievement tracking
├── admin/          # Admin controls and moderation
├── health/         # Health check endpoint
├── common/         # Guards, decorators, interceptors, filters
└── config/         # Environment validation and TypeORM config
```

---

## Health Check

```bash
curl http://localhost:3000/api/v1/health
```

Returns `200 OK` when the service, database, and disk are healthy. Returns `503` otherwise.

---

## CI

Before committing, run the full pipeline locally:

```bash
make ci
```

This runs lint → test → build in sequence. See [CONTRIBUTING.md](.github/CONTRIBUTING.md) for the full guide.

---

## Contributing

See [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md).
