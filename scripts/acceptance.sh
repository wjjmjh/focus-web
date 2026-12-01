#!/usr/bin/env bash
# Two-account API acceptance suite: tenant isolation (F01/F09), content
# isolation (F10), validation (C01/R11), lifecycle (C09/T05), idempotency
# (C02/R01/T02), restore (F06/R07/R10/T03), generation fencing (R06/T01/T04),
# immutability (D06), sessions (S01), rate limits (S03). Boots an isolated
# stack; never touches a real workspace.
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=focus-acceptance
B=http://localhost:8180
cat > /tmp/focus-acceptance-override.yml <<'YML'
services:
  api:
    ports: !override
      - "127.0.0.1:3101:3001"
  web:
    ports: !override
      - "127.0.0.1:8180:80"
YML
cleanup() {
  docker compose -p $PROJECT -f docker-compose.yml -f /tmp/focus-acceptance-override.yml down -v >/dev/null 2>&1 || true
  rm -f /tmp/focus-acc-*.cj
}
trap cleanup EXIT

docker compose -p $PROJECT -f docker-compose.yml -f /tmp/focus-acceptance-override.yml up -d --build
for i in $(seq 1 60); do curl -sf $B/api/health >/dev/null 2>&1 && break; sleep 2; done

fail() { echo "FAIL: $1" >&2; exit 1; }
NOW=2026-01-01T00:00:00.000Z

reg() { curl -s -c /tmp/focus-acc-$1.cj -H 'Content-Type: application/json' \
  -d "{\"username\":\"$1\",\"password\":\"throwaway-$1-pw\"}" $B/api/auth/register >/dev/null; }
reg accalice; reg accbob
A=/tmp/focus-acc-accalice.cj; BOB=/tmp/focus-acc-accbob.cj

gen() { curl -s -b "$1" $B/api/sync/snapshot | python3 -c "import json,sys; print(json.load(sys.stdin)['generation'])"; }
# push <cookiejar> <generation> <changes-json-array>
push() { curl -s -b "$1" -H 'Content-Type: application/json' \
  -d "{\"clientId\":\"t\",\"account\":\"\",\"generation\":$2,\"changes\":$3}" $B/api/sync/push; }
pushcode() { curl -s -o /dev/null -w '%{http_code}' -b "$1" -H 'Content-Type: application/json' \
  -d "{\"clientId\":\"t\",\"generation\":$2,\"changes\":$3}" $B/api/sync/push; }

GA=$(gen $A); GB=$(gen $BOB)

# T04: protocol 3 announced; generation-less writes are refused outright
curl -s $B/api/health | grep -q '"protocol":3' || fail "T04 protocol not 3"
code=$(curl -s -o /dev/null -w '%{http_code}' -b $A -H 'Content-Type: application/json' \
  -d '{"clientId":"t","changes":[{"table":"tags","op":"delete","key":"x"}]}' $B/api/sync/push)
[ "$code" = 409 ] || fail "T04 generation-less write accepted ($code)"

T=11111111-1111-4111-8111-111111111111
P=22222222-2222-4222-8222-222222222222

# F01: bob cannot tombstone alice's row; both own settings/app
push $A $GA "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$P\",\"data\":{\"id\":\"$P\",\"name\":\"proj\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0},{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$T\",\"data\":{\"id\":\"$T\",\"projectId\":\"$P\",\"title\":\"alice secret\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]" | grep -q '"version":1' || fail "alice push"
push $BOB $GB "[{\"table\":\"tasks\",\"op\":\"delete\",\"key\":\"$T\"}]" >/dev/null
curl -s -b $A $B/api/sync/snapshot | grep -q "alice secret" || fail "F01 cross-account delete affected alice"
curl -s -b $BOB $B/api/sync/snapshot | grep -q "alice secret" && fail "F01 bob sees alice data"
push $A $GA '[{"table":"settings","op":"put","key":"app","data":{"key":"app","value":{}},"baseVersion":0}]' | grep -q '"applied":\[{' || fail "F01 settings alice"
push $BOB $GB '[{"table":"settings","op":"put","key":"app","data":{"key":"app","value":{}},"baseVersion":0}]' | grep -q '"applied":\[{' || fail "F01 settings bob"

