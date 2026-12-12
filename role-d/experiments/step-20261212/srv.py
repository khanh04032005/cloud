import sys,json,urllib.request,urllib.parse
# srv.py START END -> server-side ack p50/p95 trong cửa sổ (increase của histogram)
s,e=int(sys.argv[1]),int(sys.argv[2]); w=e-s+30
def q(expr):
    u="http://localhost:9090/api/v1/query?"+urllib.parse.urlencode({"query":expr,"time":e+30})
    r=json.load(urllib.request.urlopen(u))["data"]["result"]; return [ (x["metric"],x["value"][1]) for x in r]
out={}
for p in (0.5,0.95,0.99):
    out[f"srv_p{int(p*100)}_ms"]=round(float(q(f'histogram_quantile({p}, sum by (le)(increase(razzia_answer_ack_seconds_bucket[{w}s])))')[0][1])*1000,1)
out["srv_count"]=round(float(q(f'sum(increase(razzia_answer_ack_seconds_count[{w}s]))')[0][1]))
out["socket_cpu_max_m"]={m.get("pod","")[-5:]:round(float(v)*1000) for m,v in q(f'max_over_time(sum by (pod)(rate(container_cpu_usage_seconds_total{{namespace="razzia",container="socket"}}[1m]))[{w}s:15s])')}
print(json.dumps(out))
