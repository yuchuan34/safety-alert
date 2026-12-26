#!/usr/bin/env bash
# Build the companion APK without Android Studio / Gradle.
# Tested on Ubuntu 24.04 arm64 with:
#   apt packages: openjdk-17-jdk-headless aapt apksigner zipalign unzip
#   also available: python3
#
# Required environment variables:
#   ANDROID_JAR  path to an Android platform android.jar (API 34 used here)
#   R8_JAR       path to r8.jar (contains D8; e.g. r8-8.2.47.jar)
#   KEYSTORE     path to your own keystore (never commit it)
#   KEY_PASS     keystore password (and key password)
# Optional:
#   KEY_ALIAS    default: safetycall
#   APP_VERSION  default: 0.1.4 (only controls the output file name)
set -euo pipefail
cd "$(dirname "$0")"

: "${ANDROID_JAR:?Set ANDROID_JAR to an Android platform jar (e.g. android-34-ext12/android.jar)}"
: "${R8_JAR:?Set R8_JAR to r8.jar (contains D8)}"
: "${KEYSTORE:?Set KEYSTORE to your own .keystore path}"
: "${KEY_PASS:?Set KEY_PASS to the keystore password}"
KEY_ALIAS="${KEY_ALIAS:-safetycall}"
APP_VERSION="${APP_VERSION:-0.1.4}"
APP="out/safetycall-${APP_VERSION}.apk"

if [ ! -f "$KEYSTORE" ]; then
  echo "Keystore not found: $KEYSTORE" >&2
  echo "Create one first, for example:" >&2
  echo "  keytool -genkeypair -keystore \"$KEYSTORE\" -alias \"$KEY_ALIAS\" \\" >&2
  echo "    -keyalg RSA -keysize 2048 -validity 10000 -dname \"CN=Safety Call\"" >&2
  exit 1
fi

rm -rf build
mkdir -p build/classes build/dex out

javac --release 11 -Xlint:-options -cp "$ANDROID_JAR" -d build/classes \
  $(find src -name '*.java')
jar cf build/app-classes.jar -C build/classes .

java -cp "$R8_JAR" com.android.tools.r8.D8 \
  --release --lib "$ANDROID_JAR" --min-api 26 \
  --output build/dex build/app-classes.jar

aapt package -f -M AndroidManifest.xml -S res -I "$ANDROID_JAR" -F build/base.apk

python3 - <<'PY'
import zipfile
with zipfile.ZipFile('build/base.apk') as zi, zipfile.ZipFile('build/unsigned.apk', 'w', zipfile.ZIP_DEFLATED) as zo:
    for item in zi.infolist():
        zo.writestr(item, zi.read(item.filename))
    zo.write('build/dex/classes.dex', 'classes.dex')
PY

zipalign -f 4 build/unsigned.apk build/aligned.apk
apksigner sign --ks "$KEYSTORE" --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEY_PASS" --key-pass "pass:$KEY_PASS" \
  --out "$APP" build/aligned.apk
apksigner verify --verbose "$APP" | head -8
ls -l "$APP"
