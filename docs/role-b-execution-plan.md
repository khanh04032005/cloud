# Kế hoạch hoàn thành phần B — Data streaming

**Đây là hướng dẫn chi tiết cho bước B trong [kế hoạch tổng A–B–C–D](project-execution-plan.md). Bạn tự thực hiện cả bốn phần; các chữ A/B/C/D bên dưới chỉ tên hạng mục, không phải bốn người phụ trách.**

**Cập nhật:** 04/12/2026  
**Nhánh làm việc:** `dev`  
**Mốc nộp tham chiếu:** khoảng 06/12/2026 theo [bàn giao deploy](deploy-handoff.md). Xác nhận lại mốc với nhóm nếu lịch đã đổi.

## 1. Mục tiêu và phạm vi

Vai B chịu trách nhiệm chứng minh luồng `answers/outbox → Kafka → score/stats → results/leaderboard` chạy đúng trên môi trường EKS của nhóm. Code và kiểm thử local đã có; phần còn thiếu là bằng chứng chạy thật trên AWS, số liệu khi D phát tải, và báo cáo B được cập nhật.

| Hạng mục liên quan | Việc bạn thực hiện                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| **B**              | Kiểm tra publisher/score/stats, thu metric Kafka, đối chiếu điểm và audit, xử lý lỗi streaming nếu phát hiện, viết kết quả B. |
| **C**              | Thiết lập quyền EKS và đường truy vấn RDS, xác nhận hạ tầng/Kafka, lấy log và ảnh cấu hình.                                   |
| **A**              | Tạo và điều khiển ván kiểm thử, kiểm tra reconnect/bảng điểm từ giao diện và API.                                             |
| **D**              | Triển khai Lambda và chạy k6; ghi thời điểm, tải, room ID và kết quả từng lượt để đối chiếu với B.                            |

