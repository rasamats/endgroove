#!/usr/bin/env bash
# Fast Google Play Store Android App Bundle (.aab) builder using standard Android SDK 34 + bundletool
#
# Usage:
#   ANDROID_HOME=/path/to/sdk BUNDLETOOL_JAR=/path/to/bundletool.jar \
#     ./android/build-aab.sh [output.aab] [versionCode] [versionName]
#
# Signing credentials are read from either:
#   - Environment variables: ENDGROOVE_KEYSTORE_PATH, ENDGROOVE_KEYSTORE_PASSWORD,
#                            ENDGROOVE_KEY_ALIAS, ENDGROOVE_KEY_PASSWORD
#   - Or local gitignored android/keystore.properties
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_AAB="${1:-$SCRIPT_DIR/build/Endgroove-play-release.aab}"
VERSION_CODE="${2:-${ENDGROOVE_VERSION_CODE:-1}}"
VERSION_NAME="${3:-${ENDGROOVE_VERSION_NAME:-1.0.0}}"

SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
BUNDLETOOL_JAR="${BUNDLETOOL_JAR:-}"

if [ -z "$SDK_DIR" ] || [ ! -f "$SDK_DIR/platforms/android-34/android.jar" ]; then
  echo "Error: Set ANDROID_HOME to an Android SDK containing platforms/android-34 and build-tools/34.0.0" >&2
  exit 1
fi
if [ -z "$BUNDLETOOL_JAR" ] || [ ! -f "$BUNDLETOOL_JAR" ]; then
  echo "Error: Set BUNDLETOOL_JAR to a valid bundletool-all-*.jar file." >&2
  exit 1
fi

