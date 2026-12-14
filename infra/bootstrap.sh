#!/usr/bin/env bash
# Mint the two API tokens this project needs, using the `cf auth login` OAuth session:
#
#   - second-brain-terraform: what Terraform's Cloudflare provider runs with.
#   - second-brain-ci: the narrow deploy token GitHub Actions uses. Terraform stores it as an
#     Actions secret; it is minted here because an OAuth session cannot mint a token that itself
#     mints tokens.
set -euo pipefail

account_id="${1:?usage: bootstrap.sh <account-id> <zone-name>}"
zone_name="${2:?usage: bootstrap.sh <account-id> <zone-name>}"
dir="$(cd "$(dirname "$0")/terraform" && pwd)"
export CLOUDFLARE_ACCOUNT_ID="$account_id" CF_SEND_TELEMETRY=false
umask 077

groups="$(cf accounts tokens permission-groups list)"
ids() {
  jq -ec --args '[ .[] | select(.name as $n | $ARGS.positional | index($n)) | {id} ] | select(length == ($ARGS.positional | length))' "$@" <<<"$groups"
}
zone_id="$(cf zones list --name "$zone_name" | jq -er '.[0].id')"

mint() {
  local policies
  policies="$(jq -nc --arg a "$account_id" --arg z "$zone_id" --argjson ag "$2" --argjson zg "$3" '[
    {effect: "allow", permission_groups: $ag, resources: {("com.cloudflare.api.account." + $a): "*"}},
    {effect: "allow", permission_groups: $zg, resources: {("com.cloudflare.api.account." + $a): {("com.cloudflare.api.account.zone." + $z): "*"}}}
  ]')"
  cf accounts tokens create --name "$1" --policies "$policies" | jq -er '.value // .result.value'
}

mint second-brain-terraform \
  "$(ids "Workers Scripts Write" "D1 Write" "Workers KV Storage Write" "Vectorize Write" "Account Settings Read")" \
  "$(ids "Zone Read" "Workers Routes Write")" >"$dir/.cf-token"

ci="$(mint second-brain-ci \
  "$(ids "Workers Scripts Write" "Workers Containers Write" "D1 Write" "Workers KV Storage Read" "Vectorize Read" "Account Settings Read" "Email Routing Account Rules Read")" \
  "$(ids "Zone Read" "Workers Routes Write" "Email Routing Rules Write")")"
printf 'ci_api_token = "%s"\n' "$ci" >"$dir/ci-token.auto.tfvars"
echo "Wrote $dir/.cf-token and $dir/ci-token.auto.tfvars" >&2
