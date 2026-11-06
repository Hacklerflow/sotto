# Sotto

*sotto voce* — ehrliche Antworten, kryptografisch geschützt.

Sotto is an open-source platform for anonymous group surveys. Participants are invited by e-mail, can answer exactly once, and nobody — not even the operator — can link an answer to a person. Results are only released once enough people have answered.

## Security Model

Sotto does not rely on trust. It uses **Blind RSA Signatures** (RFC 9474, RSABSSA-SHA384-PSS-Deterministic) to mathematically separate identity from response:

1. A participant redeems their invitation — the server marks it as used.
2. The browser blinds a random token and sends it to the server.
3. The server signs the blinded token without seeing the original.
4. The browser unblinds the signature and submits the answer on a fresh connection — no session cookie, no referrer, no correlation.

Additional guarantees:

- **Dual databases.** Identities and answers live in two physically separate PostgreSQL instances with no foreign keys or shared connection.
- **Differential privacy.** The survey creator picks an ε per survey (2 to 8 in steps of 0.5, default 6) when creating it. Published results are noised accordingly and shown with a ± margin. There is no cell suppression and no export.
- **Pooled writes.** While a survey runs, answers are held in server memory and written to the answer database only in bundles of at least 3, in shuffled order, so the database holds no per-answer timing.
- **Raw answers are deleted at freeze.** Freezing first writes any answers still waiting in the pool and requires at least 10 answers in total. It writes the noised snapshot, then deletes the raw responses, the used signatures and the signing grants.
- **Invitee names are visible.** The creator enters a name per invitee and everyone in the survey can see who was invited. That a person was invited is not hidden, only which answer is theirs.

See [`/trust`](src/routes/trust/+page.svelte) for the plain-language explanation and [`/trust/expert`](src/routes/trust/expert/+page.svelte) for the full technical architecture.

## Tech Stack

SvelteKit 3 (Svelte 5, runes), TypeScript strict, Drizzle ORM, 2× PostgreSQL, `@cloudflare/blindrsa-ts` v0.4.4, ECharts, Vitest.

## Quick Start

```bash
# Production (Docker Compose)
export IDENTITY_DB_PASSWORD=<choose-a-strong-password>
export ANSWER_DB_PASSWORD=<choose-a-different-strong-password>
docker compose up -d
```

The app is served through the bundled Caddy reverse proxy (see `Caddyfile` and `docker-compose.yml`).

```bash
# Local development
npm install
npm run dev
npm test    # needs the two databases from docker compose
```

The test setup defaults to `postgres://sotto:sotto-dev@localhost:5433/sotto_identity` and `.../localhost:5434/sotto_answer`; override with `IDENTITY_DB_URL` and `ANSWER_DB_URL`.

## Deployment

### Environment Variables

| Variable | Required | Description |
|---|---|---|
| `IDENTITY_DB_PASSWORD` | yes | Password for the identity database |
| `ANSWER_DB_PASSWORD` | yes | Password for the answer database |
| `SOTTO_DOMAIN` | no | Public domain (default: `localhost`). Caddy auto-provisions TLS for real domains. |
| `ADMIN_SECRET` | yes | Bearer token for admin API access |
| `BUILD_HASH` | no | Git commit hash, shown on `/trust/expert` for transparency |

### Production

```bash
export IDENTITY_DB_PASSWORD=$(openssl rand -base64 32)
export ANSWER_DB_PASSWORD=$(openssl rand -base64 32)
export SOTTO_DOMAIN=survey.example.com
export ADMIN_SECRET=$(openssl rand -base64 32)

docker compose up -d
```

Docker Compose starts four services:

- **sotto-web** — SvelteKit app (port 3000, internal). Runs Drizzle migrations on startup.
- **sotto-identity-db** — PostgreSQL 16 for identities (port 5433 on localhost for debugging).
- **sotto-answer-db** — PostgreSQL 16 for answers (port 5434 on localhost for debugging).
- **sotto-caddy** — Caddy reverse proxy (ports 80/443). Automatic TLS when `SOTTO_DOMAIN` is a real domain.

The two database services are on separate Docker networks (`identity-net`, `answer-net`). The web app is the only service connected to both.

### Operational requirements

- **One server process.** The pool of open answers lives in the memory of the web process. Do not run several instances or a cluster. A restart loses open answers; clients notice via the status endpoint and resubmit.
- **`ADDRESS_HEADER=X-Real-IP`** behind a reverse proxy, so the app reads the client address from the proxy header (set in `docker-compose.prod.yml`).
- **`access_log off`** for the Sotto site in nginx (see `deploy/nginx-sotto.conf`); access logs would add per-request timing next to the pooled writes.
- **Database rights.** The answer database user needs the rights for `VACUUM` and `CHECKPOINT` after a freeze. The `postgres` image's `POSTGRES_USER` is a superuser and has them.

### Backups

Both databases use named Docker volumes (`identity-data`, `answer-data`). Back them up with:

```bash
docker compose exec sotto-identity-db pg_dump -U sotto sotto_identity > identity-backup.sql
docker compose exec sotto-answer-db pg_dump -U sotto sotto_answer > answer-backup.sql
```

## Architecture

```
┌─────────────┐          ┌──────────────┐
│ Identity DB │          │  Answer DB   │
│  (port 5433)│          │ (port 5434)  │
│             │          │              │
│ invitations │          │ surveys      │
│ emails      │   no FK  │ public keys  │
│ groups      │◄────────►│ responses    │
│ sessions    │          │ snapshots    │
└─────────────┘          └──────────────┘
```

- The **identity DB** knows who may participate. The **answer DB** knows what was answered.
- The only function that reads both is `getSurveyProgress()` — it returns counts, never associations.
- Answer tables carry no timestamps, user references, or ordering columns.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## License

Sotto is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). If you run a modified version as a network service, you must offer its source code to its users.
