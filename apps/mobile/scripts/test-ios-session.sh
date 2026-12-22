#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
xcrun swiftc -o "$scratch/shared-session-tests" \
  modules/shared-session/ios/SharedSession.swift \
  modules/shared-session/ios/SessionOAuth.swift \
  native/tests/SharedSessionTests.swift
"$scratch/shared-session-tests"
