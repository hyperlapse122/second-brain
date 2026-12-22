variable "account_id" {
  description = "Cloudflare account ID that hosts the Worker."
  type        = string
}

variable "hostname" {
  description = "Fully qualified hostname the Worker serves, for example brain.example.com. Its zone must be in the account."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9.-]+$", var.hostname))
    error_message = "hostname must be lowercase, with no scheme or path."
  }
}

variable "worker_name" {
  description = "Worker name. Also prefixes the D1 database (<name>-db) and Vectorize index (<name>-vectors)."
  type        = string
  default     = "second-brain"
}

variable "github_repository" {
  description = "Repository whose Actions secrets and variables Terraform manages, as owner/name."
  type        = string

  validation {
    condition     = can(regex("^[^/]+/[^/]+$", var.github_repository))
    error_message = "github_repository must look like owner/name."
  }
}

variable "inbound_email" {
  description = "Address the Worker receives mail on, for example brain@mail.example.com. Empty disables inbound email. Use a subdomain, never the apex."
  type        = string
  default     = ""

  validation {
    condition     = var.inbound_email == "" || can(regex("^[^@]+@[^@]+$", var.inbound_email))
    error_message = "inbound_email must be empty or a full address."
  }
}

variable "anthropic_api_key" {
  description = "Anthropic API key the Worker uses for enrichment and Ask."
  type        = string
  sensitive   = true
}

variable "owner_email" {
  description = "Email the owner signs in with. The Worker creates this single account on first sign-in; nobody else can sign up."
  type        = string

  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+$", var.owner_email))
    error_message = "owner_email must be a full address."
  }
}

variable "owner_password" {
  description = "Dashboard password. Empty generates one; read it with `terraform output -raw owner_password`."
  type        = string
  default     = ""
  sensitive   = true
}

variable "ci_api_token" {
  description = "Deploy token for GitHub Actions. infra/bootstrap.sh mints it and writes ci-token.auto.tfvars."
  type        = string
  sensitive   = true
}

variable "google_client_id" {
  description = "OAuth client ID (Web application) the Worker signs in to Google Drive, Docs, and Sheets with to sync files. Created in Google Auth Platform; see README."
  type        = string
}

variable "google_client_secret" {
  description = "Secret of google_client_id."
  type        = string
  sensitive   = true
}

variable "google_agent_client_id" {
  description = "OAuth client ID (Web application, \"Use this client for an AI-powered agent\" on) the Worker signs in to Google Workspace MCP servers with. Google offers no dynamic client registration, and its MCP servers reject clients not marked as agents."
  type        = string
}

variable "google_agent_client_secret" {
  description = "Secret of google_agent_client_id."
  type        = string
  sensitive   = true
}

variable "github_app_client_id" {
  description = "Client ID of the GitHub App the owner signs in through to sync issues, pull requests, and discussions; see README."
  type        = string
}

variable "github_app_client_secret" {
  description = "Client secret of github_app_client_id."
  type        = string
  sensitive   = true
}