# C01: malformed record → 400
code=$(pushcode $A $GA '[{"table":"tasks","op":"put","key":"x","data":{"id":"x","title":1},"baseVersion":0}]')
[ "$code" = 400 ] || fail "C01 expected 400, got $code"

# C09: orphan child (parent nowhere) tombstoned + conflicted
push $A $GA '[{"table":"tasks","op":"put","key":"99999999-9999-4999-8999-999999999999","data":{"id":"99999999-9999-4999-8999-999999999999","projectId":"00000000-0000-4000-8000-000000000000","title":"orphan","status":"backlog","priority":"none","tagIds":[],"sortOrder":"a","createdAt":"'$NOW'","updatedAt":"'$NOW'"},"baseVersion":0}]' | grep -q '"conflicts":\[{' || fail "C09 orphan"

# T05: a REJECTED parent put (tombstone) must not leave live children
DEADP=44444444-4444-4444-8444-444444444444
DEADT=44444444-4444-4444-8444-444444444445
push $A $GA "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$DEADP\",\"data\":{\"id\":\"$DEADP\",\"name\":\"doomed\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]" >/dev/null
push $A $GA "[{\"table\":\"projects\",\"op\":\"delete\",\"key\":\"$DEADP\"}]" >/dev/null
push $A $GA "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$DEADP\",\"data\":{\"id\":\"$DEADP\",\"name\":\"resurrect\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0},{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$DEADT\",\"data\":{\"id\":\"$DEADT\",\"projectId\":\"$DEADP\",\"title\":\"ghost child\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]" | grep -q '"conflicts":' || fail "T05 push failed"
curl -s -b $A $B/api/sync/snapshot | grep -q '"ghost child"' && fail "T05 live orphan child created"

# C02/R01: idempotent replay; mismatched payload under a reused id conflicts
push $A $GA "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$P\",\"data\":{\"id\":\"$P\",\"name\":\"proj\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0,\"opId\":\"replay-1\"}]" >/dev/null
push $A $GA "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$P\",\"data\":{\"id\":\"$P\",\"name\":\"proj\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0,\"opId\":\"replay-1\"}]" | grep -q '"conflicts":\[\]' || fail "C02 replay conflicted"
push $A $GA "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$P\",\"data\":{\"id\":\"$P\",\"name\":\"DIFFERENT\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":2,\"opId\":\"replay-1\"}]" | grep -q '"conflicts":\[{' || fail "R01 mismatched replay was acked"

