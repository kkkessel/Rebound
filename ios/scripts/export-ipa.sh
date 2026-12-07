#!/bin/bash
# Build and export on macOS with Xcode 16+ and an Apple Developer team.
set -euo pipefail
: "${TEAM_ID:?Set TEAM_ID to your Apple Developer team ID}"
: "${BUNDLE_ID:?Set BUNDLE_ID to your application identifier}"
case "$TEAM_ID" in *[!A-Z0-9]*) echo 'Invalid TEAM_ID' >&2; exit 2;; esac
case "$BUNDLE_ID" in *[!a-zA-Z0-9.-]*) echo 'Invalid BUNDLE_ID' >&2; exit 2;; esac
method=${EXPORT_METHOD:-release-testing}
case "$method" in release-testing|debugging|app-store-connect) ;; *) echo 'Use release-testing, debugging, or app-store-connect' >&2; exit 2;; esac
project_dir=$(cd "$(dirname "$0")/.." && pwd)
export_dir=${EXPORT_DIR:-"$project_dir/build/export"}
build_dir=$(mktemp -d "${TMPDIR:-/tmp}/rebound-export.XXXXXXXX")
trap 'rm -rf "$build_dir"' EXIT
/usr/libexec/PlistBuddy -c "Add :method string $method" -c 'Add :destination string export' -c "Add :teamID string $TEAM_ID" -c 'Add :signingStyle string automatic' "$build_dir/ExportOptions.plist"
xcodebuild -project "$project_dir/Rebound.xcodeproj" -scheme Rebound -configuration Release \
  -destination 'generic/platform=iOS' -allowProvisioningUpdates \
  -archivePath "$build_dir/Rebound.xcarchive" DEVELOPMENT_TEAM="$TEAM_ID" \
  PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" archive
xcodebuild -exportArchive -archivePath "$build_dir/Rebound.xcarchive" \
  -exportPath "$export_dir" -exportOptionsPlist "$build_dir/ExportOptions.plist" \
  -allowProvisioningUpdates
printf 'Exported to %s\n' "$export_dir"
