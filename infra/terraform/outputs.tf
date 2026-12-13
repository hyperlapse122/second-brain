output "hostname" {
  value = var.hostname
}

output "owner_password" {
  description = "Dashboard password for owner_email."
  value       = local.owner_password
  sensitive   = true
}

output "brain_env" {
  description = "Environment `mise run deploy` exports before running cf."
  value = {
    CLOUDFLARE_ACCOUNT_ID = var.account_id
    BRAIN_HOSTNAME        = var.hostname
    BRAIN_WORKER_NAME     = var.worker_name
    BRAIN_D1_ID           = cloudflare_d1_database.db.id
    BRAIN_OWNER_EMAIL     = var.owner_email
    BRAIN_INBOUND_EMAIL   = var.inbound_email
  }
}

output "worker_secrets" {
  description = "Secrets for a local `cf deploy --secrets-file`."
  value       = local.worker_secrets
  sensitive   = true
}
