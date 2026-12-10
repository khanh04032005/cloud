# Kịch bản demo Razzia Cloud (khoảng 15 phút + hỏi đáp)

> Mục tiêu: cho thầy **thấy hệ thống chạy thật trên AWS** và nhìn thấy từng chương môn học trên màn hình,
> không chỉ đọc số liệu. Màn nặng ký nhất là **màn 4: xóa pod đang điều phối phòng ngay giữa ván mà ván vẫn chạy tiếp**.
>
> Quy ước: A = backend game, B = streaming, C = hạ tầng/K8s, D = FaaS/đo đạc/chủ biên.
> Mỗi màn ghi rõ **ai nói**, **làm gì trên màn hình** và **câu chốt**.
> Lệnh viết cho bash (Linux/WSL). Trên PowerShell đổi `curl` thành `curl.exe`.

---

## Chuẩn bị (T−30 phút, không chiếu)

```bash
ALB=http://k8s-razzia-razzia-6bb74557b4-1561683743.ap-southeast-2.elb.amazonaws.com
kubectl get nodes -L topology.kubernetes.io/zone,node.kubernetes.io/instance-type
kubectl -n razzia get deploy,hpa,pdb,pods -o wide
curl -s -o /dev/null -w '%{http_code}\n' $ALB/health/ready         # mong đợi 200
kubectl -n razzia get secret razzia-env -o jsonpath='{.data.MANAGER_PASSWORD}' | base64 -d; echo   # KHÔNG chiếu

# Pod tạm để chạy SQL ở màn 4–5 (DBURL lấy từ secret, không in ra màn hình)
kubectl -n razzia run razzia-demo-psql --image=postgres:16-alpine --restart=Never --overrides='{"spec":{"containers":[{"name":"razzia-demo-psql","image":"postgres:16-alpine","command":["sleep","infinity"],"env":[{"name":"DBURL","valueFrom":{"secretKeyRef":{"name":"razzia-env","key":"DATABASE_URL"}}}]}]}}'
source scripts/demo/lib.sh   # có sẵn: sql, owned-rooms, kafka-metrics
```

Checklist:

- [ ] Image socket là bản đã sửa lỗi khôi phục phòng (xem mục "Lỗi đã sửa 10/12" cuối file), không phải `54a0d0452e37`.
- [ ] Node `Ready` trên 2 AZ (10/12: 2 node m7i-flex.large, On-Demand ở 2a và Spot ở 2b), `razzia-socket` 2/2, HPA `2–6`, PDB `minAvailable 1`.
- [ ] Mở sẵn 4 cửa sổ terminal (**phóng chữ to**): T1 kubectl, T2 metrics, T3 psql, T4 aws cli.
- [ ] Tab trình duyệt: `$ALB/manager` (đã đăng nhập), Grafana (`kubectl -n monitoring port-forward svc/kps-grafana 13300:80`, mở `http://127.0.0.1:13300/d/razzia-role-d`), AWS Console Cost Explorer.
- [ ] Làm sẵn **mã QR** trỏ tới `$ALB` để thầy và các bạn quét bằng điện thoại (ALB đang là HTTP, không có HTTPS. Nếu thầy hỏi thì trả lời là chưa gắn ACM certificate).
- [ ] Mở sẵn bảng 12 thí nghiệm (`role-d/experiments/results-template.csv` hoặc trang báo cáo) và ảnh `docs/assets/grafana-live-load.png`.
- [ ] **Video dự phòng** quay trọn màn 3 và màn 4, phòng khi mạng phòng học chậm.
- [ ] Pod `razzia-demo-psql` đang Running (lệnh tạo ở trên). Nhớ xóa sau buổi demo.

---

## Màn 1 (1,5 phút): Bài toán. Người nói: D

**Chiếu:** Hình kiến trúc 3 tầng (Hình 1 trong báo cáo).

**Nói:**

- Razzia gốc giữ toàn bộ trạng thái ván trong RAM của **một** tiến trình Node, đọc/ghi câu hỏi vào file `./config` và cộng điểm theo tốc độ.
- Số đo E01 trên bản gốc: **500 người thì sập** (cạn `worker_connections` của nginx, 478 người không nhận được câu nào). Nộp dồn cuối câu ở 200 người làm p95 lên 2,46 s.
- Mục tiêu của nhóm: chạy nhiều replica, pod chết không mất ván, chấm 1 điểm mỗi câu đúng, và chạy trên AWS.