# T02: a replayed MERGE answers with the stored merged row, not a bare version
VNOW=$(curl -s -b $A $B/api/sync/snapshot | python3 -c "
import json,sys
d=json.load(sys.stdin)
print([r['_v'] for r in d['tables']['projects'] if r['id']=='$P'][0])")
STALE=$((VNOW - 1))
R1=$(push $A $GA "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$P\",\"data\":{\"id\":\"$P\",\"name\":\"merge me\",\"_f\":{\"name\":999999999999999},\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":$STALE,\"opId\":\"merge-replay-1\"}]")
echo "$R1" | grep -q '"merged":\[{' || fail "T02 setup did not merge"
R2=$(push $A $GA "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$P\",\"data\":{\"id\":\"$P\",\"name\":\"merge me\",\"_f\":{\"name\":999999999999999},\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":$STALE,\"opId\":\"merge-replay-1\"}]")
echo "$R2" | grep -q '"merged":\[{' || fail "T02 replay lost the merged outcome"
echo "$R2" | grep -q '"data":' || fail "T02 replay carries no merged data"

# F09/F10/D06: file isolation, content isolation, immutability
printf 'bytes-one' | curl -s -o /dev/null -b $A -X PUT -H 'Content-Type: text/html' --data-binary @- $B/api/files/acc-f1
curl -s -o /dev/null -w '%{http_code}' -b $BOB $B/api/files/acc-f1 | grep -q 404 || fail "F09 bob read alice file"
curl -s -D - -o /dev/null -b $A $B/api/files/acc-f1 | grep -qi 'content-disposition: attachment' || fail "F10 html not attachment"
curl -s -D - -o /dev/null -b $A $B/api/files/acc-f1 | grep -qi 'content-security-policy: sandbox' || fail "F10 no sandbox"
printf 'bytes-one' | curl -s -o /dev/null -b $A -X PUT -H 'Content-Type: text/html' --data-binary @- $B/api/files/acc-f1
code=$(printf 'much-longer-different-bytes' | curl -s -o /dev/null -w '%{http_code}' -b $A -X PUT -H 'Content-Type: text/plain' --data-binary @- $B/api/files/acc-f1)
[ "$code" = 409 ] || fail "D06 different-size overwrite acked ($code)"

# R08: full-account cache identity; legacy unscoped URLs become uncacheable
AID=$(curl -s -b $A $B/api/me | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")
code=$(curl -s -o /dev/null -w '%{http_code}' -b $A "$B/api/files/acc-f1?acct=$AID")
[ "$code" = 200 ] || fail "R08 own full-id fragment refused ($code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -b $A "$B/api/files/acc-f1?acct=deadbeef-0000-4000-8000-000000000000")
[ "$code" = 404 ] || fail "R08 foreign acct fragment served ($code)"
curl -s -D - -o /dev/null -b $A "$B/api/files/acc-f1" | grep -qi 'cache-control: private, no-store' || fail "R08 legacy URL still long-cached"
curl -s -D - -o /dev/null -b $A "$B/api/files/acc-f1?acct=$AID" | grep -qi 'immutable' || fail "R08 scoped URL not cacheable"

# S01: bogus session rejected
curl -s -o /dev/null -w '%{http_code}' -H 'Cookie: focus_session=bogus' $B/api/me | grep -q 401 || fail "S01"

# S03: rate limit on login
for i in $(seq 1 11); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{"username":"accalice","password":"wrong"}' $B/api/auth/login)
done
[ "$code" = 429 ] || fail "S03 expected 429, got $code"

# R11: invalid due date rejected
code=$(pushcode $A $GA "[{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$T\",\"data\":{\"id\":\"$T\",\"projectId\":\"$P\",\"title\":\"t\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"dueDate\":\"not-a-date\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]")
[ "$code" = 400 ] || fail "R11 invalid dueDate accepted ($code)"

# Recurrence: a valid repeat rule round-trips; a malformed one is rejected
RT=aaaaaaa3-3333-4333-8333-333333333333
R=$(push $A $GA "[{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$RT\",\"data\":{\"id\":\"$RT\",\"projectId\":\"$P\",\"title\":\"habit\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"dueDate\":\"2026-09-24\",\"recurrence\":{\"freq\":\"weekly\",\"interval\":2},\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]")
echo "$R" | grep -q '"conflicts":\[\]' || fail "recurrence: valid rule conflicted: $R"
curl -s -b $A $B/api/sync/snapshot | grep -q '"recurrence":{"freq":"weekly","interval":2}' || fail "recurrence: rule lost in snapshot"
code=$(pushcode $A $GA "[{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$RT\",\"data\":{\"id\":\"$RT\",\"projectId\":\"$P\",\"title\":\"habit\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"recurrence\":{\"freq\":\"hourly\",\"interval\":1},\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":1}]")
[ "$code" = 400 ] || fail "recurrence: invalid freq accepted ($code)"
push $A $GA "[{\"table\":\"tasks\",\"op\":\"delete\",\"key\":\"$RT\"}]" >/dev/null

# Difficulty: a valid level round-trips; an unknown dino is rejected
DT=aaaaaaa5-5555-4555-8555-555555555555
R=$(push $A $GA "[{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$DT\",\"data\":{\"id\":\"$DT\",\"projectId\":\"$P\",\"title\":\"boss fight\",\"status\":\"backlog\",\"priority\":\"none\",\"difficulty\":\"brutal\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]")
echo "$R" | grep -q '"conflicts":\[\]' || fail "difficulty: valid level conflicted: $R"
curl -s -b $A $B/api/sync/snapshot | grep -q '"difficulty":"brutal"' || fail "difficulty: level lost in snapshot"
code=$(pushcode $A $GA "[{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$DT\",\"data\":{\"id\":\"$DT\",\"projectId\":\"$P\",\"title\":\"boss fight\",\"status\":\"backlog\",\"priority\":\"none\",\"difficulty\":\"dragon\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":1}]")
[ "$code" = 400 ] || fail "difficulty: unknown level accepted ($code)"
push $A $GA "[{\"table\":\"tasks\",\"op\":\"delete\",\"key\":\"$DT\"}]" >/dev/null