HPA, Cluster Autoscaler, Prometheus/Grafana, CI đẩy ECR, media S3 và các thí nghiệm tải mở rộng đã được [cắt khỏi phạm vi nộp](deploy-handoff.md#2-phạm-vi-nộp-bài-đã-chốt). Không mở thêm hạng mục này trước khi hoàn tất các tiêu chí bên dưới.

## 2. Thứ tự thực hiện

| Mốc                           | Việc                                                                                   | Thời lượng dự kiến | Điều kiện hoàn thành                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------- |
| **P0 — ngay**                 | Chạy test streaming local; đồng thời thiết lập quyền EKS và đường chạy audit trên RDS. | 30–60 phút         | Có kết quả test và truy cập được namespace `razzia`.                             |
| **P1 — trước khi chạy tải D** | Kiểm tra 3 worker, metric, rồi chơi một ván nhỏ qua ALB.                               | 1–2 giờ            | 4 đáp án được xử lý; điểm `[2, 0]`; lag cuối về 0; audit không có dòng lỗi.      |
| **P2 — trong lượt tải D**     | Theo dõi score/stats ở 50, 100, 200 người và audit sau từng lượt.                      | Theo lịch đo       | Có số lag lớn nhất, thời gian bắt kịp, lỗi worker và kết quả audit cho mỗi lượt. |
| **P3 — trước khi nộp**        | Cập nhật báo cáo B và bàn giao bằng chứng cho người ghép báo cáo.                      | 1–2 giờ            | Báo cáo có số AWS thật, cấu hình, giới hạn và nguồn bằng chứng.                  |

**Đường găng:** P1 phải đạt trước P2. Pod `Running` chỉ chứng minh process đang sống; nó chưa chứng minh worker đã nhận event Kafka hay ghi điểm.

## 3. P0 — việc làm ngay trên máy của bạn

Máy Windows đã có Node, Corepack, Docker, `kubectl` và AWS CLI; Ubuntu WSL đã có AWS CLI, k6 và `jq`. AWS profile `razzia` và `kubectl` context đã cấu hình trên Windows. Trước hết kiểm tra code và test unit trên nhánh `dev`:

```powershell
cd C:\Users\MyPC\Desktop\cloud\Razzia
git status --short --branch
node --version
corepack pnpm --version
corepack pnpm --filter @razzia/streaming test
```

Nếu `corepack pnpm` báo thiếu package, chạy `corepack pnpm install --frozen-lockfile` rồi chạy lại test. Ghi commit, thời điểm, số test đạt/lỗi và log lỗi. Test local trước đây được ghi trong [ma trận kiểm thử](database-test-cases.md), nhưng cần kết quả của bản code hiện đang dùng trên máy này.

`scripts/test-streaming.sh` là Bash và dùng Docker Compose, `pnpm`. Nếu có Git Bash/WSL/Linux và Docker đang chạy, chạy thêm lệnh dưới đây; script dựng **môi trường test riêng** rồi tự dọn:

```bash
pnpm test:streaming
```

Lệnh trên là kiểm thử tích hợp có Kafka thật ở local; **không thay thế P1 trên AWS**. Nếu môi trường Windows chưa chạy được Bash/pnpm, ghi lại vướng mắc và chuyển sang P1 khi đã có quyền EKS.

Thiết lập quyền xem pod/log/port-forward trong namespace `razzia`, cấu hình kubeconfig Sydney và đường chạy `role-d/experiments/score-audit.sql` trên RDS. Nếu IAM access entry hoặc hai file Terraform riêng đang do người giữ tài khoản nắm, xin đúng quyền/file đó. Riêng bước B chỉ cần quyền quan sát và đường audit; chưa cần state Terraform để làm smoke test. Giữ thông tin đăng nhập và `DATABASE_URL` ngoài Git và ngoài ảnh chụp báo cáo.

## 4. P1 — nghiệm thu streaming trên EKS

**Kết quả 04/12/2026:** ván `01a24183-21d2-74d0-bdc7-c1b61fe22fd8` qua ALB có 4 answer, 4 outbox published, điểm `[2,0]`, score/stats xử lý đủ 4 event, 4 answer trong thống kê, lag cuối 0 và audit 0 sai lệch. API manager trả p1 = 2, p2 = 0. Ván đầu trước đó lỗi vì mật khẩu DB trong Kubernetes secret không khớp RDS Secrets Manager; đã đồng bộ và rollout tuần tự bốn dịch vụ dùng DB. Counter tích lũy score/stats sau sửa là 6 vì còn 2 event của ván lỗi; kết luận ván đạt dựa trên truy vấn theo `room_id`.

### 4.1 Kiểm tra môi trường

Sau khi đã có quyền và AWS CLI, cấu hình context theo [bàn giao AWS](deploy-handoff.md#4-chuẩn-bị-máy-một-lần):

```powershell
aws eks update-kubeconfig --region ap-southeast-2 --name razzia --profile razzia
kubectl -n razzia get deployments,pods,ingress
kubectl -n razzia logs deployment/razzia-publisher --since=30m
kubectl -n razzia logs deployment/razzia-score --since=30m
kubectl -n razzia logs deployment/razzia-stats --since=30m
```

Ghi lại image tag, số pod sẵn sàng, restart count và lỗi kết nối Kafka/DB/Redis. Theo bàn giao 04/12, môi trường dùng 1 pod cho mỗi app, Kafka topic `answers` có 3 partition; đây là **mốc tài liệu**, cần kiểm tra lại trạng thái thực tế trước khi thử.

Nếu một worker không sẵn sàng hoặc log vẫn có lỗi Kafka, xử lý phần hạ tầng C trước khi chơi ván. Không dùng kết quả tải để đánh giá pipeline khi worker chưa hoạt động.

### 4.2 Lấy metric gốc trước ván

Mỗi lệnh `port-forward` chạy trong một cửa sổ terminal riêng. Ví dụ với score worker:

```powershell
kubectl -n razzia port-forward deployment/razzia-score 9102:9102
```

Trong terminal khác:

```powershell
(Invoke-WebRequest http://127.0.0.1:9102/metrics).Content
```

Làm tương tự với `razzia-stats` cổng `9103` và `razzia-publisher` cổng `9101`. Ghi giá trị **trước và sau** ván vì counter là số tích lũy từ lúc process khởi động. Những metric chính có trong code:

- `razzia_outbox_published_total`, `razzia_outbox_errors_total` của publisher.
- `razzia_score_events_total`, `razzia_score_duplicates_total` của score worker.
- `razzia_stats_events_total`, `razzia_stats_duplicates_total` của stats worker.
- `razzia_kafka_consumer_lag{group="razzia-score"}` và `{group="razzia-stats"}`. Lag được cập nhật khoảng mỗi 15 giây, nên chờ ít nhất một chu kỳ sau khi ván kết thúc.

Metric chưa xuất hiện có thể chỉ là counter chưa từng tăng; đối chiếu thêm log và DB. Một lần đọc lag bằng 0 ở cuối ván không cho biết lag lớn nhất trong lúc xử lý.

### 4.3 Chơi ván nhỏ và đối chiếu DB

Tạo một quiz **2 câu trắc nghiệm** theo luồng A, 2 người chơi: người 1 trả lời đúng cả hai; người 2 trả lời sai cả hai. Ghi `room_id`/`gameId`, thời điểm bắt đầu/kết thúc và commit/image tag. Chơi qua ALB, không dùng fixture viết trực tiếp vào DB.

Sau khi ván kết thúc và cả hai lag về 0, mở đường `psql` tới RDS rồi chạy các truy vấn:

```sql
-- Thay UUID bằng room_id của ván thử.
SELECT count(*) AS answers FROM answers WHERE room_id = '<room_id>';
SELECT count(*) AS published FROM outbox o
JOIN answers a USING (round_id, player_id)
WHERE a.room_id = '<room_id>' AND o.published_at IS NOT NULL;
SELECT points, count(*) FROM results
WHERE room_id = '<room_id>' GROUP BY points ORDER BY points DESC;
SELECT * FROM score_audit
WHERE room_id = '<room_id>'
  AND (point_delta <> 0 OR missing_result OR missing_outbox > 0 OR pending_score_events > 0);
```

Chạy thêm file audit chung `role-d/experiments/score-audit.sql` **sau khi score worker xử lý hết**; các phòng khác còn đang chạy có thể tạo dòng chờ tạm thời, nên kết luận theo `room_id` của ván thử.

**Đạt P1 khi:** `answers = 4`, `published = 4`, hai người có điểm `[2, 0]`, score/stats event counter tăng tương ứng, hai consumer lag cuối về 0, audit của phòng thử trả 0 dòng và giao diện hiện đúng điểm. Ghi mọi sai khác cùng room ID, thời gian và log liên quan trước khi sửa code.

## 5. P2 — quan sát streaming khi chạy tải D

Chạy `scripts/bench/eks.sh` trên máy Linux vì script dùng `taskset`, `/proc`, Bash và k6. Trong từng lượt **50 → 100 → 200 người**, vừa đo tải D vừa quan sát streaming B theo [kế hoạch nộp](deploy-handoff.md#51-thí-nghiệm-1-tải-so-với-e01).

Trước mỗi lượt, ghi metric gốc và giờ bắt đầu. Trong lượt, lấy mẫu lag score/stats theo chu kỳ khoảng 15 giây, lưu log lỗi worker. Sau khi host kết thúc, chờ lag về 0, chạy audit theo phòng và ghi thời gian bắt kịp. Lưu chung `room_id`, số người vào, `answers_accepted`, p50/p95, lag, lỗi, audit và đường dẫn file kết quả.

| Lượt                 | Room ID                                | Answers accepted (D) | Lag score lớn nhất | Lag stats lớn nhất | Thời gian về 0 | Lỗi worker | Audit phòng | Link log/ảnh                 |
| -------------------- | -------------------------------------- | -------------------: | -----------------: | -----------------: | -------------: | ---------- | ----------- | ---------------------------- |
| 50 (2 rep, 1 phòng)  | `01a24206-14e7-77a5-9c0c-efa9ef73c984` |            400 / 400 |                  3 |                  4 |         < 15 s | 0          | 0 sai lệch  | `.tools/e03-2rep-50`         |
| 100 (1 rep, 1 phòng) | (xem `.tools/e03-eks-100retry`)        |            579 / 800 |       0 (mẫu cuối) |       0 (mẫu cuối) |         < 15 s | 0          | 0 sai lệch  | `.tools/e03-eks-100retry`    |
| 100 (2 rep, 4 phòng) | `01a24209-dd41...` (4 phòng)           |            800 / 800 |                  0 |                  0 |         < 15 s | 0          | 0 sai lệch  | `.tools/e03-2rep-4rooms-100` |
| 200 (2 rep, 1 phòng) | `01a2420f-034a-7681-8978-62950f656a94` |     147 ACK (206 DB) |                  0 |                  9 |         < 15 s | 0          | 0 sai lệch  | `.tools/e03-2rep-200`        |
| 200 (2 rep, 8 phòng) | `01a24213-75f0...` (8 phòng)           |        1.600 / 1.600 |                  0 |                  0 |         < 15 s | 0          | 0 sai lệch  | `.tools/e03-2rep-8rooms-200` |

Không suy ra “Kafka chịu được 1.000 người” từ ba lượt trên. Nếu một lượt lỗi, giữ nguyên dữ liệu thô và mô tả nguyên nhân đã quan sát; chỉ chạy lại khi đã biết vấn đề cần kiểm chứng.

## 6. P3 — báo cáo và bàn giao

Cập nhật [báo cáo B](role-b-report.md), đặc biệt đoạn cuối đang nói chưa có số AWS. Báo cáo cuối phần B cần có:

1. Commit/image tag, region, số replica, topic và partition dùng khi đo.
2. Kết quả ván nhỏ: 4 đáp án, điểm, metric trước/sau, audit và ảnh giao diện.
3. Bảng 50/100/200: lag lớn nhất, thời gian về 0, lỗi, liên hệ với p50/p95 của D.
4. Giải thích tính đúng: outbox cùng transaction với answer; marker chống tính điểm trùng; replay local đã kiểm tra; một broker Kafka là điểm lỗi đơn.
5. Giới hạn chưa đo: Kafka broker failover, tải cao hơn số đã chạy, độ trễ hoặc chi phí chưa có số liệu.

Đưa số liệu và link bằng chứng vào báo cáo tổng A–B–C–D. Chỉ ghi số đo thật; không điền số giả vào `role-d/experiments/results-template.csv`.

## 7. Checklist kết thúc phần B

- [x] Test streaming trên commit hiện tại có kết quả được lưu (`31/31` unit, `22/22` Kafka/PG integration).
- [x] Có quyền xem EKS và đã ghi lại trạng thái 3 worker trước ván.
- [x] Ván 2 người × 2 câu qua ALB có 4 answer, 4 outbox đã publish, điểm `[2, 0]`.
- [x] Score và stats lag về 0; audit phòng thử và audit toàn cục (5.816 event) đều trả 0 dòng lỗi.
- [x] Có số lag/lỗi/audit cho các lượt 50, 100, 200 người (cả 1 phòng và chia 4–8 phòng).
- [x] `docs/role-b-report.md` phản ánh kết quả AWS thật và giới hạn đo.
- [x] Bằng chứng B đã được đưa vào báo cáo/demo chung A–B–C–D (`docs/FINAL_REPORT.md`, `docs/DEMO_SCRIPT.md`).

**Nguồn tham chiếu chính:** [hợp đồng A–B–D](database-schema.md), [hướng dẫn streaming](role-b-streaming.md), [kết quả test local](database-test-cases.md), [bàn giao AWS mới nhất](deploy-handoff.md), [nhật ký thí nghiệm](../EXPERIMENTS.md).