**Câu chốt:** "Mục tiêu là đưa trạng thái ra khỏi pod. Phần còn lại của buổi demo sẽ chứng minh điều đó trên cụm thật ở Sydney."

---

## Màn 2 (2,5 phút): Hạ tầng đang chạy. Người nói: C

**T1:**

```bash
kubectl get nodes -L topology.kubernetes.io/zone,node.kubernetes.io/instance-type
kubectl -n razzia get pods -o wide
kubectl -n razzia get ingress
```

Chỉ vào màn hình:

1. **Chương Kubernetes / Elasticity:** node nằm trên **2 AZ** (`2a`, `2b`), trộn On-Demand và Spot (ngày 10/12 là 2 node m7i-flex.large; Cluster Autoscaler có thể thêm node c7i-flex khi tải tăng). Hai pod socket nằm trên hai node khác nhau.
2. **Chương Data center networking:** IP của pod (`10.0.x.x`) nằm thẳng trong dải VPC nhờ **AWS VPC CNI**. ALB dùng `target-type: ip` để gửi thẳng tới pod, không qua NodePort.
3. **Chương Hypervisor (T4):**

   ```bash
   aws ec2 describe-instance-types --region ap-southeast-2 \
     --instance-types m7i-flex.large c7i-flex.large t3.small t4g.small \
     --query 'InstanceTypes[].[InstanceType,Hypervisor,NetworkInfo.EnaSupport,EbsInfo.NvmeSupport,BurstablePerformanceSupported]' --output table
   ```

   Ý cần nói: tất cả đều chạy trên Nitro (KVM), mạng qua driver paravirtual ENA, đĩa EBS qua NVMe. Dòng t3/t4g là burstable, dùng CPU credit. Số đo thật: t3.small chỉ chứa tối đa 11 pod (pod thứ 12 bị Pending vì giới hạn ENI/IP), m7i-flex chứa được 29 pod.
4. **Chương IaC:** `terraform -chdir=infra/envs/dev state list | wc -l`. Toàn bộ hạ tầng khai báo bằng Terraform, gồm 2 tầng: bootstrap (giữ lâu dài) và dev (bật/tắt theo buổi).

**Câu chốt:** "Mọi thứ thầy đang thấy đều dựng bằng Terraform và Helm, xóa đi dựng lại được bằng script."

---

## Màn 3 (2 phút): FaaS nạp câu hỏi. Người nói: D

**T4:**

```bash
aws s3 cp role-d/questions/p1-smoke.json s3://razzia-imports-f4c0/imports/demo-$(date +%H%M).json
sleep 8
aws logs tail /aws/lambda/razzia-import-questions-f4c0 --since 2m --region ap-southeast-2
```

Sau đó vào tab **Manager**, tải lại trang: bộ đề mới đã xuất hiện.

**Nói:** File được upload lên S3 thì Lambda (Node 22, chạy trong private subnet) tự kích hoạt, kiểm tra cấu trúc câu hỏi rồi ghi vào RDS trong một transaction. Upload lại đúng file đó (cùng ETag) thì không bị nhân đôi. Bucket có lifecycle: sau 30 ngày chuyển sang STANDARD_IA, bản export sau 90 ngày chuyển sang GLACIER.

**Câu chốt:** "Không cần máy nào chạy thường trực để nạp câu hỏi. Chỉ tốn tiền khi có file được upload."

---

## Màn 4 (4 phút, màn chính): Chơi thật và xóa pod giữa ván. Người nói: A (host), C (gõ lệnh)

1. **A** tạo phòng từ bộ đề vừa nạp, chiếu mã PIN và QR. **Mời thầy và cả lớp quét QR để chơi.**
2. Câu 1: A nói to "người bấm nhanh và người bấm chậm, nếu đúng đều được **+1**". Mở bảng điểm sau câu 1 để chứng minh, vì bản gốc cộng điểm theo tốc độ.
3. **Trong lúc câu 2 hoặc câu 3 đang mở**, C tìm pod đang điều phối phòng rồi xóa nó (T2 → T1):

   ```bash
   # Pod nào đang giữ lease của phòng? (owned_rooms=1)
   owned-rooms
   # Epoch của lease trước khi xóa
   sql -c "select invite_code, status, owner_epoch from rooms order by created_at desc limit 1"
   kubectl -n razzia delete pod $(owned-rooms | awk '/owned_rooms=[1-9]/{print $1}') --wait=false
   kubectl -n razzia get pods -w      # pod mới được tạo lại
   ```

   > Phải xóa pod **khi câu hỏi còn đang mở**. Nếu cả phòng trả lời xong sớm thì câu đóng trước khi kịp xóa: dặn mọi người khoan bấm câu 2, hoặc để câu 2 dài 60 s (`role-d/questions/demo-cloud-vi.json`). Nên chạy thử trọn màn này một lần trước buổi demo.
