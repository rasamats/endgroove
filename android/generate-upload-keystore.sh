#!/usr/bin/env bash
# Generates a private Google Play App Signing upload keystore (RSA 2048, 25-year validity)
# and writes gitignored android/keystore.properties for local builds + GitHub Secrets guidance.
#
# Usage:
#   ./android/generate-upload-keystore.sh
#   KEYSTORE_PASS="..." KEY_PASS="..." ./android/generate-upload-keystore.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
KEYSTORE_FILE="${KEYSTORE_FILE:-$SCRIPT_DIR/endgroove-upload.jks}"
KEY_ALIAS="${KEY_ALIAS:-endgroove-upload}"
DNAME="${DNAME:-CN=Endgroove, OU=Mobile, O=Endgroove, L=Newton, ST=MA, C=US}"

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

keytool -genkeypair -v \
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
echo "       base64 -w 0 \"$KEYSTORE_FILE\"   # Linux"
echo "       base64 -i \"$KEYSTORE_FILE\" | tr -d '\\n'   # macOS"
echo "=================================================================="
