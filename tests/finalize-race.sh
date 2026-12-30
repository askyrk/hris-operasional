#!/usr/bin/env bash
# Jalankan sesudah security-batch2a.sql pada basis data uji lokal yang sama.
set -euo pipefail
[[ ${PGHOST:-} = /* && -n ${PGDATABASE:-} ]] || { echo 'Perlu socket lokal dan database uji.' >&2; exit 1; }
db=(psql -XqAt -v ON_ERROR_STOP=1)
[[ "$("${db[@]}" -c "SELECT jsonb_array_length(payload) FROM test_2a_payload")" == 4 ]]
tmp=$(mktemp -d)
trap 'rm -f "$tmp/first" "$tmp/second" "$tmp/ready" "$tmp/release"; rmdir "$tmp"' EXIT
# Jaga transaksi pertama tetap terbuka sampai backend kedua benar-benar menunggu lock.
finalize="SELECT hr_finalize_eval_period(md5('c')::uuid,md5('race')::uuid,payload) FROM test_2a_payload;"
fifo="$tmp/release"
mkfifo "$fifo"
exec 3<>"$fifo"
"${db[@]}" >"$tmp/first" 2>&1 <<SQL &
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL test.actor='owner';
$finalize
\! touch '$tmp/ready' && read -r signal < '$fifo'
COMMIT;
SQL
first=$!
for i in {1..100}; do
  [[ ! -e "$tmp/ready" ]] || break
  kill -0 "$first" 2>/dev/null || { cat "$tmp/first"; exit 1; }
  sleep .05
done
[[ -e "$tmp/ready" ]] || { echo go >&3; exit 1; }
PGAPPNAME="race2a-$$" "${db[@]}" -c "SET ROLE authenticated; SET test.actor='second'; $finalize" >"$tmp/second" 2>&1 &
second=$!
blocked=f
for i in {1..100}; do
  blocked=$("${db[@]}" -c "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='race2a-$$' AND wait_event_type='Lock')")
  [[ $blocked == f ]] || break
  sleep .03
done
echo go >&3
wait "$first"
if wait "$second" || [[ $blocked != t ]] || ! grep -q 'Periode sudah final' "$tmp/second"; then
  cat "$tmp/first" "$tmp/second"
  exit 1
fi
"${db[@]}" <<'SQL'
DO $$
DECLARE p uuid:=md5('race')::uuid;
BEGIN
  ASSERT (SELECT status='finalized' AND finalized_by=md5('owner')::uuid FROM os_eval_periods WHERE id=p);
  ASSERT (SELECT count(*)=4 AND count(DISTINCT employee_id)=4 AND bool_and(finalized_by=md5('owner')::uuid)
    FROM os_eval_snapshots WHERE period_id=p);
  ASSERT (SELECT count(*)=1 FROM hris_audit_logs WHERE action='FINALIZE_PERIOD' AND details->>'period_id'=p::text);
END $$;
SQL
echo 'OK: dua admin, satu finalisasi, empat snapshot, satu audit'