4. Mọi người tiếp tục chơi. **Báo trước cho thầy là sẽ khựng vài giây:** chỉ những người đang nối vào pod bị xóa mới phải kết nối lại (lượt đo 08/12: 24/50 người, reconnect p50 4,3 s, p95 5,4 s). Pod còn sống giành lease sau khoảng 10 s (TTL 9 s). Đợi khoảng 15 s rồi chạy lại câu `select ... owner_epoch`: **epoch tăng từ 1 lên 2**, nghĩa là pod còn lại đã tiếp quản phòng. Đáp án đã gửi trước đó vẫn còn.
   Nếu thầy để ý thì pod mới được tạo lại có 0 kết nối, vì người chơi đã nối sang pod còn sống. Dùng chi tiết này minh họa ý "kết nối WebSocket cũ không tự chuyển sang pod mới".
5. Kết thúc ván, bục vinh danh hiện đúng điểm.

**Nói (A):** Lease phòng nằm trên Redis (`SET NX` + TTL 9 s). Pod khác tiếp quản với `epoch + 1`, và PostgreSQL chặn mọi lệnh ghi của chủ cũ bằng fencing token (`owner_token`/`owner_epoch`). Hạn đóng câu `closes_at` lưu trong DB nên đồng hồ không bị reset. Client chỉ dùng WebSocket và Redis adapter phát sự kiện sang mọi pod, nên **không cần sticky session**.

**Câu chốt:** "Với bản gốc, xóa container này là mất trắng ván. Bây giờ thì ván vẫn chạy tiếp."

> Nếu phòng không đủ người thật thì chạy thêm người chơi giả: `scripts/bench/eks.sh 20 random` (máy demo đã có k6). Lưu ý số ACK khi đo từ Việt Nam có cộng thêm khoảng 190 ms RTT tới Sydney.

---

## Màn 5 (2 phút): Kafka, idempotent, kiểm toán và xuất CSV. Người nói: B rồi D

**T2 (B):**

```bash
kafka-metrics   # wget /metrics của publisher, score, stats (không dùng node -e vì OTel in nhiễu)
```

**Nói (B):** Đáp án và bản ghi outbox được ghi trong **cùng một transaction**. Publisher gửi lên Kafka với `acks=all` (at-least-once). Score worker chống cộng trùng nhờ bảng `processed_answer_events`, nên dù có gửi lại thì kết quả vẫn như exactly-once. Topic có 3 partition, key là `room_id`. Stats worker dùng tumbling window 1 giây, HyperLogLog và Bloom filter. Lag hiện về 0. Ở thí nghiệm replay, nhóm phát lại 32.769 sự kiện mà điểm không đổi.

**T3 (D):** kiểm toán điểm và xuất kết quả của ván vừa chơi:

```bash
sql -f - < role-d/experiments/score-audit.sql   # mong đợi 0 dòng
# score_audit chỉ đối chiếu đáp án ĐÃ được nhận; đếm thêm theo từng câu để chắc không câu nào bị từ chối hết
sql -c "select r.position, r.status, count(a.player_id) from rounds r left join answers a on a.round_id = r.id where r.room_id = (select id from rooms order by created_at desc limit 1) group by 1,2 order by 1"
ROOM=$(sql -Atc "select id from rooms order by created_at desc limit 1")
aws lambda invoke --region ap-southeast-2 --function-name razzia-export-results-f4c0 \
  --cli-binary-format raw-in-base64-out --payload "{\"roomId\":\"$ROOM\"}" /tmp/export.json && cat /tmp/export.json
aws s3 ls s3://razzia-exports-f4c0/exports/$ROOM/
```

**Câu chốt:** "Kể cả khi vừa xóa pod giữa ván, kiểm toán vẫn ra 0 sai lệch và mismatches = 0."

---

## Màn 6 (2,5 phút): Co giãn và số liệu đo. Người nói: C rồi D

