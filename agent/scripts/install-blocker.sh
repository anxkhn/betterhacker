#!/usr/bin/env bash
set -euo pipefail
root="$(dirname "$(dirname "$(realpath "$0")")")/.runtime"
mkdir -p "$root"
version=2026.1103.1743
# 1Hosts v8.09.02. To update a file, read the changes first, then set the new version and SHA-256.
hosts_commit=7a4588e87bcf7e86e0b8169d391b8422bd3c5d36

fetch() {
  curl -fsSL --max-time 120 "$1" -o "$3.tmp"
  local actual
  actual="$(openssl dgst -sha256 -r "$3.tmp" | cut -d' ' -f1)"
  if [[ "$actual" != "$2" ]]; then
    rm -f "$3.tmp"
    echo "Wrong SHA-256 for $1: $actual" >&2
    exit 1
  fi
  mv "$3.tmp" "$3"
}

fetch "https://github.com/uBlockOrigin/uBOL-home/releases/download/$version/uBOLite_$version.chromium.zip" \
  79236476535b63706749e088e0ce99bb31d3d2ff15fabb4d7e990be23d6e4613 "$root/ubol.zip"
fetch "https://raw.githubusercontent.com/badmojr/1Hosts/$hosts_commit/Xtra/adblock.txt" \
  200ee8a0e20d708b731c44e8c5cd8d219b927db6525f77a4341e8aa9c8678bf1 "$root/1hosts-xtra.txt"
unzip -q -o "$root/ubol.zip" -d "$root/ubol"
printf 'Installed official uBOL %s and 1Hosts Xtra in %s\n' "$version" "$root"
