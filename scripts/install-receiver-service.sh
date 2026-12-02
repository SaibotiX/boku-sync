#!/bin/sh
# Installs the receiver as a systemd user service, so it runs whenever you are logged in and the
# userscript always finds it (needed on Bokuwiese and in Firefox, handy everywhere).
#   sh scripts/install-receiver-service.sh [sync root]   default sync root: ~/boku-sync
# Settings live in ${XDG_CONFIG_HOME:-~/.config}/boku-sync/receiver.env (root, port, token); edit it and run
#   systemctl --user restart boku-sync-receiver
set -eu
REPO=$(cd "$(dirname "$0")/.." && pwd)
ROOT=${1:-$HOME/boku-sync}
CONF=${XDG_CONFIG_HOME:-$HOME/.config}
ENV_FILE=$CONF/boku-sync/receiver.env
UNIT=$CONF/systemd/user/boku-sync-receiver.service

mkdir -p "$CONF/boku-sync" "$CONF/systemd/user"
if [ ! -f "$ENV_FILE" ]; then
  TOKEN=$(python3 -c 'import secrets; print(secrets.token_urlsafe(18))')
  (umask 077; printf 'BOKU_SYNC_ROOT=%s\nBOKU_SYNC_PORT=8765\nBOKU_SYNC_TOKEN=%s\n' "$ROOT" "$TOKEN" > "$ENV_FILE")
  echo "Created $ENV_FILE with a new token."
else
  echo "Keeping the existing $ENV_FILE."
fi
cat > "$UNIT" <<UNIT_EOF
[Unit]
Description=boku-sync receiver (writes the files the userscript hands over)

[Service]
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/env python3 "$REPO/src/boku_sync_receiver.py" --root "\${BOKU_SYNC_ROOT}" --port "\${BOKU_SYNC_PORT}" --token "\${BOKU_SYNC_TOKEN}"
Restart=on-failure

[Install]
WantedBy=default.target
UNIT_EOF
systemctl --user daemon-reload
systemctl --user enable --now boku-sync-receiver
systemctl --user --no-pager --lines=3 status boku-sync-receiver || true
echo
echo "Enter this token once in the panel under Settings > Receiver token:"
grep '^BOKU_SYNC_TOKEN=' "$ENV_FILE" | cut -d= -f2-
