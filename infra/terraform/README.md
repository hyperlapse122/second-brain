# Second Brain infrastructure

Terraform creates everything the Worker needs in one Cloudflare account and wires it into GitHub Actions. To move
the project to another account or domain, change only the variables in `terraform.tfvars`.

## What it manages

| Resource | Purpose |
| --- | --- |
| D1 `<worker_name>-db` | Relational data |
| Vectorize `<worker_name>-vectors` | 1024-dimension cosine index plus a `workspace_id` metadata index. Created by `scripts/vectorize.sh` because the provider has no Vectorize resource. The script skips what exists. |
| `random_*`, `tls_private_key` | `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, `OWNER_PASSWORD` (unless you set it), and the VAPID key (ECDSA P-256, PKCS#8 PEM) |
| GitHub Actions secrets and variables | Everything `.github/workflows/deploy.yml` reads |

The Worker itself, its custom domain, its cron triggers, and its email rule are deployed by `cf deploy`, not Terraform.

`infra/bootstrap.sh` mints two account API tokens from your `cf auth login` session. An OAuth session cannot mint
a token that mints tokens, so the CI token is minted here and Terraform only stores it as an Actions secret.

| Token | Account permissions | Zone permissions (one zone) |
| --- | --- | --- |
| `second-brain-terraform` | Workers Scripts, D1, Workers KV Storage, Vectorize: Write; Account Settings: Read | Zone Read, Workers Routes Write |
| `second-brain-ci` | Workers Scripts Write, D1 Write, KV Read, Vectorize Read, Account Settings Read, Email Routing Account Rules Read | Zone Read, Workers Routes Write, Email Routing Rules Write |

## Prerequisites

- `mise install` (Terraform, `cf`), plus `gh` and `jq` from your package manager.
- `cf auth login` and `gh auth login`.
- A DNS zone in the target Cloudflare account.

## First apply

1. Mint the tokens. The script writes `infra/terraform/.cf-token` and `infra/terraform/ci-token.auto.tfvars`, both
   gitignored. The `infra:*` tasks read `.cf-token`.

   ```sh
   infra/bootstrap.sh <account-id> <zone-name>
   ```

2. Configure variables.

   ```sh
   cp infra/terraform/terraform.tfvars.example infra/terraform/terraform.tfvars
   export TF_VAR_anthropic_api_key=sk-ant-...   # or put it in a gitignored *.auto.tfvars
   ```

3. Review and apply. The tasks export `GITHUB_TOKEN` from `gh auth token`.

   ```sh
   mise run infra:plan
   mise run infra:apply
   ```

4. Read the generated dashboard password. Sign in with `owner_email` and this password.

   ```sh
   terraform -chdir=infra/terraform output -raw owner_password
   ```

5. Push to `main`. The workflow applies D1 migrations and deploys. `mise run deploy` does the same from your machine.

The first deploy attaches `hostname` as a Workers custom domain. Cloudflare creates the DNS record, so the name must
not already have one.

## Variables

| Name | Default | Notes |
| --- | --- | --- |
| `account_id` | | Target account |
| `hostname` | | For example `brain.example.com` |
| `worker_name` | `second-brain` | Prefix for resource names |
| `github_repository` | | `owner/name` |
| `inbound_email` | `""` | Empty disables inbound email |
| `anthropic_api_key` | | Sensitive. Use `TF_VAR_anthropic_api_key`. |
| `owner_email` | | Dashboard sign-in email. Becomes the Worker's `OWNER_EMAIL` |
| `owner_password` | `""` | Empty generates one |
| `ci_api_token` | | Sensitive. Written by `infra/bootstrap.sh` |
| `google_client_id`, `google_client_secret` | | Required. Google OAuth client that syncs Drive, Docs, and Sheets. See [Google OAuth clients](#google-oauth-clients) |
| `google_agent_client_id`, `google_agent_client_secret` | | Required. Google OAuth client for Google Workspace MCP servers. See [Google OAuth clients](#google-oauth-clients) |
| `github_app_client_id`, `github_app_client_secret` | | Required. GitHub App that syncs issues, pull requests, and discussions. See [GitHub App](#github-app) |

## Google OAuth clients

The Worker signs in to Google with two OAuth clients in the Google Cloud project `bamboo-analyst-517802-v6` (Second
Brain), which personal mode setup created. Google's Workspace MCP servers reject a client that is not marked as an
AI agent, and Google asks that an agent client serve nothing else, so the sync and the MCP servers use separate
clients. Google offers no dynamic client registration and no API to create these clients, so create them in the
console:

1. Open [personal mode setup](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp&clientType=web&isAgent=true&project=bamboo-analyst-517802-v6)
   and create the agent client. Personal mode needs no consent screen or app verification, but only your own Google
   account can sign in.
   - Application type: **Web application**.
   - Authorized redirect URI: `https://<hostname>/api/mcp-oauth/callback`.
   - Keep **Use this client for an AI-powered agent** selected.
