#!/bin/bash
# one.sh NAME PLAYERS ROOMS : 1 lượt đo đầy đủ (local điều khiển)
NAME=$1; N=$2; R=$3; S=/tmp/claude-1000/s/838525724078/scratchpad/step; mkdir -p $S/res
MP=$(kubectl -n razzia get secret razzia-env -o jsonpath='{.data.MANAGER_PASSWORD}' | base64 -d)
$S/watch.sh $NAME & W=$!
ssh -i ~/.ssh/razzia-loadgen ec2-user@3.107.206.248 "BCAST=${BCAST:-1} MP='$MP' bash ~/rd/run.sh $NAME $N $R" 2>&1 | grep -v -i quantum
sleep 20; kill $W
scp -q -i ~/.ssh/razzia-loadgen "ec2-user@3.107.206.248:rd/res/$NAME.*" $S/res/ 2>&1 | grep -v -i quantum
kubectl -n razzia exec audit-psql -- sh -c 'psql "${DATABASE_URL/sslmode=no-verify/sslmode=require}" -Atc "select count(*) from score_audit where point_delta<>0 or missing_result or missing_outbox>0 or pending_score_events>0"' > $S/res/$NAME.audit
python3 - "$S/res" "$NAME" <<'PY'
import json,sys,csv
d,n=sys.argv[1],sys.argv[2]; m=json.load(open(f"{d}/{n}.k6.json"))["metrics"]
g=lambda k,s:m.get(k,{}).get(s)
cpu=[int(r[1]) for r in csv.reader(open(f"{d}/{n}.cpu.csv")) if len(r)>1]
w=[l.strip().split(",",4) for l in open(f"{d}/{n}.watch.csv")]
rep=max(int(x[1].split("/")[0] or 0) for x in w if x[1]); nodes=max(int(x[2]) for x in w); lag=max(int(x[3] or 0) for x in w)
sock={}
for x in w:
  for kv in x[4].split(";"):
    if "socket" in kv and "=" in kv:
      p,c=kv.split("="); sock[p[-5:]]=max(sock.get(p[-5:],0),int(c.rstrip("m")))
try:
  b={e["event"]:e for e in json.load(open(f"{d}/{n}.bcast.json"))}
  sp=(b.get("SHOW_RESULT",{}).get("lag_p95"),b.get("SHOW_RESULT",{}).get("spread_max"))
except Exception as e: sp=("?","?")
print(json.dumps({"run":n,"ack_p50":g("answer_ack_ms","med"),"ack_p95":g("answer_ack_ms","p(95)"),"ack_p99":g("answer_ack_ms","p(99)"),
 "sent":g("answers_sent","count"),"acc":g("answers_accepted","count"),"fail":g("player_failures","value"),"http_fail":g("http_req_failed","value"),
 "join_p95":g("join_ms","p(95)"),"bcast_result_lag_p95":sp[0],"bcast_spread_max":sp[1],"loadgen_cpu_max":max(cpu or [0]),
 "hpa_max":rep,"nodes_max":nodes,"lag_max":lag,"socket_cpu_m_max":sock,"audit_bad":open(f"{d}/{n}.audit").read().strip()}))
PY