# Tag color: a chosen color survives the round trip; an oversize one is rejected
TGC=aaaaaaa4-4444-4444-8444-444444444444
R=$(push $A $GA "[{\"table\":\"tags\",\"op\":\"put\",\"key\":\"$TGC\",\"data\":{\"id\":\"$TGC\",\"name\":\"favcolor\",\"color\":\"#0f1e2d\",\"createdAt\":\"$NOW\"},\"baseVersion\":0}]")
echo "$R" | grep -q '"conflicts":\[\]' || fail "tag color: valid color conflicted: $R"
curl -s -b $A $B/api/sync/snapshot | grep -q '"color":"#0f1e2d"' || fail "tag color: color lost in snapshot"
code=$(pushcode $A $GA "[{\"table\":\"tags\",\"op\":\"put\",\"key\":\"$TGC\",\"data\":{\"id\":\"$TGC\",\"name\":\"favcolor\",\"color\":\"#123456789012345678901234567890123\",\"createdAt\":\"$NOW\"},\"baseVersion\":1}]")
[ "$code" = 400 ] || fail "tag color: oversize color accepted ($code)"
push $A $GA "[{\"table\":\"tags\",\"op\":\"delete\",\"key\":\"$TGC\"}]" >/dev/null

# R07 + F06 + T03: restore with attachments; cleanup cancelled; idempotent
printf 'keepme' | curl -s -o /dev/null -b $A -X PUT -H 'Content-Type: text/plain' --data-binary @- $B/api/files/acc-keep
KT=aaaaaaa1-1111-4111-8111-111111111111; KA=aaaaaaa2-2222-4222-8222-222222222222
push $A $GA "[{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$KT\",\"data\":{\"id\":\"$KT\",\"projectId\":\"$P\",\"title\":\"holder\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0},{\"table\":\"attachments\",\"op\":\"put\",\"key\":\"$KA\",\"data\":{\"id\":\"$KA\",\"taskId\":\"$KT\",\"projectId\":\"$P\",\"name\":\"k.txt\",\"mimeType\":\"text/plain\",\"size\":6,\"storageKey\":\"acc-keep\",\"createdAt\":\"$NOW\"},\"baseVersion\":0},{\"table\":\"attachments\",\"op\":\"delete\",\"key\":\"$KA\"}]" >/dev/null
QUEUED=$(docker compose -p $PROJECT exec -T db psql -U focus -d focus -t -c "SELECT count(*) FROM file_cleanup WHERE object_key LIKE '%acc-keep'" | tr -d ' ')
[ "$QUEUED" = "1" ] || fail "R07 delete did not queue cleanup"
RESTORE_BODY="{\"tables\":{\"projects\":[{\"id\":\"$P\",\"name\":\"Restored\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"}],\"tasks\":[{\"id\":\"$KT\",\"projectId\":\"$P\",\"title\":\"restored task\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"}],\"attachments\":[{\"id\":\"$KA\",\"taskId\":\"$KT\",\"projectId\":\"$P\",\"name\":\"k.txt\",\"mimeType\":\"text/plain\",\"size\":6,\"storageKey\":\"acc-keep\",\"createdAt\":\"$NOW\"}]},\"files\":[\"acc-keep\"],\"opId\":\"restore-op-1\"}"
curl -s -b $A -H 'Content-Type: application/json' -d "$RESTORE_BODY" $B/api/restore | grep -q '"ok":true' || fail "F06 restore"
GA2=$(gen $A)
[ "$GA2" != "$GA" ] || fail "F06 generation did not advance"
QUEUED=$(docker compose -p $PROJECT exec -T db psql -U focus -d focus -t -c "SELECT count(*) FROM file_cleanup WHERE object_key LIKE '%acc-keep'" | tr -d ' ')
[ "$QUEUED" = "0" ] || fail "R07 restored file still scheduled for deletion"
curl -s -b $A $B/api/sync/snapshot | grep -q '"Restored"' || fail "F06 workspace not replaced"
curl -s -b $A $B/api/sync/snapshot | grep -q 'alice secret' && fail "F06 old data survived"

