#!/usr/bin/env bash
# Applies legacy schema + all migrations to a scratch Postgres and runs RLS tests.
# Usage: PGHOST=/tmp PGPORT=5544 PGUSER=postgres supabase/tests/run_db_tests.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=namaz_test_$$
psql -v ON_ERROR_STOP=1 -q -c "create database $DB"
trap 'psql -q -c "drop database if exists $DB" >/dev/null' EXIT
P="psql -v ON_ERROR_STOP=1 -q -d $DB"
$P -f supabase/tests/supabase_stub.sql
$P -f supabase/schema.sql >/dev/null 2>&1
for f in supabase/migrations/*.sql; do $P -f "$f" >/dev/null 2>&1 || { echo "migration failed: $f"; $P -f "$f"; exit 1; }; done
echo "migrations applied; re-running for idempotency"
for f in supabase/migrations/*.sql; do $P -f "$f" >/dev/null 2>&1 || { echo "re-run failed: $f"; exit 1; }; done
$P -f supabase/tests/rls_test.sql 2>&1 | grep -E "PASS|FAIL|ERROR|PASSED"
$P -f supabase/tests/parity_test.sql 2>&1 | grep -E "PASS|FAIL|ERROR|PASSED"