**C:** `kubectl -n razzia get hpa,pdb` và `kubectl -n amazon-cloudwatch get pods` (Container Insights là phần giám sát managed của AWS), sau đó mở Grafana (hoặc ảnh `grafana-live-load.png`) là phần giám sát tự vận hành trong cụm.

- HPA theo CPU 60%, giữ 2–6 pod. Đo thật: HPA tăng **2→6 pod sau 22,9 s**, Cluster Autoscaler có thêm **node Ready sau 68 s**, và tự thu hồi khi hết tải.
- Kết nối WebSocket đang mở **không tự chuyển** sang pod mới. Pod mới chỉ nhận kết nối mới. Đây là đặc điểm của kết nối dài, nhóm biết và chấp nhận.

**D:** chiếu bảng 12 thí nghiệm, chỉ đọc 4 dòng:

| Dòng | Ý nghĩa |
|---|---|
| 1-baseline 1000 người, 1 phòng | 8.000/8.000 đáp án, p95 355 ms. Bản gốc sập ở mức 500 người |
| 2 một phòng / 10 phòng (500 người) | p95 giảm từ 144 xuống 81 ms khi chia phòng |
| 3-burst 500 người nộp cuối câu | Kafka lag đỉnh 213 rồi tự về 0. 13 đáp án nộp trễ bị từ chối đúng luật |
| 6-kill-pod / drain-node | Reconnect p95 1,4 s / 11 s. Lượt failover 08/12 với 50 người: 400/400 đáp án, reconnect p95 5,4 s. `score_audit = 0` trên toàn bộ 43.022 đáp án / 63 phòng |

**Nói thật các giới hạn (chủ động nói trước, đừng đợi thầy hỏi):**

- Đợt E03 đầu tiên phát hiện một phòng 200 người bị nghẽn: khóa `FOR UPDATE` theo hàng phòng cộng với bão broadcast O(N²). Nhóm sửa bằng `FOR SHARE`, ghi gộp bằng `UNNEST`, gộp broadcast và Kafka `eachBatch`, rồi mới đo lại.
- So sánh với E01 chưa cùng điều kiện: E01 chạy local trên 1 core, còn EKS chạy trên m7i-flex. Thí nghiệm E02 (Razzia gốc trên EC2) chưa chạy.
- Kafka chỉ có 1 broker (RF=1), RDS và Redis chỉ có một AZ, nên đây là điểm lỗi đơn, nằm ngoài phạm vi failover.

---

## Màn 7 (1 phút): Chi phí và kết luận. Người nói: D

- Số thật từ Cost Explorer: tổng **105,60 USD** từ 20/11 đến 07/12. Cấu hình nhỏ ban đầu tốn khoảng **5,3 USD/ngày**, trong đó riêng EKS control plane chiếm khoảng 45%. Từ 05/12, khi thêm node m7i/c7i-flex, HPA, CA và Container Insights, chi phí lên khoảng **14 USD/ngày** (gấp khoảng 2,7 lần), phần lớn do CloudWatch và EC2.
- Bài học: phần giám sát managed (Container Insights) có thể đắt ngang phần tính toán. Chiếu ảnh `docs/assets/report/role-d-k6-cost-explorer.png`.
- Các cách tiết kiệm: dùng fck-nat thay NAT Gateway, S3 Gateway Endpoint, node Spot, Budgets alert, và `down.sh` để hủy sau mỗi buổi.
- Kết luận theo từng chương: IaaS/PaaS/FaaS/SaaS, Hypervisor, Container, K8s, Networking, Storage, IaC, Elasticity, Data center, Streaming. Chương nào cũng có phần làm thật.

---

## Chuẩn bị hỏi đáp

