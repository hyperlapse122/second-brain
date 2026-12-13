#!/usr/bin/env bash
set -euo pipefail

index="${VECTORIZE_INDEX:?}"

if cf vectorize get "$index" >/dev/null 2>&1; then
  echo "vectorize index $index exists"
else
  cf vectorize create --name "$index" --index-config-dimensions 1024 --index-config-metric cosine
fi

indexes="$(cf vectorize metadata-indexes list --index-name "$index")"
if grep -q '"workspace_id"' <<<"$indexes"; then
  echo "metadata index workspace_id exists"
else
  cf vectorize metadata-indexes create "$index" --property-name workspace_id --index-type string
fi