# T03: replaying the same activation confirms, never re-activates
GA3=$(curl -s -b $A -H 'Content-Type: application/json' -d "$RESTORE_BODY" $B/api/restore | python3 -c "import json,sys; print(json.load(sys.stdin)['generation'])")
[ "$GA3" = "$GA2" ] || fail "T03 replay re-activated (generation $GA2 -> $GA3)"
code=$(curl -s -o /dev/null -w '%{http_code}' -b $A -H 'Content-Type: application/json' -d "{\"tables\":{\"projects\":[{\"id\":\"$P\",\"name\":\"Other\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"}]},\"files\":[],\"opId\":\"restore-op-1\"}" $B/api/restore)
[ "$code" = 409 ] || fail "T03 different payload under reused restore id accepted ($code)"

# T01/R06: pushes carrying the pre-restore generation are refused and the
# replacement stays clean
code=$(pushcode $A $GA "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$P\",\"data\":{\"id\":\"$P\",\"name\":\"stale\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]")
[ "$code" = 409 ] || fail "R06 stale generation accepted ($code)"
curl -s -b $A $B/api/sync/snapshot | grep -q '"stale"' && fail "R06 stale write leaked into replacement"

# R10: unstaged reference refused untouched; broken graph 400
BEFORE=$(curl -s -b $A $B/api/sync/snapshot)
code=$(curl -s -o /dev/null -w '%{http_code}' -b $A -H 'Content-Type: application/json' -d "{\"tables\":{\"projects\":[{\"id\":\"$P\",\"name\":\"X\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"}],\"tasks\":[{\"id\":\"$KT\",\"projectId\":\"$P\",\"title\":\"h\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"}],\"attachments\":[{\"id\":\"$KA\",\"taskId\":\"$KT\",\"projectId\":\"$P\",\"name\":\"m.txt\",\"mimeType\":\"text/plain\",\"size\":1,\"storageKey\":\"never-staged\",\"createdAt\":\"$NOW\"}]},\"files\":[]}" $B/api/restore)
[ "$code" = 409 ] || fail "R10 unstaged reference accepted ($code)"
AFTER=$(curl -s -b $A $B/api/sync/snapshot)
[ "$BEFORE" = "$AFTER" ] || fail "R10 failed restore modified the workspace"
code=$(curl -s -o /dev/null -w '%{http_code}' -b $A -H 'Content-Type: application/json' -d "{\"tables\":{\"tasks\":[{\"id\":\"$KT\",\"projectId\":\"00000000-0000-4000-8000-000000000009\",\"title\":\"orphan\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"}]},\"files\":[]}" $B/api/restore)
[ "$code" = 400 ] || fail "R10 broken graph accepted ($code)"

