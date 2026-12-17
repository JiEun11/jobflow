#!/usr/bin/env bash
set -euo pipefail

mode=$1
pg_bin=${JOBFLOW_TEST_PG_BIN:-/usr/lib/postgresql/18/bin}
sandbox=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jf-checkpoint.XXXXXXXX")
trap '"$pg_bin/pg_ctl" -D "$sandbox/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$sandbox"' EXIT
"$pg_bin/initdb" -D "$sandbox/data" -U checkpoint_test --auth-local=trust --auth-host=reject --no-locale >/dev/null
"$pg_bin/pg_ctl" -D "$sandbox/data" -l "$sandbox/postgresql.log" -o "-c listen_addresses='' -k '$sandbox'" -w start >/dev/null
export PGHOST=$sandbox PGUSER=checkpoint_test PGDATABASE=postgres
export CHECKPOINT_TEST_DATABASE_URL="postgresql://checkpoint_test@localhost/postgres?host=$sandbox"
if [[ $mode == resume ]]; then
  "$pg_bin/pg_restore" --exit-on-error --no-owner --dbname=postgres "$CHECKPOINT_TEST_DUMP"
fi
code=0
node tests/fixtures/checkpoint-collector.mjs "$mode" || code=$?
if [[ $mode == produce && $code == 2 ]]; then
  "$pg_bin/pg_dump" --format=custom --no-owner --file="$CHECKPOINT_TEST_DUMP"
fi
exit "$code"
