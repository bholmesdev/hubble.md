#!/usr/bin/env bash
set -euo pipefail

# Require a single packaged executable so the download matches Desktop.
if [[ $# != 2 || ! -x "$2" || "$(basename "$2")" != hubble ]]; then
  echo "Expected one packaged hubble executable" >&2
  exit 1
fi
target=$1
binary=$2
version=$(node -p "require('./apps/desktop/package.json').version")
test "$GITHUB_REF_NAME" = "desktop-v$version"
test "$("$binary" --version)" = "hubble $version"
if [[ "$target" == darwin-universal ]]; then
  lipo -verify_arch arm64 "$binary"
  lipo -verify_arch x86_64 "$binary"
  codesign --verify --strict "$binary"
fi
COPYFILE_DISABLE=1 tar -czf "hubble-$target.tar.gz" -C "$(dirname "$binary")" hubble
