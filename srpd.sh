#!/bin/sh

# Launcher of Stellaris-Discord-Presence (SRPD_du_pauvre) for Linux.

cd "$(dirname "$(readlink -f "$0")")" || exit 1
command -v node >/dev/null || { echo "Node.js 18 or later is required!"; exit 1; }
node -e 'process.exit(+process.versions.node.split(".")[0] >= 18 ? 0 : 1)' \
  || { echo "Node $(node -v) is too old: 18 or later is required."; exit 1; }
if [ ! -d node_modules/discord-rpc ] || [ ! -d node_modules/ws ]; then
  echo "First run: installing ws and discord-rpc into ./node_modules"
  npm install --no-audit --no-fund || exit 1
fi

exec node pont.js "$@"
