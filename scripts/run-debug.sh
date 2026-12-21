#!/usr/bin/env bash
# Build Transnap and sync the local debug .app bundle.
#
# Why this exists: `cargo build` only refreshes the bare Mach-O in target/debug;
# it does NOT update the .app bundle that LaunchServices/TCC actually recognize.
# Running a stale bundle means new code (and new embedded frontend) never runs.
# This script rebuilds both layers, copies the fresh binary into the bundle and
# re-signs it with the stable local identity so the TCC grant keeps working.
#
# Usage:
#   scripts/run-debug.sh          build + sync + sign
#   scripts/run-debug.sh --run    also restart the app from the bundle
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_TAURI="$ROOT/src-tauri"
APP_BUNDLE="$SRC_TAURI/target/debug/TransnapDebug.app"
CONTENTS="$APP_BUNDLE/Contents"
SIGN_ID="8DE01D4FEA35BDD5A57305299B7727461507A966"
SOCKET="/tmp/com_transnap_app_si.sock"

export PATH="/opt/homebrew/bin:$PATH"

echo "==> 1/4 frontend (tsc + vite)"
( cd "$ROOT" && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vite build )

echo "==> 2/4 backend (cargo, custom-protocol embeds the frontend)"
# Independent debug identifier so the debug build gets its own data dir, TCC
# grants and single-instance lock, and can coexist with the release app.
( cd "$SRC_TAURI" && TAURI_CONFIG='{"identifier":"com.transnap.app.debug"}' \
  cargo build --features custom-protocol )

# First time only: materialize the minimal bundle skeleton. Afterwards the
# bundle is reused and only the executable + signature are refreshed.
if [ ! -d "$APP_BUNDLE" ]; then
  echo "==> creating debug bundle skeleton"
  mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Resources"
  cp "$SRC_TAURI/icons/icon.icns" "$CONTENTS/Resources/icon.icns"
  cat > "$CONTENTS/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key><string>Transnap Debug</string>
    <key>CFBundleDisplayName</key><string>Transnap Debug</string>
    <key>CFBundleIdentifier</key><string>com.transnap.app.debug</string>
    <key>CFBundleExecutable</key><string>transnap</string>
    <key>CFBundleIconFile</key><string>icon.icns</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>0.1.0</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
    <key>LSMinimumSystemVersion</key><string>10.13.0</string>
    <key>NSPrincipalClass</key><string>NSApplication</string>
    <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
fi

echo "==> 3/4 sync fresh executable into bundle"
cp -f "$SRC_TAURI/target/debug/transnap" "$CONTENTS/MacOS/transnap"

echo "==> 4/4 re-sign with stable local identity"
codesign --force --timestamp=none --sign "$SIGN_ID" "$APP_BUNDLE"

if [ "${1:-}" = "--run" ]; then
  echo "==> restarting"
  pkill -9 -x transnap 2>/dev/null || true
  sleep 1
  rm -f "$SOCKET"
  open "$APP_BUNDLE"
fi

echo "==> done"
