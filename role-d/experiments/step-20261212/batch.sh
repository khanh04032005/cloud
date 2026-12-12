#!/bin/bash
S=/tmp/claude-1000/s/838525724078/scratchpad/step
pgrep -f "port-forward svc/kps-kube-prometheus-stack-prometheus" >/dev/null || (kubectl -n monitoring port-forward svc/kps-kube-prometheus-stack-prometheus 9090:9090 >/dev/null 2>&1 &)
for spec in "B1-1000-r2 1000 1 1" "B2-1000-r3 1000 1 1" "B3-1500-r2 1500 1 0" "B4-1500-r3 1500 1 0" "C1-1500-10rooms 1500 10 0" "A3-2000 2000 1 0"; do
  set -- $spec
  pre=$(kubectl -n razzia get hpa razzia-socket -o jsonpath='{.status.currentReplicas}')
  echo "=== $1 (replicas at start: $pre) $(date +%T)"
  BCAST=$4 $S/one.sh $1 $2 $3 2>&1 | grep -vi -E "quantum|session may|openssh" | tail -2
  s=$(head -1 $S/res/$1.watch.csv|cut -d, -f1); e=$(tail -1 $S/res/$1.watch.csv|cut -d, -f1)
  python3 $S/srv.py $s $e
  sleep 15
done
echo "=== DONE $(date +%T)"
