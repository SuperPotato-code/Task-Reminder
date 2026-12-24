#!/usr/bin/env bash
# Builds the Android app with the Android SDK's own tools (no Gradle, no libraries).
#   android/build.sh <out.apk> [--debug] [--version 1.2.3]
# Without KEYSTORE the result is left unsigned. With it: KEYSTORE=<file> KEYSTORE_PASSWORD=<password> [KEY_ALIAS=taskreminder]
set -euo pipefail
out="$(realpath -m "$1")"; shift
root="$(cd "$(dirname "$0")/.." && pwd)"
debug=""; version=""
while [ $# -gt 0 ]; do
  case "$1" in
    --debug) debug=1 ;;
    --version) version="$2"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
[ -n "$version" ] || version="$(node -p "require('$root/package.json').version")"
IFS=. read -r major minor patch <<< "$version"
code=$((major * 10000 + minor * 100 + patch))

sdk="${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
tools="$(ls -d "$sdk"/build-tools/3[4-9]* | sort -V | tail -1)"
jar="$sdk/platforms/android-34/android.jar"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{assets/sounds,res,gen,classes,dex} "$(dirname "$out")"

# the screens are the same files the Windows program shows
cp "$root"/src/index.html "$root"/src/bridge.js "$root"/src/whats-new.js "$work/assets/"
cp "$root"/src/sounds/*.mp3 "$work/assets/sounds/"
cp -r "$root"/android/res/. "$work/res/"
mkdir -p "$work/res/raw"
cp "$root"/src/sounds/*.mp3 "$work/res/raw/"
python3 "$root/android/make_sounds.py" "$work/res/raw"

manifest="$root/android/AndroidManifest.xml"
if [ -n "$debug" ]; then
  # test builds only: a stand-in update server on the test machine may be plain http
  sed 's/<application$/<application android:usesCleartextTraffic="true"/' "$manifest" > "$work/AndroidManifest.xml"
  manifest="$work/AndroidManifest.xml"
fi

"$tools/aapt2" compile --dir "$work/res" -o "$work/res.zip"
"$tools/aapt2" link -o "$work/base.apk" -I "$jar" --manifest "$manifest" -A "$work/assets" --java "$work/gen" \
  --min-sdk-version 26 --target-sdk-version 34 --version-code "$code" --version-name "$version" \
  ${debug:+--debug-mode} "$work/res.zip"
javac -nowarn -source 8 -target 8 -encoding utf-8 -classpath "$jar" -d "$work/classes" \
  $(find "$root/android/java" "$work/gen" -name '*.java')
"$tools/d8" --release --min-api 26 --lib "$jar" --output "$work/dex" $(find "$work/classes" -name '*.class')
(cd "$work/dex" && zip -q "$work/base.apk" classes.dex)
"$tools/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"
if [ -n "${KEYSTORE:-}" ]; then
  "$tools/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASSWORD --ks-key-alias "${KEY_ALIAS:-taskreminder}" --out "$out" "$work/aligned.apk"
  rm -f "$out.idsig"
else
  cp "$work/aligned.apk" "$out"
fi
echo "built $out (version $version, code $code)"
