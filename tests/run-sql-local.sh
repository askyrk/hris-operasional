#!/usr/bin/env bash
# Jalankan sebagai pengguna biasa dengan binari PostgreSQL dan pgcrypto lokal.
set -euo pipefail
cd "$(dirname "$0")/.."
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS
cluster=$(mktemp -d)
export PGHOST="$cluster" PGUSER=postgres PGDATABASE=postgres PGPORT=5432
export PGOPTIONS='-c client_min_messages=warning -c plpgsql.check_asserts=on'
cleanup() {
  if [[ -f "$cluster/data/postmaster.pid" ]]; then
    pg_ctl -D "$cluster/data" -m fast -w stop >/dev/null || return
  fi
  rm -rf -- "$cluster"
}
trap cleanup EXIT
initdb -D "$cluster/data" -U "$PGUSER" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$cluster/data" -l "$cluster/server.log" -o "-h '' -k '$cluster'" -w start >/dev/null
db=(psql -Xq -v ON_ERROR_STOP=1)
"${db[@]}" -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;'

for name in monitor-scope security-batch1b security-batch1c security-batch2a security-batch2b security-batch3; do
  createdb "$name"
  PGDATABASE="$name" "${db[@]}" -f "tests/$name.sql"
  echo "OK: $name.sql"
done

# Payload race 2A hanya memuat empat orang. Terapkan migrasi berikutnya
# tanpa menambahkan 1.001 karyawan dari data uji beban 2B.
export PGDATABASE=security-batch2a
"${db[@]}" -f sql/patch_audit_batch2b_20261230.sql -f sql/patch_audit_batch3_20261231.sql
bash tests/finalize-race.sh
