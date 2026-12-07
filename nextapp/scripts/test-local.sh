#!/usr/bin/env bash
# Runs the Vitest suite against throwaway Postgres 16 + Redis 7 containers (schema from
# backend/db/schema.sql), then removes them. Needs Docker and Node; the tests run on the host.
# Container names differ from backend/scripts/test-local.sh, so both can run at once.
#
#   nextapp/scripts/test-local.sh                                         # every test file
#   nextapp/scripts/test-local.sh src/server/platform/ratelimit.test.ts   # one file (any vitest args)
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
pg=rr-next-test-pg; rd=rr-next-test-redis
docker rm -f "$pg" "$rd" >/dev/null 2>&1 || true
trap 'docker rm -f "$pg" "$rd" >/dev/null 2>&1 || true' EXIT
# Host ports are picked by Docker (bound to 127.0.0.1 only), so nothing clashes with other stacks.
docker run -d --name "$pg" -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=test --tmpfs /var/lib/postgresql/data postgres:16-alpine >/dev/null
docker run -d --name "$rd" -p 127.0.0.1::6379 redis:7-alpine >/dev/null
for _ in $(seq 60); do docker exec "$pg" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
# Each test loads the schema into its own Postgres schema; loading it once here fails fast if it is broken.
docker exec -i "$pg" psql -q -v ON_ERROR_STOP=1 -U postgres -c 'CREATE SCHEMA schema_check' -c 'SET search_path = schema_check' -f - < "$here/../backend/db/schema.sql" >/dev/null

export TEST_DATABASE_URL="postgres://postgres:test@$(docker port "$pg" 5432/tcp | head -1)/postgres"
export TEST_REDIS_ADDR="$(docker port "$rd" 6379/tcp | head -1)"
cd "$here"
npx vitest run "$@"
