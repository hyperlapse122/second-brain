#!/usr/bin/env bash
# Enables Email Routing on the inbound address's subdomain only. It runs on the `cf auth login`
# session because the Terraform token has no Email Routing or DNS permissions.
set -euo pipefail
unset CLOUDFLARE_API_TOKEN

address="${INBOUND_EMAIL:?}"
domain="${address#*@}"

zone=""
candidate="$domain"
while [[ "$candidate" == *.* ]]; do
  if cf email-routing settings get --zone "$candidate" >/dev/null 2>&1; then
    zone="$candidate"
    break
  fi
  candidate="${candidate#*.}"
done
[[ -n "$zone" ]] || { echo "no zone in this account holds $domain" >&2; exit 1; }
if [[ "$zone" == "$domain" ]]; then
  echo "refusing to enable Email Routing on the apex $zone; use an address on a subdomain" >&2
  exit 1
fi

if cf email-routing dns get --zone "$zone" --subdomain "$domain" | jq -e '(.errors // []) | length == 0' >/dev/null; then
  echo "Email Routing is ready on $domain"
else
  cf email-routing enable --zone "$zone" --name "$domain" | jq -c '{name, enabled, status}'
fi
