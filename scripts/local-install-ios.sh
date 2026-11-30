#!/bin/bash
# Builds PolyCode's phone app (T3 Code Mobile) from this checkout and installs it
# on Anton's iPhone over Wi-Fi. When and from which head: POLYCODE.md, "Installs".
#
#   scripts/local-install-ios.sh [--js-only] [--wait-for-phone]
#
# --js-only        skip `expo prebuild` (the change touched no native module);
#                  about a minute instead of three
# --wait-for-phone build for any iPhone, then wait until the phone is reachable
#                  (unlocked, on the Mac's Wi-Fi) and install; run it detached
#                  (nohup ... &) when it may outlive a T3 Code restart
#
# T3CODE_DIR (default: the checkout holding this script) and T3_IPHONE_UDID
# override the checkout and the phone. Use the source matching the installed
# desktop app; older clients discard the file permissions approved during pairing.
# Logs: /tmp/t3-mobile-xcodebuild.log.
# Signing is pinned to Cloudberry Pine AB's paid team; never fall back to a
# Personal Team or another company. Renew before the embedded profile expires.
set -euo pipefail

jsOnly=0
waitForPhone=0
for arg in "$@"; do
    case "$arg" in
        --js-only) jsOnly=1 ;;
        --wait-for-phone) waitForPhone=1 ;;
        *) echo "unknown option: $arg" >&2; exit 2 ;;
    esac
done

UDID="${T3_IPHONE_UDID:-00008110-001C093A11A2401E}"
TEAM=3CN525AJMK
BUNDLE_ID=com.cloudberrypine.t3code
cd "${T3CODE_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}/apps/mobile"
if ! node --input-type=module -e '
    const { AuthStandardClientScopes: scopes } = await import("../../packages/contracts/src/auth.ts");
    process.exit(scopes.includes("filesystem:read") && scopes.includes("filesystem:write") ? 0 : 1);
'; then
    echo "Mobile source predates granular file permissions; it would discard approved file access." >&2
    echo "Set T3CODE_DIR to the newer checkout used for the Mac app." >&2
    exit 1
fi
# The fork's opt-in selects a custom bundle id and reduced capabilities; it
# does not require free signing. Its appleTeamId is hardcoded to T3 Tools,
# so override the team with xcodebuild rather than editing the generated project.
export APP_VARIANT=production EXPO_NO_GIT_STATUS=1 T3CODE_IOS_PERSONAL_TEAM=1 \
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID="$BUNDLE_ID"

signingStamp=../../node_modules/.t3-mobile-ios-signing
signingConfig="$TEAM/$BUNDLE_ID"
# Expo names the native project after the app (currently PolyCode).
shopt -s nullglob
findWorkspace() {
    workspaces=()
    for candidate in ios/*.xcworkspace; do
        [ ! -d "$candidate" ] || workspaces+=("$candidate")
    done
    if [ "${#workspaces[@]}" -gt 1 ]; then
        echo "Expected exactly one ios/*.xcworkspace; found ${#workspaces[@]}: ${workspaces[*]}. Refusing to choose a project." >&2
        exit 1
    fi
}
findWorkspace
if [ "$jsOnly" -eq 0 ] || [ "${#workspaces[@]}" -eq 0 ] || [ "$(cat "$signingStamp" 2>/dev/null)" != "$signingConfig" ]; then
    echo "== prebuild $(date +%T)"
    npx expo prebuild --clean --platform ios
    # Expo can report CocoaPods failure but still exit successfully.
    findWorkspace
    if [ "${#workspaces[@]}" -eq 0 ]; then
        echo "CocoaPods did not create a workspace: expected exactly one ios/*.xcworkspace, found zero; check the prebuild output." >&2
        exit 1
    fi
    projectName="${workspaces[0]##*/}"
    projectName="${projectName%.xcworkspace}"
    entitlements="ios/$projectName/$projectName.entitlements"
    # Keep server-dependent capabilities off, even with paid signing.
    /usr/libexec/PlistBuddy -c 'Delete :aps-environment' \
        "$entitlements" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c 'Delete :com.apple.developer.associated-domains' \
        "$entitlements" 2>/dev/null || true
    # The fork still authors the upstream bundle id in its keychain group.
    /usr/libexec/PlistBuddy -c 'Delete :keychain-access-groups' \
        -c 'Add :keychain-access-groups array' \
        -c "Add :keychain-access-groups:0 string \$(AppIdentifierPrefix)$BUNDLE_ID" \
        "$entitlements"
    echo "$signingConfig" > "$signingStamp"
