#!/usr/bin/env bash
# Fast zero-dependency Endgroove Android APK builder using standard Android SDK 34 tools
# Usage:
#   ANDROID_HOME=/path/to/sdk ./android/build-apk.sh prod /output/Endgroove-android.apk
#   ANDROID_HOME=/path/to/sdk ./android/build-apk.sh dev  /output/Endgroove-dev-android.apk
set -euo pipefail

FLAVOR="${1:-prod}"
OUT_APK="${2:-}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"

if [ -z "$SDK_DIR" ] || [ ! -f "$SDK_DIR/platforms/android-34/android.jar" ]; then
  echo "Error: Set ANDROID_HOME to an Android SDK containing platforms/android-34 and build-tools/34.0.0" >&2
  exit 1
fi

BT="$SDK_DIR/build-tools/34.0.0"
ANDROID_JAR="$SDK_DIR/platforms/android-34/android.jar"

if [ "$FLAVOR" = "dev" ]; then
  APP_ID="app.endgroove.dev"
  APP_NAME="Endgroove Dev"
  BASE_URL="https://dev--endgroove.netlify.app"
  VERSION_NAME="1.0.0-dev"
  DEBUG_BOOL="true"
  DEFAULT_OUT="$SCRIPT_DIR/build/Endgroove-dev-android.apk"
else
  FLAVOR="prod"
  APP_ID="app.endgroove"
  APP_NAME="Endgroove"
  BASE_URL="https://endgroove.netlify.app"
  VERSION_NAME="1.0.0"
  DEBUG_BOOL="false"
  DEFAULT_OUT="$SCRIPT_DIR/build/Endgroove-android.apk"
fi

OUT_APK="${OUT_APK:-$DEFAULT_OUT}"
WORK="$SCRIPT_DIR/build/work_${FLAVOR}"
rm -rf "$WORK"
mkdir -p "$WORK/res_flat" "$WORK/gen" "$WORK/classes" "$WORK/dex" "$WORK/assets/www" "$WORK/res_stage" "$(dirname "$OUT_APK")"

# 1. Stage offline web bundle & resources (customizing app_name for dev flavor)
cp "$REPO_ROOT/index.html" "$WORK/assets/www/index.html"
cp -R "$SCRIPT_DIR/app/src/main/res/"* "$WORK/res_stage/"
cat > "$WORK/res_stage/values/strings.xml" << EOF
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${APP_NAME}</string>
</resources>
EOF

# 2. Inject package="${APP_ID}" and expand ${applicationId} in staged AndroidManifest.xml
python3 - "$SCRIPT_DIR/app/src/main/AndroidManifest.xml" "$WORK/AndroidManifest.xml" "$APP_ID" << 'PYEOF'
import sys
src, dst, app_id = sys.argv[1], sys.argv[2], sys.argv[3]
xml = open(src, "r", encoding="utf-8").read()
xml = xml.replace("${applicationId}", app_id)
if 'package="' not in xml:
    xml = xml.replace("<manifest ", f'<manifest package="{app_id}" ', 1)
open(dst, "w", encoding="utf-8").write(xml)
PYEOF

# 3. Compile Android resources with aapt2
"$BT/aapt2" compile --dir "$WORK/res_stage" -o "$WORK/res_compiled.zip"

# 4. Link resources + assets + manifest into base APK & generate R.java
"$BT/aapt2" link \
  -o "$WORK/unsigned.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$WORK/AndroidManifest.xml" \
  -A "$WORK/assets" \
  --java "$WORK/gen" \
  --min-sdk-version 24 \
  --target-sdk-version 34 \
  --version-code 1 \
  --version-name "$VERSION_NAME" \
  --auto-add-overlay \
  "$WORK/res_compiled.zip"

# 5. Generate BuildConfig.java for app.endgroove
mkdir -p "$WORK/gen/app/endgroove"
cat > "$WORK/gen/app/endgroove/BuildConfig.java" << EOF
package app.endgroove;

public final class BuildConfig {
    public static final boolean DEBUG = ${DEBUG_BOOL};
    public static final String APPLICATION_ID = "${APP_ID}";
    public static final String APP_FLAVOR = "${FLAVOR}";
    public static final String VERSION_NAME = "${VERSION_NAME}";
    public static final int VERSION_CODE = 1;
    public static final String ENDGROOVE_BASE_URL = "${BASE_URL}";
}
EOF

# 6. Compile Java sources (including generated R.java & BuildConfig.java)
find "$WORK/gen" "$SCRIPT_DIR/app/src/main/java" -name "*.java" > "$WORK/sources.txt"
javac --release 11 -classpath "$ANDROID_JAR" -d "$WORK/classes" @"$WORK/sources.txt"

# 7. Convert JVM bytecode to Android Dalvik bytecode (classes.dex) via d8
CLASS_FILES=()
while IFS= read -r -d '' f; do
  CLASS_FILES+=("$f")
done < <(find "$WORK/classes" -name "*.class" -print0)

"$BT/d8" --min-api 24 --lib "$ANDROID_JAR" --output "$WORK/dex" "${CLASS_FILES[@]}"

# 8. Package classes.dex into APK, zipalign, and sign (v1 + v2 + v3 schemes)
python3 - "$WORK/unsigned.apk" "$WORK/dex/classes.dex" << 'PYEOF'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "a", compression=zipfile.ZIP_DEFLATED) as zf:
    zf.write(sys.argv[2], "classes.dex")
PYEOF

"$BT/zipalign" -f -p 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"

KEYSTORE="${ANDROID_KEYSTORE_PATH:-$SCRIPT_DIR/build/endgroove-debug.jks}"
KEY_ALIAS="${ANDROID_KEY_ALIAS:-endgroove}"
KEY_PASS="${ANDROID_KEY_PASS:-endgroove123}"

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -noprompt \
    -keystore "$KEYSTORE" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$KEY_PASS" -keypass "$KEY_PASS" \
    -dname "CN=Endgroove Android, OU=Mobile, O=Endgroove, L=Newton, ST=MA, C=US" >/dev/null 2>&1
fi

"$BT/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEY_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --out "$OUT_APK" \
  "$WORK/aligned.apk"

"$BT/apksigner" verify --print-certs "$OUT_APK" >/dev/null
echo "[endgroove-android] Built & verified: $OUT_APK ($APP_ID -> $BASE_URL)"
