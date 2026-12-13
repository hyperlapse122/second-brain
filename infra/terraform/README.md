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

## Inbound email (optional)

Set `inbound_email` to an address on a subdomain, such as `brain@mail.example.com`. Terraform then passes
`BRAIN_INBOUND_EMAIL` to CI, and `cf deploy` creates the routing rule for that address.

Enabling Email Routing on a subdomain is a manual step. The provider's `cloudflare_email_routing_dns` resource
supports only the apex, and its `subdomain` argument is deprecated. `cf email-routing enable` acts on the whole zone.
Both can change the apex MX records, which belong to another mail provider here, so neither is used.

1. Open Compute > Email Service > Email Routing, select the apex domain, then Settings.
2. Under Subdomains, add the subdomain. Cloudflare adds records on the subdomain only.
3. Deploy. Confirm the apex MX records are unchanged.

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
