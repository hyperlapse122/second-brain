# Local development

`mise run dev` starts the Vite dev server at `http://localhost:5173`. D1 runs locally under `apps/web/.wrangler`;
Workers AI and Vectorize are remote bindings, so dev calls the real account.

## Environment

The task reads the Worker's configuration from `terraform output -json brain_env` in `infra/terraform`. On a
machine without that Terraform state, export the same variables yourself and the task skips Terraform:

| Variable | Example |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | the account that holds the D1 database and Vectorize index |
| `BRAIN_HOSTNAME` | `brain.example.com` |
| `BRAIN_WORKER_NAME` | `second-brain` |
| `BRAIN_D1_ID` | the D1 database id |
| `BRAIN_OWNER_EMAIL` | the owner's sign-in email |
| `BRAIN_INBOUND_EMAIL` | optional inbound capture address |

## Secrets

Create `apps/web/.dev.vars` (gitignored) with the Worker secrets:

| Secret | How to make one |
| --- | --- |
| `OWNER_PASSWORD` | any password; sign in with it and `BRAIN_OWNER_EMAIL` |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` |
| `ENCRYPTION_KEY` | `openssl rand -base64 32` |
| `ANTHROPIC_API_KEY` | an Anthropic API key; without it, classification, Ask, and reviews are off |
| `VAPID_PRIVATE_KEY` | `openssl ecparam -name prime256v1 -genkey -noout \| openssl pkcs8 -topk8 -nocrypt`, quoted on one line with `\n` escapes |
| `GOOGLE_AGENT_CLIENT_ID`, `GOOGLE_AGENT_CLIENT_SECRET` | optional; the agent client from `infra/terraform/README.md`, with `http://localhost:<port>/api/mcp-oauth/callback` added as a redirect URI. Without it, Google Workspace MCP servers cannot sign in |
| `GH_APP_CLIENT_ID`, `GH_APP_CLIENT_SECRET` | optional; the GitHub App from `infra/terraform/README.md`. Without it, the GitHub sign-in under 설정 → 계정 cannot start |

## Owner account

The dashboard has one owner. `BRAIN_OWNER_EMAIL` (`OWNER_EMAIL` in the Worker) always decides the sign-in email;
the account page shows it read-only. The owner manages the rest under Settings → 계정:

- the display name
- the password; a change needs the current password and can sign out every other session
- passkeys, which sign in from the login page's button or from the email field's autofill
- signed-in browsers; a signed-out browser loses access within five minutes, when its cached session expires

`OWNER_PASSWORD` is a bootstrap and recovery secret, not the live password. On a password sign-in attempt, the Worker
compares an HMAC of `OWNER_PASSWORD`, keyed with `BETTER_AUTH_SECRET`, against the one it last applied. The HMAC lives
in the `settings` row `owner_password_applied`; the plaintext is never stored.

- **First sign-in.** The Worker creates the credential with `OWNER_PASSWORD` and records its HMAC.
- **Same `OWNER_PASSWORD`.** Nothing changes, so a password set on the account page survives restarts and deploys.
- **Changed `OWNER_PASSWORD`.** The Worker resets the password to the new value and signs out every session.

Rotating `BETTER_AUTH_SECRET` also changes the HMAC, so it resets the password too.

### Recover a forgotten password

1. Give the Worker a new `OWNER_PASSWORD`:
   - **Production.** Follow "Owner password recovery" in `infra/terraform/README.md`.
   - **Local dev.** Change `OWNER_PASSWORD` in `apps/web/.dev.vars` and restart `mise run dev`.
2. Sign in with the new value. That attempt applies it.

Passkeys survive the reset. Delete a lost device's passkey on the account page.

### Passkeys in local dev

The WebAuthn relying party is the hostname of `APP_ORIGIN` in production. In dev it is `localhost`, so register and
use passkeys at `http://localhost:5173`, not `127.0.0.1`. A passkey made in dev does not work in production, and
the other way round.

## Checks

From `apps/web`: `pnpm typecheck` (it generates the Worker types first), `pnpm test`, `pnpm db:check`, and `pnpm exec cf build`.

## Schema changes

Database code, including schema definitions and queries, uses Drizzle ORM only; do not add raw SQL queries. Change the
schema in `src/server/db/schema.ts` and generate a migration with `pnpm db:generate` (`drizzle-kit generate`) from
`apps/web`; do not create or edit migration SQL by hand. `pnpm db:check` verifies the generated migrations match the
schema. On a push to `main`, CI applies the migrations first and deploys the new Worker second. Between those steps the
old Worker runs on the new schema, and Drizzle names every column it selects. A migration must therefore leave
everything the deployed Worker reads in place.

- **Add** columns and tables in the same release as the code that uses them.
- **Remove or rename** a column or table in a later release, after the deployed Worker has stopped reading it.

`pnpm test` fails on a migration that contains `DROP COLUMN`, `DROP TABLE`, or `RENAME` unless the file has a
`-- contract:` line that says why the deployed Worker no longer reads what it removes. Because every migration keeps
the old Worker working, a failed Deploy step leaves the site up on the old Worker. Fix the cause and rerun the workflow.
