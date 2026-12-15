#!/usr/bin/env bash
# Starts the app against a throwaway database for web/e2e/server.spec.ts.
# Needs POS_TEST_DATABASE_URL (a database you don't mind wiping) and a built web app (npm run build).
set -euo pipefail
: "${POS_TEST_DATABASE_URL:?set POS_TEST_DATABASE_URL to a throwaway database}"
cd "$(dirname "$0")/.."
export DATABASE_URL="$POS_TEST_DATABASE_URL"
uv run python -c "import os, psycopg; c = psycopg.connect(os.environ['DATABASE_URL'], autocommit=True); c.execute('drop schema public cascade; create schema public')"
uv run pos migrate >/dev/null
uv run pos import repcount tests/fixtures/repcount_sample.csv >/dev/null
echo "e2e-test-password" | uv run pos user e2e --password-stdin >/dev/null
export POS_COOKIE_SECURE=0 POS_WEB_DIST=web/dist
exec uv run pos serve --port "${POS_E2E_PORT:-8765}"
