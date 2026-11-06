# Sotto

*sotto voce* — ehrliche Antworten, bewusst verrauscht veröffentlicht.

Sotto is an open-source platform for anonymous group surveys. Participants are invited by e-mail and can answer exactly once. Answers are submitted without any link to the participant's login, only noised aggregates are published, and raw answers are deleted when a survey is frozen. Results are only released once enough people have answered. What this does not protect against is listed below.

## Security Model

Sotto uses **Blind RSA Signatures** (RFC 9474, RSABSSA-SHA384-PSS-Deterministic) to separate the right to answer from the answer itself:

1. A participant redeems their invitation — the server marks it as used.
2. The browser blinds a random token and sends it to the server.
3. The server signs the blinded token without seeing the original.
4. The browser unblinds the signature and submits the answer in a separate request after a random delay of 1 to 30 seconds, without session cookie or referrer. The server can verify the signature but cannot match it to the signing request.

Additional guarantees:

- **Dual databases.** Identities and answers live in two separate PostgreSQL databases (separate credentials and Docker networks, same host) with no foreign keys or shared connection.
- **Differential privacy.** The survey creator picks an ε per survey (2 to 8 in steps of 0.5, default 6) when creating it. Published results are noised accordingly and shown with a ± margin. There is no cell suppression and no export.
- **Pooled writes.** While a survey runs, answers are held in server memory and written to the answer database only in bundles of at least 3, in shuffled order, so the database holds no per-answer timing.
- **Raw answers are deleted at freeze.** Freezing requires at least 10 answers in total, counting those still waiting in the pool. That remainder is counted in memory and never written. Freezing writes the noised snapshot, then deletes the raw responses, the used signatures and the signing grants.
- **Invitee names are visible.** The creator enters a name per invitee and everyone in the survey can see who was invited. That a person was invited is not hidden, only which answer is theirs.

### Not protected

- While a survey is open, its answers sit in the answer database without names but un-noised. Anyone with access to the database who knows traits of a person can recognise that person's answer. After the freeze they are deleted.
- Deleted rows can be recovered forensically until the disk space is overwritten, also after the freeze. Backups of the answer database taken while a survey was open contain raw answers (see Backups).
- An operator who modifies the served code or reads the server's memory live. Only comparing the running build with the source and trust in the operation help against that.
- Invitees who collude with the creator. The visible invitee list exposes strangers but does not prevent collusion; the noise limits what colluders learn about the others.
- Signing and submission usually come from the same IP address. Sotto stores no IP addresses and the web server keeps no access log, but that is an operational promise, not a cryptographic one.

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

- **One server process.** The pool of open answers lives in the memory of the web process. Do not run several instances or a cluster.
- **Deploy only while no survey is open.** A restart loses the answers still waiting in the pool, usually up to 2 per open survey, until the affected participants open the survey or results page again; their browser then resubmits automatically.
- **`ADDRESS_HEADER=X-Real-IP`** behind a reverse proxy, so the app reads the client address from the proxy header (set in `docker-compose.prod.yml`).
- **`access_log off`** for the Sotto site in nginx (see `deploy/nginx-sotto.conf`); access logs would add per-request timing next to the pooled writes.
- **Database rights.** The answer database user needs the rights for `VACUUM` and `CHECKPOINT` after a freeze. The `postgres` image's `POSTGRES_USER` is a superuser and has them.

### Backups

Both databases use named Docker volumes (`identity-data`, `answer-data`). Back them up with:

```bash
docker compose exec sotto-identity-db pg_dump -U sotto sotto_identity > identity-backup.sql
docker compose exec sotto-answer-db pg_dump -U sotto sotto_answer > answer-backup.sql
```

A full answer-database backup taken while a survey is open contains its raw answers, and they outlive the freeze in that backup. So while any survey is open, either do not back up the answer database or back up only the tables without answers:

```bash
docker compose exec sotto-answer-db pg_dump -U sotto -t surveys -t result_snapshots -t survey_public_keys sotto_answer > answer-backup.sql
```

Delete older full answer-database backups after each freeze.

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