# U03: a fully REVERSED three-level graph (activity, task, project) - the
# deepest dependency case - commits the same valid graph as parent-first
# order. (Representative worst case, not an enumeration of permutations.)
GP=cccccccc-1111-4111-8111-111111111111
GT=cccccccc-2222-4222-8222-222222222222
GACT=cccccccc-3333-4333-8333-333333333333
REV="[{\"table\":\"taskActivities\",\"op\":\"put\",\"key\":\"$GACT\",\"data\":{\"id\":\"$GACT\",\"taskId\":\"$GT\",\"type\":\"created\",\"createdAt\":\"$NOW\"},\"baseVersion\":0},{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$GT\",\"data\":{\"id\":\"$GT\",\"projectId\":\"$GP\",\"title\":\"deep child\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0},{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$GP\",\"data\":{\"id\":\"$GP\",\"name\":\"deep parent\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]"
R=$(push $A $GA2 "$REV")
echo "$R" | grep -q '"conflicts":\[\]' || fail "U03 reversed graph conflicted: $R"
SNAP=$(curl -s -b $A $B/api/sync/snapshot)
echo "$SNAP" | grep -q '"deep child"' || fail "U03 reversed-order task lost"
echo "$SNAP" | python3 -c "
import json,sys
d=json.load(sys.stdin)
acts=[a for a in d['tables'].get('taskActivities',[]) if a['id']=='$GACT']
assert acts, 'U03 reversed-order activity lost'
" || fail "U03 reversed-order activity lost"
push $A $GA2 "[{\"table\":\"projects\",\"op\":\"delete\",\"key\":\"$GP\"}]" >/dev/null

# V03: a parent accepted earlier in the SAME batch and then deleted must
# not vouch for a child created after the delete
VP=dddddddd-1111-4111-8111-111111111111
VT=dddddddd-2222-4222-8222-222222222222
push $A $GA2 "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$VP\",\"data\":{\"id\":\"$VP\",\"name\":\"blink\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0},{\"table\":\"projects\",\"op\":\"delete\",\"key\":\"$VP\"},{\"table\":\"tasks\",\"op\":\"put\",\"key\":\"$VT\",\"data\":{\"id\":\"$VT\",\"projectId\":\"$VP\",\"title\":\"blink child\",\"status\":\"backlog\",\"priority\":\"none\",\"tagIds\":[],\"sortOrder\":\"a\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]" >/dev/null
curl -s -b $A $B/api/sync/snapshot | grep -q '"blink child"' && fail "V03 live child under deleted parent"
curl -s -b $A $B/api/sync/snapshot | grep -q '"blink"' && fail "V03 deleted parent still live"

# Cascade: deleting the project tombstones its tasks server-side
push $A $GA2 "[{\"table\":\"projects\",\"op\":\"delete\",\"key\":\"$P\"}]" >/dev/null
curl -s -b $A $B/api/sync/snapshot | grep -q '"restored task"' && fail "cascade left orphan task"

# R09: the app CSP permits the zip worker
curl -sI $B/ | grep -qi "worker-src 'self' blob:" || fail "R09 worker-src missing from CSP"

# Second boot against a NON-EMPTY database: every migration statement must
# be idempotent, and a restart must leave a working schema. This is the
# incident class where positional version gating skipped mid-list inserts
# on long-lived volumes while every fresh test stack stayed green.
docker compose -p $PROJECT -f docker-compose.yml -f /tmp/focus-acceptance-override.yml restart api >/dev/null 2>&1
for i in $(seq 1 30); do
  curl -sf $B/api/health >/dev/null 2>&1 && break
  sleep 1
done
curl -sf $B/api/health >/dev/null || fail "second boot: api did not come back"
SB=eeeeeeee-1111-4111-8111-111111111111
R=$(push $A $GA2 "[{\"table\":\"projects\",\"op\":\"put\",\"key\":\"$SB\",\"data\":{\"id\":\"$SB\",\"name\":\"second boot\",\"createdAt\":\"$NOW\",\"updatedAt\":\"$NOW\"},\"baseVersion\":0}]")
echo "$R" | grep -q '"conflicts":\[\]' || fail "second-boot push failed: $R"
push $A $GA2 "[{\"table\":\"projects\",\"op\":\"delete\",\"key\":\"$SB\"}]" >/dev/null

echo "acceptance: all checks passed"
