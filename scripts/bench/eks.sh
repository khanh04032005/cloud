#!/usr/bin/env bash
# E03: một bậc tải trên hệ mới chạy ở EKS, cùng luồng và cùng cột CSV với e01.sh
# để so sánh thẳng với baseline Razzia gốc.
#
#   scripts/bench/eks.sh 50 random
#   for n in 50 100 200; do scripts/bench/eks.sh $n random; done
#
# Env: OUT (~/e03-eks), BASE_URL (mặc định lấy từ Ingress), NS (razzia), K6_CPUS (1-5)
# CPU server = pod socket (100 = 1 core), đọc cgroup trong pod mỗi ~1 s qua kubectl exec.
# k6 chạy từ máy này nên ack/join có cộng RTT tới Sydney: ghi rõ điều này trong báo cáo.
set -euo pipefail

N=${1:?usage: eks.sh <players> [random|end|immediate]}
MODE=${2:-random}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT=${OUT:-$HOME/e03-eks}
NS=${NS:-razzia}
K6_CPUS=${K6_CPUS:-1-5}
TAG=$N-$MODE

if [[ -z ${BASE_URL:-} ]]; then
  host=$(kubectl -n "$NS" get ingress razzia -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
  BASE_URL=http://$host
fi
PASSWORD=$(kubectl -n "$NS" get secret razzia-env -o jsonpath='{.data.MANAGER_PASSWORD}' | base64 -d)

mkdir -p "$OUT"
cd "$ROOT/role-d"
log() { printf '[%s] %s\n' "$(date +%T)" "$*"; }

pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT

# 0. hệ phải khỏe trước khi đo: socket ready và đủ 3 worker Kafka
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$BASE_URL/health/ready" || true)
[[ $code == 200 ]] || { log "$BASE_URL/health/ready trả $code"; exit 1; }
not_ready=$(kubectl -n "$NS" get pods --no-headers | awk '{split($2, ready, "/"); if (ready[1] != ready[2] || $3 != "Running") print}')
[[ -z $not_ready ]] || { log "còn pod chưa sẵn sàng:"; echo "$not_ready"; exit 1; }
POD=$(kubectl -n "$NS" get pods -l app.kubernetes.io/component=socket -o jsonpath='{.items[0].metadata.name}')
log "target $BASE_URL, socket pod $POD"

# 1. CPU/RAM pod socket + CPU k6, cùng định dạng cpu-*.csv của e01.sh
TICK=$(getconf CLK_TCK)
(
  set +e
  read_cg() { kubectl -n "$NS" exec "$POD" -- sh -c \
    'awk "/^usage_usec/{print \$2}" /sys/fs/cgroup/cpu.stat; cat /sys/fs/cgroup/memory.current' 2>/dev/null | paste -sd' '; }
  read -r prev_s _ <<<"$(read_cg)"; prev_t=$(date +%s%N); prev_k=0; kpid=""
  while true; do
    sleep 0.5
    read -r now_s mem <<<"$(read_cg)"
    [[ -n $now_s ]] || continue
    now_t=$(date +%s%N)
    [[ -n $kpid && -d /proc/$kpid ]] || { kpid=$(pgrep -x k6 | head -1 || true); prev_k=0; }
    now_k=0
    [[ -n $kpid ]] && now_k=$(awk '{print $14+$15}' "/proc/$kpid/stat" 2>/dev/null || echo 0)
    dt=$(( (now_t - prev_t) / 1000 ))
    awk -v t="$(date +%T)" -v ds=$((now_s - prev_s)) -v dk=$((prev_k ? now_k - prev_k : 0)) \
        -v dt=$dt -v tick=$TICK -v mem=$((mem / 1048576)) \
        'BEGIN{printf "%s,%.1f%%,%dMiB / -,%.1f\n", t, 100*ds/dt, mem, 100*dk/tick/(dt/1e6)}'
    prev_s=$now_s; prev_t=$now_t; prev_k=$now_k
  done
) >"$OUT/cpu-$TAG.csv" &
pids+=($!)

# 2. host mở phòng và chờ N người
BASE_URL=$BASE_URL MANAGER_PASSWORD=$PASSWORD QUIZ_FILE=questions/out/opentrivia-load.json \
EXPECTED_PLAYERS=$N WAIT_MS=300000 CODES_FILE="$OUT/codes-$TAG.json" \
  node load/host.mjs >"$OUT/host-$TAG.log" 2>&1 &
HOST=$!
pids+=($HOST)

CODE=""
for _ in $(seq 1 60); do
  CODE=$(grep -o 'INVITE_CODES=[0-9,]*' "$OUT/host-$TAG.log" 2>/dev/null | cut -d= -f2 || true)
  [[ -n $CODE ]] && break
  kill -0 $HOST 2>/dev/null || { cat "$OUT/host-$TAG.log"; exit 1; }
  sleep 1
done
[[ -n $CODE ]] || { log "host không in INVITE_CODES"; cat "$OUT/host-$TAG.log"; exit 1; }
log "room $CODE, starting k6 with $N players ($MODE)"

# 3. người chơi
set +e
BASE_URL=$BASE_URL INVITE_CODES=$CODE ANSWER_MODE=$MODE SOCKET_MS=300000 BCAST_LOG=1 \
  taskset -c "$K6_CPUS" k6 run -q --vus "$N" --iterations "$N" \
  --console-output="$OUT/bcast-$TAG.log" \
  --summary-export "$OUT/k6-$TAG.json" \
  load/k6/player.js >"$OUT/k6-$TAG.log" 2>&1
K6_EXIT=$?
wait $HOST
HOST_EXIT=$?
set -e
sleep 2
cleanup
log "k6 exit $K6_EXIT, host exit $HOST_EXIT"
grep -E '^(start|finished|Hết)' "$OUT/host-$TAG.log" || true

# 4. một dòng tổng hợp, cùng cột với e01.sh
ROW=$(
  jq -r --arg n "$N" --arg mode "$MODE" '.metrics as $m | [
    $n, $mode,
    ($m.answer_ack_ms["med"] // ""), ($m.answer_ack_ms["p(95)"] // ""), ($m.answer_ack_ms["max"] // ""),
    ($m.join_ms["p(95)"] // ""), ($m.ws_connecting["p(95)"] // ""),
    ($m.cooldown_jitter_ms["p(95)"] // ""), ($m.cooldown_jitter_ms["max"] // ""),
    ($m.player_failures.value // ""), ($m.http_req_failed.value // ""),
    ($m.answers_sent.count // 0), ($m.answers_accepted.count // 0),
    ($m.ws_msgs_received.count // 0)
  ] | @csv' "$OUT/k6-$TAG.json"
)
SPREAD=$(node load/bcast-spread.mjs "$OUT/bcast-$TAG.log" --json 2>/dev/null |
  jq -r '(map(select(.event=="SELECT_ANSWER"))[0] // {}) as $s
    | (map(select(.event=="SHOW_RESULT"))[0] // {}) as $r
    | [($s.spread_max // ""), ($r.spread_max // ""), ($r.lag_p95 // "")] | map(tostring) | join(",")' || true)
[[ -n $SPREAD ]] || SPREAD=",,"
CPU=$(awk -F, '{gsub("%","",$2); c=$2+0; if(c>m)m=c; s+=c; n++; k=$NF+0; if(k>km)km=k; split($3,a," "); mem=a[1]}
  END{printf "%.1f,%.1f,%.1f,%s", m, (n?s/n:0), km, mem}' "$OUT/cpu-$TAG.csv")
PLAYERS=$(grep -o 'with [0-9]*/' "$OUT/host-$TAG.log" | grep -o '[0-9]*' || echo 0)

SUMMARY=$OUT/summary.csv
[[ -f $SUMMARY ]] || echo "time,players,mode,ack_p50,ack_p95,ack_max,join_p95,ws_connect_p95,jitter_p95,jitter_max,player_fail_rate,http_fail_rate,answers_sent,answers_accepted,ws_msgs_received,select_spread_max,result_spread_max,result_lag_p95,server_cpu_max,server_cpu_avg,k6_cpu_max,server_mem_last,joined,k6_exit" >"$SUMMARY"
echo "$(date +%FT%T),$ROW,$SPREAD,$CPU,$PLAYERS,$K6_EXIT" | sed 's/"//g' >>"$SUMMARY"
log "row added to $SUMMARY"
tail -1 "$SUMMARY"

# k6 có thể thoát 0 dù một số WebSocket lỗi hoặc người chơi bỏ lỡ câu hỏi.
expected_answers=$((N * $(jq '.questions | length' questions/out/opentrivia-load.json)))
actual_answers=$(jq -r '.metrics.answers_accepted.count // 0' "$OUT/k6-$TAG.json")
failure_rate=$(jq -r '.metrics.player_failures.value // 0' "$OUT/k6-$TAG.json")
if (( K6_EXIT != 0 || HOST_EXIT != 0 || actual_answers != expected_answers )) || [[ $failure_rate != 0 ]]; then
  log "run incomplete: accepted $actual_answers/$expected_answers, player_failures=$failure_rate"
  exit 1
fi