fi
projectName="${workspaces[0]##*/}"
projectName="${projectName%.xcworkspace}"
cd ios

# expo-modules-jsi caches its xcframework by the swiftc version string, which an
# Xcode update can keep (27.0 -> 27.1, 2026-10-23); the stale slice then fails
# with "conformance of 'Bool' to 'JavaScriptRepresentable' is unavailable".
# Rebuild it whenever the Xcode build changes.
xcodeBuild=$(xcodebuild -version | tail -1)
stamp=../../../node_modules/.t3-mobile-xcode-version  # prebuild --clean wipes ios/
if [ "$(cat "$stamp" 2>/dev/null)" != "$xcodeBuild" ]; then
    rm -f ../../../node_modules/.pnpm/expo-modules-jsi@*/node_modules/expo-modules-jsi/apple/Products/ExpoModulesJSI.xcframework/*/.build-hash
fi

destination="id=$UDID"
[ "$waitForPhone" -eq 1 ] && destination='generic/platform=iOS'
echo "== xcodebuild $(date +%T)"
xcodebuild -workspace "$projectName.xcworkspace" -scheme "$projectName" -configuration Release \
    -destination "$destination" -derivedDataPath build -allowProvisioningUpdates \
    -allowProvisioningDeviceRegistration DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic \
    build > /tmp/t3-mobile-xcodebuild.log 2>&1 \
    || {
        echo "XCODEBUILD FAILED: see /tmp/t3-mobile-xcodebuild.log (no signing fallback)."
        if grep -q 'error: No Accounts:' /tmp/t3-mobile-xcodebuild.log; then
            echo "In Xcode > Settings > Accounts, add or reauthenticate the Apple Account for Cloudberry Pine AB ($TEAM)."
        fi
        exit 1
    }
echo "$xcodeBuild" > "$stamp"

app="build/Build/Products/Release-iphoneos/$projectName.app"
# Refuse an accidentally reused free-team, wrong-id or short-lived build before
# installing. Print only signing facts, not the profile's device/certificate data.
python3 - "$app" "$TEAM" "$BUNDLE_ID" <<'PY'
import datetime
import pathlib
import plistlib
import subprocess
import sys

app, team, bundle = sys.argv[1:]
app = pathlib.Path(app)
info = plistlib.loads((app / "Info.plist").read_bytes())
profile = plistlib.loads(subprocess.check_output([
    "security", "cms", "-D", "-i", str(app / "embedded.mobileprovision")
]))
expiry = profile["ExpirationDate"]
if (info["CFBundleIdentifier"] != bundle or profile["TeamIdentifier"] != [team]
        or profile["Entitlements"]["application-identifier"] != f"{team}.{bundle}"
        or expiry - profile["CreationDate"] < datetime.timedelta(days=300)
        or expiry <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)):
    sys.exit("Signing verification failed: expected the paid team, bundle id and an unexpired annual profile.")
print(f"== verified {profile['TeamName']} ({team}), {bundle}, profile expires {expiry.isoformat()}Z")
PY

if [ "$waitForPhone" -eq 1 ]; then
    echo "== waiting for the phone $(date +%T)"
    # -w: "unavailable" also contains "available".
    until xcrun devicectl list devices 2>/dev/null | grep "$UDID" | grep -qw -E 'available|connected'; do
        sleep 20
    done
fi
echo "== install $(date +%T)"
xcrun devicectl device install app --device "$UDID" "$app"
xcrun devicectl device info apps --device "$UDID" --bundle-id "$BUNDLE_ID" | grep -F "$BUNDLE_ID"
echo "== DONE $(date +%T)"
