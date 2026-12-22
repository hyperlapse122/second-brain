provider "cloudflare" {
  # Reads CLOUDFLARE_API_TOKEN from the environment.
}

provider "github" {
  # Reads GITHUB_TOKEN from the environment.
  owner = split("/", var.github_repository)[0]
}

locals {
  github_repo_name = split("/", var.github_repository)[1]
  vectorize_index  = "${var.worker_name}-vectors"
  inbound_enabled  = var.inbound_email != ""

  owner_password = var.owner_password != "" ? var.owner_password : random_password.owner.result

  worker_secrets = {
    OWNER_PASSWORD     = local.owner_password
    BETTER_AUTH_SECRET = random_id.better_auth_secret.b64_std
    ENCRYPTION_KEY     = random_id.encryption_key.b64_std
    ANTHROPIC_API_KEY  = var.anthropic_api_key
    VAPID_PRIVATE_KEY  = tls_private_key.vapid.private_key_pem_pkcs8

    GOOGLE_CLIENT_ID           = var.google_client_id
    GOOGLE_CLIENT_SECRET       = var.google_client_secret
    GOOGLE_AGENT_CLIENT_ID     = var.google_agent_client_id
    GOOGLE_AGENT_CLIENT_SECRET = var.google_agent_client_secret

    # GitHub Actions refuses a secret whose name starts with GITHUB_.
    GH_APP_CLIENT_ID     = var.github_app_client_id
    GH_APP_CLIENT_SECRET = var.github_app_client_secret
  }
  worker_secret_names = [
    "OWNER_PASSWORD", "BETTER_AUTH_SECRET", "ENCRYPTION_KEY", "ANTHROPIC_API_KEY", "VAPID_PRIVATE_KEY",
    "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_AGENT_CLIENT_ID", "GOOGLE_AGENT_CLIENT_SECRET",
    "GH_APP_CLIENT_ID", "GH_APP_CLIENT_SECRET",
  ]

  ci_variables = merge(
    {
      CLOUDFLARE_ACCOUNT_ID = var.account_id
      BRAIN_HOSTNAME        = var.hostname
      BRAIN_WORKER_NAME     = var.worker_name
      BRAIN_D1_ID           = cloudflare_d1_database.db.id
    },
    # GitHub rejects empty variable values.
    local.inbound_enabled ? { BRAIN_INBOUND_EMAIL = var.inbound_email } : {},
  )
}

resource "cloudflare_d1_database" "db" {
  account_id = var.account_id
  name       = "${var.worker_name}-db"
}

# The provider has no Vectorize resource.
# The metadata index must exist before the first vector is written.
resource "terraform_data" "vectorize" {
  triggers_replace = {
    account_id = var.account_id
    index      = local.vectorize_index
  }

  provisioner "local-exec" {
    command = "${path.module}/scripts/vectorize.sh"
    environment = {
      CLOUDFLARE_ACCOUNT_ID = var.account_id
      CF_SEND_TELEMETRY     = "false"
      VECTORIZE_INDEX       = local.vectorize_index
    }
  }
}

resource "terraform_data" "email_routing" {
  count = local.inbound_enabled ? 1 : 0

  triggers_replace = {
    account_id    = var.account_id
    inbound_email = var.inbound_email
  }

  provisioner "local-exec" {
    command = "${path.module}/scripts/email-routing.sh"
    environment = {
      CLOUDFLARE_ACCOUNT_ID = var.account_id
      CF_SEND_TELEMETRY     = "false"
      INBOUND_EMAIL         = var.inbound_email
    }
  }
}

resource "random_password" "owner" {
  length  = 32
  special = false
}

resource "random_id" "better_auth_secret" {
  byte_length = 32
}

moved {
  from = random_id.session_secret
  to   = random_id.better_auth_secret
}

resource "random_id" "encryption_key" {
  byte_length = 32
}

resource "tls_private_key" "vapid" {
  algorithm   = "ECDSA"
  ecdsa_curve = "P256"
}

resource "github_actions_secret" "ci_token" {
  repository      = local.github_repo_name
  secret_name     = "CLOUDFLARE_API_TOKEN"
  plaintext_value = var.ci_api_token
}

resource "github_actions_secret" "worker" {
  for_each = toset(local.worker_secret_names)

  repository      = local.github_repo_name
  secret_name     = each.key
  plaintext_value = local.worker_secrets[each.key]
}

resource "github_actions_variable" "ci" {
  for_each = local.ci_variables

  repository    = local.github_repo_name
  variable_name = each.key
  value         = each.value
}

# A secret, not a variable: secrets are masked in logs of this public repository's workflow runs.
resource "github_actions_secret" "owner_email" {
  repository      = local.github_repo_name
  secret_name     = "BRAIN_OWNER_EMAIL"
  plaintext_value = var.owner_email
}
