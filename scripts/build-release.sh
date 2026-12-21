#!/usr/bin/env bash
# Build the optimized release app and re-sign it with the stable local identity
# so the TCC designated requirement (and the screen-recording grant) stays
# constant across rebuilds instead of tracking the per-build CDHash. Falls back
# to Tauri's ad-hoc signature when no identity is installed.
#
# Usage:
#   scripts/build-release.sh          build + sign
#   scripts/build-release.sh --install  also install to /Applications and restart
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_TAURI="$ROOT/src-tauri"
APP_BUNDLE="$SRC_TAURI/target/release/bundle/macos/Transnap.app"
# SHA-1 of the stable local code-signing identity ("CloudNote Local Dev").
SIGN_ID="8DE01D4FEA35BDD5A57305299B7727461507A966"

export PATH="/opt/homebrew/bin:$PATH"

echo "==> 1/4 frontend (tsc + vite)"
( cd "$ROOT" && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vite build )

echo "==> 2/4 release backend + bundles (cargo, custom-protocol)"
# Frontend is already built above; blank beforeBuildCommand so tauri does not
# re-invoke pnpm (which is not on PATH in a bare shell).
( cd "$ROOT" && ./node_modules/.bin/tauri build \
  --config '{"build":{"beforeBuildCommand":""}}' )

echo "==> 3/4 re-sign with stable local identity"
if security find-identity -v -p codesigning | grep -q "$SIGN_ID"; then
  codesign --force --deep --timestamp=none --sign "$SIGN_ID" "$APP_BUNDLE"
  codesign --verify --strict --deep --verbose=1 "$APP_BUNDLE"
  DMG="$(ls "$SRC_TAURI/target/release/bundle/dmg/"*.dmg 2>/dev/null | head -1 || true)"
  if [ -n "$DMG" ]; then
    codesign --force --timestamp=none --sign "$SIGN_ID" "$DMG"
  fi
  echo "==> stable identity signed; TCC grant carries across rebuilds"
else
  echo "==> no stable identity found; keeping Tauri ad-hoc signature"
fi

if [ "${1:-}" = "--install" ]; then
  echo "==> installing to /Applications and restarting"
  pkill -9 -f "/Applications/Transnap.app/Contents/MacOS/transnap" 2>/dev/null || true
  sleep 1
  rm -rf /Applications/Transnap.app
  cp -R "$APP_BUNDLE" /Applications/Transnap.app
  open /Applications/Transnap.app
fi

echo "==> 4/4 done"
