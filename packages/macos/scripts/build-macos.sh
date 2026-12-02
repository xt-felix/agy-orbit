#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
MACOS_DIR="$PROJECT_ROOT/packages/macos"

OUT_DIR="$PROJECT_ROOT/dist/macos"
APP_NAME="Orbit"
APP_DIR="$OUT_DIR/${APP_NAME}.app"
ARCH="$(uname -m)"
DMG_PATH="$OUT_DIR/${APP_NAME}-macOS-${ARCH}.dmg"
BUILD_TMP="$(mktemp -d "${TMPDIR:-/tmp}/agy-mac-build.XXXXXX")"
trap 'rm -rf "$BUILD_TMP"' EXIT

DO_INSTALL=0
SKIP_WEB_BUILD=0
for arg in "$@"; do
  case "$arg" in
    --install) DO_INSTALL=1 ;;
    --skip-web-build) SKIP_WEB_BUILD=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

echo "==> [1/6] Building workspace packages (shared, server, web)..."
cd "$PROJECT_ROOT"
if [[ "$SKIP_WEB_BUILD" -eq 0 ]]; then
  pnpm build
fi

echo "==> [2/6] Generating native macOS AppIcon.icns..."
ICON_GEN="$BUILD_TMP/generate-icon"
clang -O2 -fobjc-arc -arch "$ARCH" -mmacosx-version-min=13.0 \
  -framework Cocoa \
  "$MACOS_DIR/Assets/generate-icon.m" \
  -o "$ICON_GEN"
ICONSET_DIR="$BUILD_TMP/AppIcon.iconset"
"$ICON_GEN" "$ICONSET_DIR"
ICNS_PATH="$BUILD_TMP/AppIcon.icns"
iconutil -c icns "$ICONSET_DIR" -o "$ICNS_PATH"

echo "==> [3/6] Compiling native Cocoa/AppKit + WKWebView binary (${ARCH})..."
BIN_PATH="$BUILD_TMP/$APP_NAME"
clang -O2 -Wall -Wextra -Wno-unused-parameter -fobjc-arc \
  -arch "$ARCH" -mmacosx-version-min=13.0 \
  -framework Cocoa -framework WebKit \
  "$MACOS_DIR/Sources/ServerManager.m" \
  "$MACOS_DIR/Sources/BrowserWindowController.m" \
  "$MACOS_DIR/Sources/AppDelegate.m" \
  "$MACOS_DIR/Sources/main.m" \
  -o "$BIN_PATH"

echo "==> [4/6] Assembling self-contained ${APP_NAME}.app bundle..."
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources/runtime"

cp "$BIN_PATH" "$APP_DIR/Contents/MacOS/$APP_NAME"
chmod +x "$APP_DIR/Contents/MacOS/$APP_NAME"
cp "$MACOS_DIR/Resources/Info.plist" "$APP_DIR/Contents/Info.plist"
cp "$ICNS_PATH" "$APP_DIR/Contents/Resources/AppIcon.icns"

# Deploy standalone production server runtime (resolves pnpm workspace & prod deps cleanly)
RUNTIME_SERVER="$APP_DIR/Contents/Resources/runtime/server"
if pnpm --filter @agy-client/server deploy --prod --legacy "$RUNTIME_SERVER" >/dev/null 2>&1; then
  echo "    Deployed server runtime via pnpm deploy --prod --legacy"
else
  pnpm --filter @agy-client/server deploy --prod "$RUNTIME_SERVER"
fi
# Ensure compiled dist exists, drop raw TS sources & prune any symlinks escaping the app bundle (required for strict codesign)
rm -rf "$RUNTIME_SERVER/dist"
cp -R "$PROJECT_ROOT/packages/server/dist" "$RUNTIME_SERVER/dist"
rm -rf "$RUNTIME_SERVER/src" "$RUNTIME_SERVER/tsconfig.json"
node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const root = fs.realpathSync(process.argv[1]);
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) {
        const target = path.resolve(path.dirname(full), fs.readlinkSync(full));
        if (!target.startsWith(root + path.sep) && target !== root) {
          fs.unlinkSync(full);
        }
      } else if (ent.isDirectory()) {
        walk(full);
      }
    }
  }
  walk(root);
' "$RUNTIME_SERVER"

# Copy built Web UI bundle
cp -R "$PROJECT_ROOT/packages/web/dist" "$APP_DIR/Contents/Resources/runtime/web"

echo "==> [5/6] Signing ${APP_NAME}.app (ad-hoc)..."
codesign --force --deep --sign - "$APP_DIR"

echo "==> [6/6] Creating DMG installer image..."
DMG_STAGE="$BUILD_TMP/dmg-stage"
mkdir -p "$DMG_STAGE"
ditto "$APP_DIR" "$DMG_STAGE/${APP_NAME}.app"
ln -s /Applications "$DMG_STAGE/Applications"
rm -f "$DMG_PATH"
hdiutil create \
  -volname "$APP_NAME" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DMG_PATH" >/dev/null

APP_SIZE="$(du -sh "$APP_DIR" | awk '{print $1}')"
DMG_SIZE="$(du -sh "$DMG_PATH" | awk '{print $1}')"
echo ""
echo "✔ Built app: $APP_DIR ($APP_SIZE)"
echo "✔ Built dmg: $DMG_PATH ($DMG_SIZE)"

if [[ "$DO_INSTALL" -eq 1 ]]; then
  echo "==> Installing to /Applications/${APP_NAME}.app..."
  rm -rf "/Applications/${APP_NAME}.app"
  ditto "$APP_DIR" "/Applications/${APP_NAME}.app"
  # Remove build-dir .app copy so macOS Spotlight / Launchpad never shows duplicate app entries
  rm -rf "$APP_DIR"
  echo "✔ Installed: /Applications/${APP_NAME}.app (cleaned build-dir duplicate; DMG kept at $DMG_PATH)"
fi
