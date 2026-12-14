#!/usr/bin/env bash
# Generates a private Google Play App Signing upload keystore (RSA 2048, 25-year validity)
# and writes gitignored android/keystore.properties for local builds + GitHub Secrets guidance.
#
# Usage:
#   ./android/generate-upload-keystore.sh
#   JAVA_HOME=/path/to/jdk ./android/generate-upload-keystore.sh
#   KEYSTORE_PASS="..." KEY_PASS="..." ./android/generate-upload-keystore.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
KEYSTORE_FILE="${KEYSTORE_FILE:-$SCRIPT_DIR/endgroove-upload.jks}"
KEY_ALIAS="${KEY_ALIAS:-endgroove-upload}"
DNAME="${DNAME:-CN=Endgroove, OU=Mobile, O=Endgroove, L=Newton, ST=MA, C=US}"

# Resolve a working keytool binary (Bash 3.2 / macOS compatible under set -u).
try_keytool() {
  local bin="${1:-}"
  if [ -n "$bin" ] && [ -x "$bin" ] && "$bin" -help >/dev/null 2>&1; then
    echo "$bin"
    return 0
  fi
  return 1
}

resolve_keytool() {
  if [ -n "${JAVA_HOME:-}" ]; then
    try_keytool "$JAVA_HOME/bin/keytool" && return 0
  fi

  if [ -x "/usr/libexec/java_home" ]; then
    local jh
    jh="$(/usr/libexec/java_home 2>/dev/null || true)"
    [ -n "$jh" ] && try_keytool "$jh/bin/keytool" && return 0
  fi

  local dir
  for dir in \
    /Library/Java/JavaVirtualMachines/*/Contents/Home \
    "$HOME"/Library/Java/JavaVirtualMachines/*/Contents/Home \
    /opt/homebrew/opt/openjdk*/libexec/openjdk.jdk/Contents/Home \
    /opt/homebrew/opt/openjdk* \
    /opt/homebrew/Cellar/openjdk*/*/libexec/openjdk.jdk/Contents/Home \
    /usr/local/opt/openjdk*/libexec/openjdk.jdk/Contents/Home \
    /usr/local/opt/openjdk* \
    /usr/local/Cellar/openjdk*/*/libexec/openjdk.jdk/Contents/Home \
    "$HOME/.sdkman/candidates/java/current" \
    "$HOME/.sdkman/candidates/java/"* \
    "$HOME/.jdks/"*/Contents/Home \
    "$HOME/.jdks/"* \
    "$HOME/.asdf/installs/java/"* \
    "$HOME/.local/share/mise/installs/java/"* \
    "/Applications/Android Studio.app/Contents/jbr/Contents/Home" \
    "$HOME/Applications/Android Studio.app/Contents/jbr/Contents/Home" \
    /usr/lib/jvm/java-*-openjdk* \
    /usr/lib/jvm/default-java
  do
    [ -d "$dir" ] || continue
    try_keytool "$dir/bin/keytool" && return 0
  done

  local path_kt
  path_kt="$(command -v keytool 2>/dev/null || true)"
  [ -n "$path_kt" ] && try_keytool "$path_kt" && return 0

  return 1
}

KEYTOOL_BIN="$(resolve_keytool || true)"
if [ -z "$KEYTOOL_BIN" ]; then
  echo "Error: Could not find a working JDK 'keytool' binary." >&2
  echo "On macOS, /usr/bin/keytool is a stub unless JAVA_HOME points to your JDK." >&2
  echo "Find your JDK keytool and run:" >&2
  echo "  JAVA_HOME=/path/to/your/jdk-27 ./android/generate-upload-keystore.sh" >&2
  echo "Tip: Locate it with:" >&2
  echo "  mdfind -name keytool 2>/dev/null | grep '/bin/keytool\$'" >&2
  exit 1
fi
echo "Using keytool: $KEYTOOL_BIN"

if [ -f "$KEYSTORE_FILE" ]; then
  echo "Refusing to overwrite existing keystore: $KEYSTORE_FILE" >&2
  echo "Back it up safely before removing or specify a different KEYSTORE_FILE." >&2
  exit 1
fi

if [ -z "${KEYSTORE_PASS:-}" ]; then
  read -r -s -p "Enter new upload keystore password (min 12 chars): " KEYSTORE_PASS
  echo ""
fi
if [ "${#KEYSTORE_PASS}" -lt 8 ]; then
  echo "Error: Keystore password must be at least 8 characters." >&2
  exit 1
fi
KEY_PASS="${KEY_PASS:-$KEYSTORE_PASS}"

"$KEYTOOL_BIN" -genkeypair -v \
  -keystore "$KEYSTORE_FILE" \
  -storetype PKCS12 \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -alias "$KEY_ALIAS" \
  -storepass "$KEYSTORE_PASS" \
  -keypass "$KEY_PASS" \
  -dname "$DNAME"

chmod 600 "$KEYSTORE_FILE"

cat > "$SCRIPT_DIR/keystore.properties" << EOF
storeFile=$(basename "$KEYSTORE_FILE")
storePassword=${KEYSTORE_PASS}
keyAlias=${KEY_ALIAS}
keyPassword=${KEY_PASS}
EOF
chmod 600 "$SCRIPT_DIR/keystore.properties"

echo ""
echo "=================================================================="
echo "Upload keystore created: $KEYSTORE_FILE"
echo "Local config written   : $SCRIPT_DIR/keystore.properties (gitignored)"
echo "=================================================================="
echo "IMPORTANT: Back up $KEYSTORE_FILE in a password manager (1Password / Bitwarden)."
echo "Never commit .jks or keystore.properties to Git!"
echo ""
echo "To enable GitHub Actions Play Store .aab builds, add these 4 repository secrets"
echo "(GitHub -> Settings -> Secrets and variables -> Actions):"
echo "  1. ANDROID_KEY_ALIAS             = $KEY_ALIAS"
echo "  2. ANDROID_KEYSTORE_PASSWORD     = <your keystore password>"
echo "  3. ANDROID_KEY_PASSWORD          = <your key password>"
echo "  4. ANDROID_UPLOAD_KEYSTORE_BASE64 = output of:"
echo "       base64 -i \"$KEYSTORE_FILE\" | tr -d '\\n'   # macOS"
echo "       base64 -w 0 \"$KEYSTORE_FILE\"              # Linux"
echo "=================================================================="
