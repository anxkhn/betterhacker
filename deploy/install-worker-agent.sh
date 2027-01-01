#!/usr/bin/env bash
# Install or update the screenshot agent as a system service with its own user.
# Run as root from a checkout: sudo bash deploy/install-worker-agent.sh
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run this script as root.' >&2; exit 1; }

here="$(dirname "$(realpath "$0")")"
source="$(dirname "$here")/agent"
target=/opt/betterhacker/agent
shared=/opt/betterhacker/shared
env_file=/etc/betterhacker/worker-agent.env
unit=betterhacker-worker-agent.service

for tool in node npm nft curl openssl unzip pdftoppm; do
  command -v "$tool" >/dev/null || { echo "Install $tool first." >&2; exit 1; }
done
case "$(realpath "$(command -v node)")" in
  /home/*|/root/*) echo 'Install Node for all users. The service cannot read home directories.' >&2; exit 1 ;;
esac

id betterhacker >/dev/null 2>&1 ||
  useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin betterhacker
systemctl stop "$unit" 2>/dev/null || true

# Root owns the code and the browser, so an attacker in the service cannot change them.
install -d -m 755 /opt/betterhacker "$target"
if [[ "$source" != "$target" ]]; then
  rm -rf "$target/src"
  tar -C "$source" --exclude=./node_modules --exclude=./.runtime --exclude='./.env*' -cf - . |
    tar -C "$target" --no-same-owner -xf -
  rm -rf "$shared"
  cp -r "$(dirname "$here")/shared" "$shared"
fi
chown -R root:root "$target" "$shared"
chmod -R go-w,a+rX "$target" "$shared"
umask 022
cd "$target"
rm -rf .runtime
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
bash scripts/install-blocker.sh
PLAYWRIGHT_BROWSERS_PATH="$target/.runtime/browsers" node scripts/ensure-browser.mjs

install -d -m 700 /etc/betterhacker
[[ -e "$env_file" ]] || install -m 600 "$source/.env.example" "$env_file"
chown root:root "$env_file"
chmod 600 "$env_file"

dns="$(awk '$1 == "nameserver" && $2 ~ /^[0-9.]+$/ { printf "%s%s", sep, $2; sep = ", " }' /etc/resolv.conf)"
[[ -n "$dns" ]] || { echo 'No IPv4 DNS server in /etc/resolv.conf.' >&2; exit 1; }
sed "s/^define dns = .*/define dns = { $dns }/" "$here/betterhacker-worker-agent.nft" > /etc/betterhacker/worker-agent.nft
nft -c -f /etc/betterhacker/worker-agent.nft
install -d "/etc/systemd/system/$unit.d"
printf '[Service]\nIPAddressAllow=%s\n' "${dns//,/}" > "/etc/systemd/system/$unit.d/dns.conf"

# LXC and Incus switch this off for all services in a container (zzz-lxc-service.conf). The last name wins.
printf '[Service]\nNoNewPrivileges=yes\n' > "/etc/systemd/system/$unit.d/zzzz-container.conf"

if [[ -e /etc/apparmor.d/abi/4.0 ]]; then
  install -m 644 "$here/betterhacker-chromium.apparmor" /etc/apparmor.d/betterhacker-chromium
  apparmor_parser -r /etc/apparmor.d/betterhacker-chromium ||
    echo 'AppArmor did not load the profile. Chromium can fail to start its sandbox.' >&2
fi

install -m 644 "$here/$unit" "/etc/systemd/system/$unit"
systemctl daemon-reload
systemctl enable "$unit"
if grep -Eq '^AGENT_TOKEN=.+' "$env_file"; then
  systemctl restart "$unit"
  systemctl --no-pager status "$unit"
else
  echo "Set AGENT_TOKEN in $env_file, then run: systemctl start $unit"
fi
