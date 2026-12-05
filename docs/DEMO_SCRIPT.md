# Kịch Bản Demo Bảo Vệ Đồ Án (10–12 Phút) — Razzia Cloud

Tài liệu này cung cấp kịch bản trình diễn mượt mà từ đầu đến cuối qua đủ **4 mảng A – B – C – D**, kèm sẵn lệnh kiểm tra nhanh trước giờ demo và phương án dự phòng.

---

## Bước 0 — Kiểm tra nhanh 5 phút trước giờ lên trình bày

Chạy trên PowerShell (Windows) hoặc Bash (WSL) để chắc chắn cụm EKS Sydney đang khỏe:

```powershell
aws sts get-caller-identity --profile razzia
kubectl get nodes -L topology.kubernetes.io/zone,node.kubernetes.io/instance-type -o wide
kubectl -n razzia get deploy,hpa,pdb,pods,svc,ingress -o wide
kubectl -n monitoring get pods
curl.exe -i http://k8s-razzia-razzia-6bb74557b4-1561683743.ap-southeast-2.elb.amazonaws.com/health/ready
```

**Kỳ vọng:** Cụm EKS đa node trải 2 AZ (`ap-southeast-2a` & `ap-southeast-2b`) ở trạng thái `Ready`, các pod `web` (×2), `socket` (×2–6 qua HPA + PDB), `publisher`, `score`, `stats` và cụm `kube-prometheus-stack` (Prometheus + Grafana) đều `Running`, `/health/ready` trả `HTTP/1.1 200 OK`.

---

## Phần 1 (2 phút) — Hạ tầng AWS, VPC CNI & Hypervisor Nitro (Vai C)

1. **Cho xem kiến trúc cụm thực tế đang chạy tại Sydney (`ap-southeast-2`):**
   ```powershell
   kubectl get nodes -o wide
   kubectl -n razzia get pods -o wide
   ```
   - Chỉ rõ **IP của từng pod nằm thẳng trong dải VPC `10.0.10.0/23`** (`10.0.10.x` / `10.0.11.x`) nhờ **AWS VPC CNI**, giúp ALB định tuyến trực tiếp (`target-type: ip`) tới pod mà không qua NodePort.
   - Chỉ rõ 4 loại container tách rời từ multi-stage `Dockerfile` (`web`, `socket`, `worker`, `migrate`), chạy `non-root` với `readOnlyRootFilesystem: true`.
2. **Chứng minh máy ảo EC2 trên Nitro (`m7i-flex.large`, `c7i-flex.large`, `t3.small`, `t4g.small`), ENA & NVMe:**
   ```powershell
   aws ec2 describe-instance-types --region ap-southeast-2 --profile razzia --instance-types m7i-flex.large c7i-flex.large t3.small t4g.small --query "InstanceTypes[].{Type:InstanceType,Arch:ProcessorInfo.SupportedArchitectures[0],RAM_MiB:MemoryInfo.SizeInMiB,Hypervisor:Hypervisor,ENA:NetworkInfo.EnaSupport,NVMe:EbsInfo.NvmeSupport}" --output table
   ```

---

## Phần 2 (2 phút) — Serverless FaaS: Nạp câu hỏi từ S3 → Lambda → RDS (Vai D)

1. **Upload bộ câu hỏi lên bucket `razzia-imports-f4c0` để kích hoạt tự động `razzia-import-questions-f4c0`:**
   ```powershell
   aws s3 cp role-d/questions/p1-smoke.json s3://razzia-imports-f4c0/imports/demo-live.json --profile razzia
   ```
2. **Xem log CloudWatch của Lambda và xác nhận chống trùng ETag:**
   ```powershell
   aws logs tail /aws/lambda/razzia-import-questions-f4c0 --since 5m --region ap-southeast-2 --profile razzia
   ```
   - Giải thích: Lambda Node.js 22 chạy trong private subnet của VPC, đọc S3 qua Gateway Endpoint miễn phí, kiểm tra cấu trúc câu hỏi và ghi vào bảng `quizzes` + `questions` + `quiz_imports` trên RDS. Upload lại cùng file sẽ không nhân đôi dữ liệu nhờ khóa `(s3_bucket, s3_key, s3_etag)`.

---

## Phần 3 (3 phút) — Chơi ván trực tiếp qua ALB + Pipeline Kafka + Xuất CSV (Vai A + B + D)

1. **Mở trình duyệt tại địa chỉ ALB:**
   - Trang người chơi: `http://k8s-razzia-razzia-6bb74557b4-1561683743.ap-southeast-2.elb.amazonaws.com/`
   - Trang giảng viên (Manager): `http://k8s-razzia-razzia-6bb74557b4-1561683743.ap-southeast-2.elb.amazonaws.com/manager`
     _(Lấy mật khẩu manager khi cần đăng nhập bằng lệnh trong `docs/deploy-handoff.md` dòng 176 — không chiếu mật khẩu lên màn hình)._
2. **Tạo phòng từ bộ câu hỏi vừa nạp, mời 1–2 trình duyệt/điện thoại quét hoặc nhập mã PIN 6 số:**
   - Trả lời đúng 1 câu nhanh và 1 câu chậm: cả hai đều nhận **đúng `+1` điểm** (chứng minh đã thay thế hoàn toàn thuật toán tính điểm theo tốc độ của Razzia gốc).
