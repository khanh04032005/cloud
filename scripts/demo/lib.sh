# Helpers sourced by the demo terminal (scripts/demo/term.sh). Never prints secrets.
export NS=razzia
export ALB=$(kubectl -n $NS get ingress razzia -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
export AWS_PAGER=""
alias k=kubectl

# sql "<query>": run SQL on RDS through the temporary pod razzia-demo-psql.
sql() {
  kubectl -n $NS exec -i razzia-demo-psql -- sh -c \
    'psql "${DBURL/sslmode=no-verify/sslmode=require}" -P pager=off "$@"' sh "$@"
}

# owned-rooms: rooms whose lease each socket pod currently holds.
owned-rooms() {
  for p in $(kubectl -n $NS get pods -l app.kubernetes.io/component=socket -o name); do
    kubectl -n $NS exec "$p" -c socket -- wget -qO- localhost:3001/metrics 2>/dev/null |
      awk -v pod="${p#pod/}" '$1=="razzia_connections"{c=$2} $1=="razzia_owned_rooms"{o=$2}
        END{printf "%-34s connections=%-4s owned_rooms=%s\n", pod, c, o}'
  done
}

# kafka-metrics: counters of the outbox publisher and the two consumers.
kafka-metrics() {
  for c in publisher score stats; do
    p=$(kubectl -n $NS get pod -l app.kubernetes.io/component=$c -o name | head -1)
    echo "== $c"
    kubectl -n $NS exec "$p" -c $c -- sh -c \
      'for port in 9101 9102 9103; do wget -qO- localhost:$port/metrics 2>/dev/null; done; true' |
      grep -E '^razzia_(outbox_published_total|score_events_total|stats_events_total|kafka_consumer_lag)'
  done
}
