#!/bin/bash
# watch.sh NAME : chạy trên máy local trong lúc 1 lượt đo; dừng bằng kill.
NAME=$1; D=/tmp/claude-1000/s/838525724078/scratchpad/step/res; mkdir -p $D
while true; do
  t=$(date +%s)
  hpa=$(kubectl -n razzia get hpa razzia-socket -o jsonpath='{.status.currentReplicas}/{.status.desiredReplicas}/{.status.currentMetrics[0].resource.current.averageUtilization}' 2>/dev/null)
  nodes=$(kubectl get nodes --no-headers 2>/dev/null | grep -c ' Ready')
  top=$(kubectl -n razzia top pods --no-headers 2>/dev/null | awk '{printf "%s=%s;", $1, $2}')
  lag=$(kubectl -n razzia exec deploy/razzia-score -- wget -qO- localhost:9102/metrics 2>/dev/null | awk '/^razzia_kafka_consumer_lag/{s+=$2} END{print s+0}')
  echo "$t,$hpa,$nodes,$lag,$top" >> $D/$NAME.watch.csv
  sleep 5
done