2. In [Clients](https://console.cloud.google.com/auth/clients/create?project=bamboo-analyst-517802-v6), create the sync
   client.
   - Application type: **Web application**.
   - Authorized redirect URI: `https://<hostname>/api/integration-oauth/callback`.
   - Leave **Use this client for an AI-powered agent** cleared.
3. Put the IDs and secrets in a gitignored `google.auto.tfvars`, then run `mise run infra:apply`.

The sync client powers Settings → 연결 → Google Drive. The owner signs in once per Drive connection; the Worker asks
for the read-only Drive scope with offline access and keeps the refresh token encrypted in the database. Enable the
Google Drive API in the Cloud project for the sync to work.

**Refresh token lifetime.** While the OAuth app's publishing status is **Testing**, Google expires its refresh tokens
after 7 days, so the Drive connection drops to 로그인 필요 once a week and the owner has to sign in again. To stop that,
open Google Auth platform → Audience and choose **Publish app** (status **In production**). A sensitive scope such as
Drive read access shows an "unverified app" warning on the consent screen until the app is verified, which the owner
can click through for their own account. A rejected refresh token (`invalid_grant`) always shows the same 로그인 필요
state.

To add a Google Workspace MCP server, go to Settings → 도구 and choose OAuth with a server URL such as
`https://drivemcp.googleapis.com/mcp/v1`, `https://docsmcp.googleapis.com/mcp/v1`, or
`https://sheetsmcp.googleapis.com/mcp/v1`. With the scope left empty, the Worker asks only for the read-only
scopes that the server lists.

## GitHub App

설정 → 계정 → 외부 계정 signs the owner in to GitHub, once for every workspace, through a GitHub App. The deployed one is
[H82 Second Brain](https://github.com/settings/apps/h82-second-brain), owned by `hyperlapse122`. GitHub has no API that
creates an app, so to make another one, create it in the browser:

1. Open [New GitHub App](https://github.com/settings/apps/new).
   - Callback URLs: `https://<hostname>/api/integration-oauth/callback`, and
     `http://localhost:5173/api/integration-oauth/callback` for local development.
   - Leave **Request user authorization (OAuth) during installation** cleared: the Worker accepts only a sign-in that
     it started.
   - Clear **Webhook → Active**. The Worker reads on a schedule.
   - Repository permissions, all **Read-only**: Issues, Pull requests, Discussions. GitHub adds Metadata.
   - Keep **User-to-server token expiration** on. The Worker needs the refresh token.
2. Generate a client secret. No private key is needed.
3. Put the client ID and secret in a gitignored `github.auto.tfvars`, then run `mise run infra:apply`.
4. Install the app on each account whose private repositories you want to mirror, and choose the repositories. A
   private app installs only on the account that owns it. To install it on an organization, make the app public under
   Advanced. A public app gives other people no access to the brain.
5. Under each workspace's 설정 → 연동, pick the owners that workspace mirrors. Every GitHub row needs at least one. A
   row made before this was required shows an error until its owners are picked; its notes stay.

The secrets are named `GH_APP_*` because GitHub Actions refuses a secret name that starts with `GITHUB_`.

A sign-in lasts while it is used: each refresh gives a new refresh token that is valid for six months. If every GitHub
row stays paused longer than that, the next sync reports 로그인 필요.

## Inbound email (optional)

Set `inbound_email` to an address on a subdomain, such as `brain@mail.example.com`. Terraform then passes
`BRAIN_INBOUND_EMAIL` to CI, and `cf deploy` creates the routing rule for that address.

Terraform then runs `scripts/email-routing.sh`, which enables Email Routing on that subdomain only, through
`cf email-routing enable --name <subdomain>`. Cloudflare adds MX and SPF records on the subdomain and leaves the
apex records alone, so another mail provider can keep the apex. The script refuses an apex address. It runs on
your `cf auth login` session, because the Terraform token has no Email Routing or DNS permissions.

## State

State is local and gitignored (`*.tfstate*`, `.terraform/`). It contains the generated secrets and the CI token, so
keep it private and back it up. Losing it means re-importing resources.

To move to an R2 backend, create a bucket and an R2 API token, then add to `versions.tf`:

```hcl
terraform {
  backend "s3" {
    bucket                      = "second-brain-tfstate"
    key                         = "terraform.tfstate"
    region                      = "auto"
    endpoints                   = { s3 = "https://<account-id>.r2.cloudflarestorage.com" }
    use_path_style              = true
    skip_credentials_validation = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_metadata_api_check     = true
    skip_s3_checksum            = true
  }
}
```

Export `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` from the R2 token, then run `terraform init -migrate-state`.

## Destroy

`terraform destroy` removes D1, KV, the token, and the GitHub entries. It does not delete the Vectorize index, the
Worker, or its custom domain. Remove those with `cf vectorize delete` and `cf workers delete`.

## Owner password recovery

The owner can change the dashboard password on the account page, and that change survives deploys. `OWNER_PASSWORD`
only takes effect when its value changes, so rotating it is how to recover a forgotten password:

1. Generate a new password and push it to the GitHub secrets with `terraform apply -replace=random_password.owner`,
   using the tokens that `mise run infra:apply` exports. If you set `owner_password` yourself, change that variable and
   run `mise run infra:apply` instead.
2. Deploy, either by pushing to `main` or with `mise run deploy`.
3. Sign in with `terraform output -raw owner_password`. That attempt resets the password and signs out every session.