| Thầy có thể hỏi | Ý trả lời |
|---|---|
| Tại sao không cần sticky session? | Client chỉ dùng transport websocket, nên một kết nối luôn gắn với một pod. Redis adapter phát sự kiện sang mọi pod, còn trạng thái nằm ở Redis và Postgres |
| Hai pod cùng tưởng mình làm chủ phòng thì sao? | Lease Redis giúp phát hiện nhanh. Fencing (`owner_token`, `owner_epoch`, `lease_until`) kiểm tra trong `SELECT … FOR UPDATE/SHARE` ở Postgres, nên lệnh ghi của chủ cũ bị từ chối |
| At-least-once mà sao không cộng điểm trùng? | `processed_answer_events` có khóa chính `event_id`. Đánh dấu và cộng điểm nằm chung một transaction. Offset chỉ commit sau khi DB ghi xong |
| Tại sao 3 partition? | Bằng số worker tối đa có ích trong mỗi consumer group. Key là `room_id` để giữ thứ tự trong từng phòng |
| Vì sao Kafka tự dựng mà không dùng MSK? | Đề yêu cầu làm phần IaaS. Tự dựng rẻ hơn ở quy mô bài tập, đổi lại phải chịu điểm lỗi đơn và tự vận hành. Phần so sánh nằm trong Bảng 4 |
| Vì sao chọn Sydney mà không chọn Singapore? | Tài khoản AWS của lớp bị SCP chặn Singapore. Đổi lại, RTT đo được khoảng 190 ms, và số liệu ghi rõ điều này. Load generator đặt cùng region để đo sạch hơn |
| HPA scale theo CPU có hợp với WebSocket không? | Chưa tối ưu, vì kết nối cũ không di chuyển. Hướng phát triển là scale theo custom metric `razzia_connections` qua prometheus-adapter, hoặc dùng KEDA |
| Lambda trong VPC có nhược điểm gì? | Cold start chậm hơn do phải gắn ENI, và chịu giới hạn `max_connections` của RDS. Có thể giải quyết bằng RDS Proxy |
| CI/CD? | GitHub Actions chạy lint, test, build và kiểm tra Helm. Phần push ECR qua OIDC: **nói đúng trạng thái thật** (đã chạy hay mới cấu hình) |

---

## Phương án dự phòng

| Sự cố | Cách xử lý |
|---|---|
| Mạng phòng học chậm hoặc ALB không vào được | Chiếu video đã quay ở màn 3 và màn 4, kèm ảnh `docs/assets/ui-01-home-pin.png`, `ui-02-final-podium-2pts.png` |
| Không truy cập được AWS | Chạy toàn bộ hệ thống trên máy: `docker compose -f compose.full.yml up -d --build`, mở `http://localhost:8080`. Bản này có đủ Postgres, Redis, Kafka KRaft, 2 socket replica và 3 worker, vẫn làm được màn 4 bằng `docker compose -f compose.full.yml stop socket-1` giữa câu hỏi |
| Grafana không port-forward được | Chiếu ảnh `docs/assets/report/role-d-grafana-dashboard.png` (lượt failover 08/12) hoặc `docs/assets/grafana-live-load.png` |
| Màn nào lỗi lệnh | Ảnh dự phòng trong `docs/assets/report/`: màn 2 dùng `role-c-eks-helm.png`, màn 3 dùng `role-d-s3-lambda.png`, màn 4 dùng `role-a-socket-failover.png`, màn 5 và 7 dùng `role-d-k6-cost-explorer.png` |
| Cần số liệu gốc | `role-d/experiments/results-template.csv`, `eks-elasticity-summary.csv`, `eks-kill-50.csv` |

---

## Sau buổi demo

1. `kubectl -n razzia delete pod razzia-demo-psql`
2. Chỉ hủy hạ tầng sau khi đã chấm xong: `terraform -chdir=role-d/infra destroy`, sau đó `scripts/aws/down.sh`, rồi `scripts/aws/leftovers.sh` (thao tác này xóa luôn RDS, không có snapshot).

---

## Lỗi đã sửa 10/12 (phát hiện khi quay video 08/12)

- **Triệu chứng:** xóa pod giữ lease **sau khi câu 2 đã đóng** (host đang ở màn kết quả). Câu 3 vừa mở khoảng 1 s đã bị đóng, cả 30 đáp án của k6 bị từ chối, và RDS không có dòng `answers` nào cho câu 3. `score_audit` vẫn ra 0 vì không có đáp án nào để đối chiếu.
- **Nguyên nhân:** `RoundManager.restore()` giữ lại đáp án của câu đã đóng (`snapshot.answers`). `newQuestion()` không xóa chúng. `endIfEveryoneAnswered()` thấy ai cũng "đã trả lời" nên đóng câu mới ngay.
- **Sửa:** `packages/socket/src/services/game/round-manager.ts` chỉ giữ đáp án khi `round_status === "open"`, và `newQuestion()` luôn bắt đầu với danh sách rỗng. Test hồi quy nằm trong `game.test.ts`, mục "room recovery".
- **Cần deploy lại image socket** thì cụm mới có bản sửa. Khi demo, kiểm tra thêm bảng đếm đáp án theo từng câu ở màn 5.
