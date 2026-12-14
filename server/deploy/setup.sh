#!/bin/bash
# One-time setup of a fresh Vultr Ubuntu 24.04 server for Focus Bestie (run as root). Claude 2026-12-13.
# Expects the app in /root/focus_server (copied by tools/focus_cloud/push.py) and the secrets in /root/focus_secrets.
set -euo pipefail
apt-get update -y
apt-get install -y python3-venv ffmpeg unattended-upgrades curl
id focus >/dev/null 2>&1 || useradd --system --home /srv/focus --shell /usr/sbin/nologin focus
mkdir -p /srv/focus/app /srv/focus/data /srv/focus/secrets
rsync -a --delete /root/focus_server/ /srv/focus/app/ 2>/dev/null || cp -a /root/focus_server/. /srv/focus/app/
[ -d /root/focus_secrets ] && cp -a /root/focus_secrets/. /srv/focus/secrets/
# first setup only: the families' data from the PC (never overwrites data already on the server)
if [ -d /root/focus_data/focus_buddy ] && [ ! -e /srv/focus/data/focus_buddy ]; then cp -a /root/focus_data/focus_buddy /srv/focus/data/; fi
mkdir -p /srv/focus/data/focus_buddy
[ -f /srv/focus/focus.env ] || cp /srv/focus/app/deploy/focus.env.example /srv/focus/focus.env
python3 -m venv /srv/focus/venv
/srv/focus/venv/bin/pip install -q --upgrade pip
/srv/focus/venv/bin/pip install -q -r /srv/focus/app/requirements.txt
chown -R focus:focus /srv/focus/data
chown -R root:focus /srv/focus/secrets && chmod 750 /srv/focus/secrets && chmod 640 /srv/focus/secrets/* || true
cp /srv/focus/app/deploy/focus.service /srv/focus/app/deploy/focus-backup.service /srv/focus/app/deploy/focus-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now focus.service focus-backup.timer
# Cloudflare tunnel: no open ports. The token comes from the tunnel the owner's account creates (push.py puts it here).
if [ -f /srv/focus/secrets/tunnel_token ]; then
  if ! command -v cloudflared >/dev/null; then
    curl -fsSL -o /tmp/cloudflared.deb https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
    dpkg -i /tmp/cloudflared.deb
  fi
  cloudflared service install "$(cat /srv/focus/secrets/tunnel_token)" || true
fi
# Firewall: SSH only (the app is reached through the tunnel)
ufw allow OpenSSH && ufw --force enable
sleep 2; curl -fsS http://127.0.0.1:8080/healthz && echo " focus server up"