3. **Kiểm tra ngay metric của 3 worker Kafka (Vai B):**
   ```powershell
   kubectl -n razzia exec deploy/razzia-publisher -- node -e "fetch('http://127.0.0.1:9101/metrics').then(r=>r.text()).then(console.log)"
   kubectl -n razzia exec deploy/razzia-score -- node -e "fetch('http://127.0.0.1:9102/metrics').then(r=>r.text()).then(console.log)"
   kubectl -n razzia exec deploy/razzia-stats -- node -e "fetch('http://127.0.0.1:9103/metrics').then(r=>r.text()).then(console.log)"
   ```
   - Chỉ ra `razzia_outbox_published_total`, `razzia_score_events_total`, `razzia_stats_events_total` cùng tăng đúng bằng số câu trả lời, và `razzia_kafka_consumer_lag = 0`.
4. **Gọi hàm Lambda thứ hai xuất báo cáo điểm CSV ra S3:**
   ```powershell
   aws lambda invoke --region ap-southeast-2 --profile razzia --function-name razzia-export-results-f4c0 --cli-binary-format raw-in-base64-out --payload '{"roomId":"01a24183-21d2-74d0-bdc7-c1b61fe22fd8"}' .tools/export-out.json
   Get-Content .tools/export-out.json
   ```
   - Chỉ ra `"mismatches": 0` và đường dẫn CSV trong `s3://razzia-exports-f4c0/exports/...`.

---

## Phần 4 (3 phút) — Demo Grafana, Autoscaling (HPA + CA) & Bảng 12 Thí nghiệm Chuẩn (Vai A + C + D)

1. **Mở trực tiếp Grafana (`Razzia — đo tải vai D`) và cho xem HPA / Cluster Autoscaler / Container Insights:**
   ```powershell
   kubectl -n razzia get hpa,pdb,servicemonitor
   kubectl -n amazon-cloudwatch get pods
   kubectl -n monitoring port-forward svc/kps-grafana 13300:80
   ```
   - Mở `http://127.0.0.1:13300/d/razzia-role-d` (`admin`/`admin` — hoặc mở sẵn ảnh chụp [grafana-live-load.png](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/assets/grafana-live-load.png)).
2. **Trình bày trọn bộ 12 thí nghiệm trong [FINAL_REPORT.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/FINAL_REPORT.md#103-trọn-bộ-6-thí-nghiệm--12-dòng-chuẩn-từ-ec2-load-generator-tại-sydney-results-templatecsv) và [results-template.csv](file:///c:/Users/MyPC/Desktop/cloud/Razzia/role-d/experiments/results-template.csv):**
   - **`1-baseline` 100 / 500 / 1.000 người trong 1 phòng:** Đạt tuyệt đối **800/800**, **4.000/4.000** và **8.000/8.000 đáp án (`0%` lỗi)** với `p50 = 13–59,5 ms`, `p95 = 20–355 ms`, vượt xa giới hạn gãy 500 người của Razzia gốc.
   - **`2-one-room` vs `2-many-rooms` (500 người):** Chia 10 phòng giúp giảm **44% p95 ACK** (`144 ms` → `81 ms`) và phân bổ qua cả 3 partition Kafka.
   - **`3-burst` (500 người nộp dồn cuối câu) & `5-duplicate` / `5-replay`:** Kafka đệm lag đỉnh **213** ở đợt burst; phát lại **32.769 sự kiện** ở `5-replay` giữ nguyên 100% bảng điểm (`Exact Match: True`).
   - **`4-fixed` vs `4-autoscale` & `6-kill-pod` / `6-drain-node`:** HPA mở rộng `2 → 6` replica sau **`22,9 giây`**, Cluster Autoscaler cấp thêm worker node EC2 `Ready` sau **`68 giây`**; xóa nóng pod coordinator (`p95 reconnect = 1,42s`, RDS đủ `800/800`) và `kubectl drain` worker node đều hoàn tất ván với **`score_audit = 0` trên toàn cục `42.602` đáp án**.

---

## Phương án Dự phòng khi Mạng Hội trường Chậm

- Ảnh chụp màn hình giao diện thực tế trên ALB đã lưu sẵn tại `docs/assets/ui-01-home-pin.png` và `docs/assets/ui-02-final-podium-2pts.png`.
- Toàn bộ CSV số liệu gốc nằm tại `role-d/experiments/results-template.csv`, `role-d/experiments/eks-elasticity-summary.csv` và `role-d/experiments/eks-kill-50.csv`.
- Nếu cần chạy trình diễn offline không phụ thuộc Internet: `docker compose -f compose.full.yml up -d --build` dựng trọn bộ Postgres + Redis + Kafka KRaft + 2 replica socket + 3 worker + nginx proxy ngay trên máy cá nhân tại `http://localhost:8080`.

---

## Dọn dẹp Môi trường AWS Sau Khi Đã Bảo Vệ & Chấm Điểm Xong

> **Cảnh báo:** Chỉ chạy sau khi đã hoàn tất nộp bài và bảo vệ đồ án. `down.sh` sẽ xóa cả RDS PostgreSQL (không tạo snapshot để tránh phí tồn đọng).

```bash
# 1. Gỡ hạ tầng Lambda trong VPC trước (để giải phóng ENI khỏi private subnet)
terraform -chdir=role-d/infra destroy

# 2. Gỡ Helm/Ingress (chờ ALB xóa xong) rồi destroy hạ tầng dev
scripts/aws/down.sh

# 3. Kiểm tra xác nhận không còn tài nguyên tính phí theo giờ
scripts/aws/leftovers.sh
```
