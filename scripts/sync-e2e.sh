#!/usr/bin/env bash
# Boots an isolated full stack and runs the real-sync e2e suite against it.
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=focus-synctest
cat > /tmp/focus-synctest-override.yml <<'YML'
services:
  api:
    ports: !override
      - "127.0.0.1:3201:3001"
  web:
    ports: !override
      - "127.0.0.1:8280:80"
YML

cleanup() {
  docker compose -p $PROJECT -f docker-compose.yml -f /tmp/focus-synctest-override.yml down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker compose -p $PROJECT -f docker-compose.yml -f /tmp/focus-synctest-override.yml up -d --build
for i in $(seq 1 60); do
  curl -sf http://localhost:8280/api/health >/dev/null 2>&1 && break
  sleep 2
done
curl -sf http://localhost:8280/api/health >/dev/null

SYNC_BASE_URL=http://localhost:8280 npx playwright test -c playwright.sync.config.ts "$@"
