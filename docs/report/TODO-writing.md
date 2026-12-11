# TODO: sửa báo cáo cuối kỳ (Overleaf)

> Đối chiếu bản PDF `cloud_report_overleaf.pdf` (xuất 08/12/2026 16:53) với số liệu trong repo, ngày 11/12/2026.
> Nguồn số liệu: `role-d/experiments/results-template.csv`, `EXPERIMENTS.md` (E03b, E04–E14), `role-d/infra/s3_lambda.tf`, ảnh trong `docs/report/images/`.

## A. Bắt buộc sửa (số liệu sai hoặc còn trống)

- [ ] **A1. Bảng 9 + tiêu đề mục 7.5:** bỏ "Chờ đo AWS", "N/A", "(Chờ nghiệm thu trên Cloud)", "(cần điền số liệu sau khi chạy up.sh)". Điền 12 dòng ở [Phụ lục 1](#phụ-lục-1-số-liệu-bảng-9-đo-05122026).
- [ ] **A2. Mục 8.2, câu cuối:** xóa câu "các bài kiểm thử tải E02 đến E14 trên cụm AWS EKS thật vẫn đang chờ phiên chạy chính thức…". Thay bằng kết quả đã đo (xem B4).
- [ ] **A3. Mục 7.1 (Region):** viết lại toàn đoạn. Thực tế dùng **Sydney `ap-southeast-2`**, vì đây là Region được gán cho AWS project và Singapore `ap-southeast-1` bị SCP chặn. Bỏ lập luận "Singapore RTT thấp, Sydney đắt hơn". Thêm RTT thực đo từ Việt Nam tới ALB Sydney: TCP connect trung vị **190,8 ms**, TTFB trung vị **373,8 ms** (7 mẫu, E03b).
- [ ] **A4. Mục VPC (chương 6):** `ap-southeast-1a / 1b` → `ap-southeast-2a / 2b`.
- [ ] **A5. Bảng 6 + đoạn 7.2:** đổi tiêu đề sang `ap-southeast-2`; thêm cột hoặc đoạn **chi phí thực tế** (Cost Explorer, `RECORD_TYPE=Usage`):
  - Cấu hình nhỏ (01–05/12, 83 giờ liên tục): **0,2210 USD/giờ (~5,30 USD/ngày)**. Gồm EKS 0,1000; RDS 0,0287; ALB 0,0252; ElastiCache 0,0240; EC2+EBS (node Spot, Kafka, NAT) 0,0262; Public IPv4 0,0150; KMS/Secrets/ECR/S3 0,0019 USD/giờ.
  - 20/11–01/12: 43,72 USD; 01/12–05/12: 18,34 USD.
  - Từ 05/12 (thêm node m7i/c7i-flex, HPA + CA, Container Insights): **~14 USD/ngày** (gấp ~2,7 lần), CloudWatch chiếm phần lớn.
  - **Tổng 20/11–07/12: 105,60 USD**, được AWS Free Plan credit trừ, thực trả 0 USD.
  - Có thể chèn `images/cost-daily.png` làm hình minh họa.
- [ ] **A6. Mục 8.2, câu đầu:** "khoảng 0,256 USD/giờ" → "0,221 USD/giờ (thực đo)".
- [ ] **A7. Mục 4.4 (Lambda):** runtime `nodejs20.x` → **`nodejs22.x`** (đã nâng trong `role-d/infra/s3_lambda.tf`), bỏ câu "được ghi chú nâng lên…". Thêm số đo 08/12: import lần đầu (cold start trong VPC) **858,91 ms** (Init 467,35 ms, Max Used 105 MB); lần 2 (warm, trùng ETag) **188,76 ms**, không tạo dòng trùng trong `quiz_imports`; export lần đầu 1.158 ms.

## B. Nên sửa (đang phỏng đoán, đã có số đo)

- [ ] **B1. Mục 6.4 + 7.3 nhóm 4:** "khoảng 2 đến 4 phút" → HPA `2 → 6` pod sau **22,9 s**, Cluster Autoscaler thêm node `Ready` sau **68 s**. Sau tải, HPA hạ `6 → 2` và CA thu hồi node dư.
- [ ] **B2. Mục 7.3 nhóm 6:** "khoảng 9 giây theo TTL" → lease chuyển sau **~10 s (TTL 9 s)**. Reconnect p95: **1.424 ms** (xóa pod), **11.058 ms** (drain node); RDS giữ đủ đáp án.
- [ ] **B3. Bảng 6, dòng worker node:** ghi thêm cấu hình lúc đo tải thật: `m7i-flex.large` On-Demand (2a) + `c7i-flex.large` Spot (2b) + `t3.small` Spot (2a), 3 node group trên 2 AZ. Máy phát tải riêng: EC2 `c7i-flex.large` tại `ap-southeast-2a`.
- [ ] **B4. Mục 8.1 (Tổng kết), đoạn vai trò D:** thêm kết quả trên AWS:
  - 1.000 người trong 1 phòng, 1 replica: 8.000/8.000 ACK, p50/p95 = 59,5/355 ms, 0% lỗi, audit 0.
  - 500 người: chia 10 phòng làm p95 ACK giảm **44%** (144 → 81 ms).
  - Replay offset Kafka **32.769** event: điểm khớp tuyệt đối (Exact Match = True).
  - Gửi trùng 800 bản: RDS vẫn lưu đúng 800 đáp án.
  - So với E01 (Razzia gốc chết ở 500 người do nginx `worker_connections 1024`).
- [ ] **B5. (tùy chọn) Mục VPC CNI:** ví dụ "t3.medium tối đa 17 Pod" vẫn đúng, có thể thêm node thực tế `m7i-flex.large` tối đa 29 Pod.

## C. Hình và lỗi trình bày

- [ ] **C1.** Sửa 2 chỗ **"Hình ??"**: đoạn Outbox/Kafka (mục 3.1) → `\ref` tới Hình 5; đoạn VPC → `\ref` tới Hình 8. Kiểm tra `\label` đặt **sau** `\caption`.
- [ ] **C2.** Upload ảnh từ `docs/report/images/` lên thư mục `images/` trên Overleaf, xóa 5 khung "[VỊ TRÍ CHÈN HÌNH ẢNH BỔ SUNG]":
  - [ ] Hình 4 `role-a-socket-failover.png`
  - [ ] Hình 6 `role-d-s3-lambda.png`
  - [ ] Hình 9 `role-c-eks-helm.png`
  - [ ] Hình 10 `role-d-grafana-dashboard.png`
  - [ ] Hình 11 `role-d-k6-cost-explorer.png`
  - [ ] (tùy chọn) `cost-daily.png` cho mục chi phí
- [ ] **C3.** Sửa caption Hình 4, 6, 9, 10, 11 cho khớp nội dung ảnh (ngày 08/12/2026, Sydney).

## D. Ghi rõ ngày để tránh bị hỏi vặn

Có **hai lượt đo khác nhau**, nên ghi ngày khi trích:

| | Lượt 05/12 (Bảng 9) | Lượt 08/12 (Hình 4, Hình 11) |
| --- | --- | --- |
| Xóa pod coordinator | 100 người, reconnect p95 1,4 s | 50 người, reconnect p95 5,4 s (24 lượt), 400/400 đáp án |
| Audit toàn cục | 54 phòng, 42.602 đáp án, 0 sai lệch | 63 phòng, 43.022 đáp án, 0 sai lệch |

- [ ] **D1.** Ghi chú trong caption hoặc đoạn văn: Hình 4/11 là lượt minh họa 08/12, Bảng 9 là lượt đo chuẩn 05/12.
- [ ] **D2.** Ghi rõ ACK trong Hình 11 (p95 234 ms) **gồm RTT Việt Nam → Sydney**; Bảng 9 đo từ EC2 cùng Region nên thấp hơn nhiều.

## Đã kiểm, khớp (không cần sửa)

Bảng 7 (Kafka replay 01/11), Bảng 8 (E01 17/11), số test (239/239, 53/53, 15/15, 31/31, 22/22), kích thước image (29/28/244/258 MB), S3 lifecycle (IA 30 ngày, Glacier 90 ngày), `use_lockfile = true`, EKS 1.35 standard support, HPA 2–6 tại 60% CPU.

---

## Phụ lục 1: Số liệu Bảng 9 (đo 05/12/2026)

EKS `ap-southeast-2`, image `54a0d0452e37`, k6 v2.4.0 trên EC2 `c7i-flex.large` cùng Region. Quiz 8 câu, mỗi người 8 đáp án.

| Thí nghiệm | N | Phòng | Replica | Mode | ACK p50/p95 (ms) | ACK đạt/gửi | Ans/s | Lỗi | Lag max | Reconnect p95 (ms) | Audit | Cost (USD) |
| --- | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1-baseline | 100 | 1 | 1 | random | 13 / 20 | 800/800 | 6,96 | 0% | 0 | – | 0 | 0,0141 |
| 1-baseline | 500 | 1 | 1 | random | 13 / 150 | 4.000/4.000 | 33,33 | 0% | 0 | – | 0 | 0,0147 |
| 1-baseline | 1000 | 1 | 1 | random | 59,5 / 355 | 8.000/8.000 | 65,04 | 0% | 71 | – | 0 | 0,0150 |
| 2-one-room | 500 | 1 | 1 | random | 13 / 144 | 4.000/4.000 | 33,90 | 0% | 20 | – | 0 | 0,0144 |
| 2-many-rooms | 500 | 10 | 1 | random | 13 / 81 | 4.000/4.000 | 33,61 | 0% | 0 | – | 0 | 0,0145 |
| 3-burst | 500 | 1 | 1 | end | 558 / 1.190,1 | 3.987/4.000 | 28,28 | 2,6% | 213 | – | 0 | 0,0172 |
| 4-fixed | 500 | 1 | 2 | random | 14 / 149 | 4.000/4.000 | 33,33 | 0% | 39 | – | 0 | 0,0147 |
| 4-autoscale | 500 | 1 | HPA 2→6 | random | 15 / 153 | 4.000/4.000 | 32,79 | 0% | 17 | – | 0 | 0,0149 |
| 5-duplicate | 100 | 1 | 1 | immediate | 103 / 273 | 800/1.600 | 12,70 | 0% | 0 | – | 0 | 0,0077 |
| 5-replay | 100 | 1 | 1 | immediate | 89 / 180 | 800/800 | 12,70 | 0% | 32.769 | – | 0 | 0,0077 |
| 6-kill-pod | 100 | 1 | 2 | random | 15 / 21 | 797/800 | 6,81 | 3,0% | 0 | 1.424,4 | 0 | 0,0143 |
| 6-drain-node | 100 | 1 | 2 | random | 12 / 21,4 | 793/793 | 5,92 | 7,0% | 0 | 11.057,8 | 0 | 0,0164 |

Ghi chú từng dòng:
- **3-burst:** 13 đáp án sát vạch đóng bị chặn `round_closed`, DB = 3.987.
- **5-duplicate:** gửi 1.600, `duplicate_acks = 800`, RDS lưu 800.
- **5-replay:** reset offset, phát lại 32.769 event, Exact Match = True.
- **6-kill-pod:** xóa pod coordinator lúc +35 s, 49 reconnect, RDS giữ 800/800.
- **6-drain-node:** `kubectl drain` node 2b lúc +35 s, PDB giữ ≥ 1 pod, 50 reconnect.
- Phân phối 3 partition Kafka: 17.613 / 9.856 / 15.133 bản tin.

## Phụ lục 2: Gợi ý viết đoạn 7.1 mới

> Hệ thống triển khai tại region `ap-southeast-2` (Sydney), là Region được gán cho tài khoản AWS của môn học; region Singapore `ap-southeast-1` bị chính sách SCP của tổ chức chặn. Hai Availability Zone sử dụng là `ap-southeast-2a` và `ap-southeast-2b`. Độ trễ mạng nền từ Việt Nam tới ALB Sydney đo bằng `curl /health/live` có TCP connect trung vị 190,8 ms và TTFB trung vị 373,8 ms, nên mọi số đo ACK từ máy tại Việt Nam đều cộng thêm khoảng 250–300 ms RTT. Để tách độ trễ mạng khỏi độ trễ hệ thống, các thí nghiệm chuẩn ở Bảng 9 chạy k6 từ một EC2 riêng trong cùng Region.
