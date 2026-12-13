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

## Checks

From `apps/web`: `pnpm exec cf workers types`, then `pnpm typecheck`, `pnpm test`, and `pnpm exec cf build`.
