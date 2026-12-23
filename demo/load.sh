#!/bin/sh
# Puts the credentials and every workflow into n8n and switches the workflows on.
# After changing a file in workflows/, start over with: npm run down && npm run up
set -e
done=/home/node/.n8n/.front-desk-loaded
[ -f "$done" ] && exit 0

# The first start creates the database and the key that locks the credentials.
n8n start > /tmp/first-start.log 2>&1 &
until wget -qO /dev/null http://127.0.0.1:5678/healthz/readiness; do sleep 1; done
kill $!
wait $! || true

n8n import:credentials --input=/demo/credentials.json
n8n import:workflow --separate --input=/workflows
for file in /workflows/*.json; do
  n8n publish:workflow --id="$(node -p "require('$file').id")"
done
touch "$done"