# Load optional android/keystore.properties when env vars aren't explicitly set
PROPS_FILE="$SCRIPT_DIR/keystore.properties"
if [ -f "$PROPS_FILE" ]; then
  while IFS='=' read -r k v; do
    k="$(echo "$k" | tr -d '[:space:]')"
    v="$(echo "${v:-}" | tr -d '\r')"
    case "$k" in
      storeFile)
        if [ -z "${ENDGROOVE_KEYSTORE_PATH:-}" ]; then
          if [[ "$v" = /* ]]; then ENDGROOVE_KEYSTORE_PATH="$v"; else ENDGROOVE_KEYSTORE_PATH="$SCRIPT_DIR/$v"; fi
        fi
        ;;
      storePassword) ENDGROOVE_KEYSTORE_PASSWORD="${ENDGROOVE_KEYSTORE_PASSWORD:-$v}" ;;
      keyAlias)      ENDGROOVE_KEY_ALIAS="${ENDGROOVE_KEY_ALIAS:-$v}" ;;
      keyPassword)   ENDGROOVE_KEY_PASSWORD="${ENDGROOVE_KEY_PASSWORD:-$v}" ;;
    esac
  done < <(grep -v '^[[:space:]]*#' "$PROPS_FILE" | grep '=' || true)
fi

if [ -z "${ENDGROOVE_KEYSTORE_PATH:-}" ] || [ ! -f "${ENDGROOVE_KEYSTORE_PATH:-}" ] \
   || [ -z "${ENDGROOVE_KEYSTORE_PASSWORD:-}" ] || [ -z "${ENDGROOVE_KEY_ALIAS:-}" ] \
   || [ -z "${ENDGROOVE_KEY_PASSWORD:-}" ]; then
  echo "Error: Release upload keystore credentials required." >&2
  echo "Run ./android/generate-upload-keystore.sh or set ENDGROOVE_KEYSTORE_* env vars." >&2
  exit 1
fi

BT="$SDK_DIR/build-tools/34.0.0"
ANDROID_JAR="$SDK_DIR/platforms/android-34/android.jar"
APP_ID="app.endgroove"
APP_NAME="Endgroove"
BASE_URL="https://endgroove.netlify.app"

WORK="$SCRIPT_DIR/build/work_aab"
rm -rf "$WORK"
mkdir -p "$WORK/gen" "$WORK/classes" "$WORK/dex" "$WORK/assets/www" "$WORK/res_stage" "$WORK/base_module" "$(dirname "$OUT_AAB")"

# 1. Stage offline web bundle & resources
cp "$REPO_ROOT/index.html" "$WORK/assets/www/index.html"
cp -R "$SCRIPT_DIR/app/src/main/res/"* "$WORK/res_stage/"
cat > "$WORK/res_stage/values/strings.xml" << EOF
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${APP_NAME}</string>
</resources>
EOF

# 2. Inject package="app.endgroove" and expand ${applicationId}
python3 - "$SCRIPT_DIR/app/src/main/AndroidManifest.xml" "$WORK/AndroidManifest.xml" "$APP_ID" << 'PYEOF'
import sys
src, dst, app_id = sys.argv[1], sys.argv[2], sys.argv[3]
xml = open(src, "r", encoding="utf-8").read()
xml = xml.replace("${applicationId}", app_id)
if 'package="' not in xml:
    xml = xml.replace("<manifest ", f'<manifest package="{app_id}" ', 1)
open(dst, "w", encoding="utf-8").write(xml)
PYEOF

# 3. Compile resources & link into proto-format base APK (required for Android App Bundles)
"$BT/aapt2" compile --dir "$WORK/res_stage" -o "$WORK/res_compiled.zip"
"$BT/aapt2" link \
  --proto-format \
  -o "$WORK/base_proto.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$WORK/AndroidManifest.xml" \
  -A "$WORK/assets" \
  --java "$WORK/gen" \
  --min-sdk-version 24 \
  --target-sdk-version 34 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  --auto-add-overlay \
  "$WORK/res_compiled.zip"

# 4. Generate BuildConfig.java & compile Java -> Dalvik classes.dex
mkdir -p "$WORK/gen/app/endgroove"
cat > "$WORK/gen/app/endgroove/BuildConfig.java" << EOF
package app.endgroove;

public final class BuildConfig {
    public static final boolean DEBUG = false;
    public static final String APPLICATION_ID = "${APP_ID}";
    public static final String APP_FLAVOR = "prod";
    public static final String VERSION_NAME = "${VERSION_NAME}";
    public static final int VERSION_CODE = ${VERSION_CODE};
    public static final String ENDGROOVE_BASE_URL = "${BASE_URL}";
}
EOF

find "$WORK/gen" "$SCRIPT_DIR/app/src/main/java" -name "*.java" > "$WORK/sources.txt"
javac --release 11 -classpath "$ANDROID_JAR" -d "$WORK/classes" @"$WORK/sources.txt"

CLASS_FILES=()
while IFS= read -r -d '' f; do
  CLASS_FILES+=("$f")
done < <(find "$WORK/classes" -name "*.class" -print0)

"$BT/d8" --release --min-api 24 --lib "$ANDROID_JAR" --output "$WORK/dex" "${CLASS_FILES[@]}"

# 5. Assemble bundletool base.zip (manifest/AndroidManifest.xml, dex/classes.dex, res/, assets/, resources.pb)
python3 - "$WORK/base_proto.apk" "$WORK/dex/classes.dex" "$WORK/base.zip" << 'PYEOF'
import sys, zipfile
proto_apk, dex_path, out_zip = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(proto_apk, "r") as zin, zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        if item.filename == "AndroidManifest.xml":
            zout.writestr("manifest/AndroidManifest.xml", data)
        else:
            zout.writestr(item.filename, data)
    zout.write(dex_path, "dex/classes.dex")
PYEOF

# 6. Build Play Store AAB with BundleConfig (keep all 8 in-app languages bundled)
cat > "$WORK/BundleConfig.json" << 'EOF'
{
  "optimizations": {
    "splitsConfig": {
      "splitDimension": [
        { "value": "ABI", "negate": false },
        { "value": "SCREEN_DENSITY", "negate": false },
        { "value": "LANGUAGE", "negate": true }
      ]
    }
  }
}
EOF

rm -f "$OUT_AAB"
java -jar "$BUNDLETOOL_JAR" build-bundle \
  --modules="$WORK/base.zip" \
  --config="$WORK/BundleConfig.json" \
  --output="$OUT_AAB"

# 7. Sign AAB with upload keystore (SHA256withRSA) & validate with both bundletool and jarsigner
jarsigner -sigalg SHA256withRSA -digestalg SHA-256 \
  -keystore "$ENDGROOVE_KEYSTORE_PATH" \
  -storepass "$ENDGROOVE_KEYSTORE_PASSWORD" \
  -keypass "$ENDGROOVE_KEY_PASSWORD" \
  "$OUT_AAB" "$ENDGROOVE_KEY_ALIAS" >/dev/null

jarsigner -verify "$OUT_AAB" >/dev/null
java -jar "$BUNDLETOOL_JAR" validate --bundle="$OUT_AAB" >/dev/null

echo "[endgroove-play] Built, signed & validated Play Store AAB: $OUT_AAB ($APP_ID v${VERSION_NAME} code ${VERSION_CODE})"
