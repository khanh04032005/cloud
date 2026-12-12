#!/bin/bash
# run.sh NAME PLAYERS ROOMS  -> res/NAME.{host.log,k6.json,k6.log,bcast.log,bcast.json,cpu.csv}
set -u
NAME=$1; N=$2; ROOMS=$3
cd ~/rd
mkdir -p res
ulimit -n 262144
BASE=http://k8s-razzia-razzia-6bb74557b4-1561683743.ap-southeast-2.elb.amazonaws.com

# CPU toàn máy phát tải, mỗi giây
( prev=($(head -1 /proc/stat)); while sleep 1; do cur=($(head -1 /proc/stat))
  pt=0; ct=0; for i in 1 2 3 4 5 6 7 8; do pt=$((pt+prev[i])); ct=$((ct+cur[i])); done
  idle=$(( (cur[4]+cur[5]) - (prev[4]+prev[5]) )); tot=$((ct-pt))
  echo "$(date +%s),$(( tot>0 ? 100*(tot-idle)/tot : 0 ))"; prev=("${cur[@]}"); done ) > res/$NAME.cpu.csv &
CPUP=$!

BASE_URL=$BASE MANAGER_PASSWORD=$MP QUIZ_FILE=questions/out/opentrivia-load.json \
ROOMS=$ROOMS EXPECTED_PLAYERS=$N WAIT_MS=240000 CODES_FILE=res/$NAME.codes.json \
  node load/host.mjs > res/$NAME.host.log 2>&1 &
HOST=$!
CODE=""
for _ in $(seq 1 90); do
  CODE=$(grep -o 'INVITE_CODES=[0-9A-Za-z,]*' res/$NAME.host.log | cut -d= -f2)
  [[ -n $CODE ]] && break
  kill -0 $HOST 2>/dev/null || { cat res/$NAME.host.log; kill $CPUP; exit 1; }
  sleep 1
done
echo "start $(date +%s) codes=$CODE"
BASE_URL=$BASE INVITE_CODES=$CODE ANSWER_MODE=random SOCKET_MS=300000 BCAST_LOG=${BCAST:-1} \
  k6 run -q --vus $N --iterations $N --console-output=res/$NAME.bcast.log \
  --summary-export res/$NAME.k6.json load/k6/player.js > res/$NAME.k6.log 2>&1
echo "k6 exit $?"
wait $HOST; echo "host exit $?"
echo "end $(date +%s)"
kill $CPUP
node load/bcast-spread.mjs res/$NAME.bcast.log --json > res/$NAME.bcast.json 2>/dev/null
grep -E '^(start|finished)|with [0-9]+/' res/$NAME.host.log | head -5
