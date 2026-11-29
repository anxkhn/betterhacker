#!/usr/bin/env bash
set -euo pipefail
root="$(dirname "$(dirname "$(realpath "$0")")")/.runtime"
mkdir -p "$root"
version=2026.1103.1743
asset=706518451
gh api "repos/uBlockOrigin/uBOL-home/releases/assets/$asset" -H 'Accept: application/octet-stream' > "$root/ubol.zip"
unzip -q -o "$root/ubol.zip" -d "$root/ubol"
curl -fL --max-time 60 https://raw.githubusercontent.com/badmojr/1Hosts/master/Xtra/adblock.txt -o "$root/1hosts-xtra.txt.tmp"
mv "$root/1hosts-xtra.txt.tmp" "$root/1hosts-xtra.txt"
printf 'Installed official uBOL %s and 1Hosts Xtra in %s\n' "$version" "$root"
