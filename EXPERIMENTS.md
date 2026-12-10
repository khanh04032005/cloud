# EXPERIMENTS: nhật ký thí nghiệm

> Mỗi thí nghiệm ghi đủ: mục tiêu, giả thuyết, cấu hình, cách làm, kết quả, kết luận. **Không điền số chưa đo.**
> Bảng số cho báo cáo: `role-d/experiments/results-template.csv`. Chi phí lấy theo tag `RunId` trong Cost Explorer (thường trễ vài giờ đến một ngày).
> Thời gian bật và tắt mỗi lần chạy trên AWS được tự ghi vào `infra/runs.csv`.

## Mẫu

```markdown
### Exx: <tên ngắn>

- Ngày / người chạy / RunId:
- Mục tiêu: câu hỏi cần trả lời
- Giả thuyết: kết quả dự đoán và lý do
- Cấu hình: commit, image tag, môi trường (local/AWS), instance, replica, số người, số phòng, kiểu chờ
- Cách làm: lệnh đã chạy
- Kết quả: số đo, ảnh Grafana, log
- Kết luận: giả thuyết đúng hay sai; điều gì thay đổi trong thiết kế
- Chi phí:
```

## Chỉ số chuẩn (theo báo cáo của D)

`answer_ack_ms` p50/p95 (từ lúc gửi `player:selectedAnswer` đến khi nhận `WAIT`), đáp án nhận mỗi giây, tỉ lệ lỗi k6, `razzia_kafka_consumer_lag`, CPU máy k6 và CPU app (để biết nút thắt nằm ở đâu), số dòng `score-audit` khác 0, chi phí theo RunId.

---

## Đã chạy

### E00: Smoke test toàn hệ thống ở local

- **Ngày:** 15/11/2026, máy cá nhân, không tốn tiền.
- **Mục tiêu:** image build được chưa; các tầng có nối được với nhau không.
- **Cấu hình:** nhánh `dev` sau commit `cc05af6`, cộng các thay đổi chưa commit. `compose.full.yml`: Postgres 16, Redis 7, Kafka 3.9.1 KRaft (1 node), 2 replica socket, web, proxy nginx, 3 worker.
- **Cách làm:** `docker compose -f compose.full.yml up -d --build`, sau đó curl và đọc log.
- **Kết quả:**

| Kiểm tra                       | Kết quả                                                                 |
| ------------------------------ | ----------------------------------------------------------------------- |
| Build 4 target                 | Đạt. Kích thước: web 29 MB, socket 244 MB, worker 258 MB, migrate 28 MB |
| Migration 001–004              | Đạt, ghi vào `schema_migrations`                                        |
| Topic `answers`, 3 partition   | Đạt                                                                     |
| `socket-1`, `socket-2` healthy | Đạt                                                                     |
| `GET /` qua proxy              | 200                                                                     |
| `GET /health/ready` qua proxy  | 200                                                                     |
| WebSocket `/ws` qua proxy      | `101 Switching Protocols`                                               |
| publisher                      | **Lỗi**: `column "room_id" does not exist`                              |
| score, stats                   | Khởi động được, chưa có event để xử lý                                  |

- **Kết luận:** phần Docker và nối tầng chạy được. Luồng tính điểm bị chặn bởi xung đột hợp đồng của B (§2.3 mục 1). Chưa chơi thử được một ván trọn vẹn.

### E00b: Kiểm tra tĩnh Terraform

- **Ngày:** 15/11/2026.
- **Kết quả:** `terraform validate` đạt ở cả `infra/bootstrap` và `infra/envs/dev` (Terraform 1.13.4, provider AWS ~> 6.0, module VPC ~> 6.0, EKS ~> 21.0, IAM ~> 6.0). Chưa `plan` hay `apply` trên tài khoản thật.

---

### E00c: Nghiệm thu tích hợp schema A–B–D với Kafka thật

- **Ngày:** 19/11/2026; local, project Compose test riêng.
- **Schema:** migration A 001–004 giữ nguyên; 005 thêm stats, 006 provenance import, 007 audit view. Không thêm room_id/payload vào outbox, không tạo bảng điểm/catalog thứ hai.
- **Cấu hình:** PostgreSQL 16, Redis 7, Kafka 3.9.1 KRaft 3 partition, hai gateway, publisher/score/stats thật; image Node 24. Runner host dùng Node 26 (máy hiện tại), không dùng số đo này làm benchmark.
- **Luồng kiểm tra:** thực thi SQL của Lambda import và kiểm tra S3 delivery trùng; API đọc quiz đã import; host và player qua hai gateway; chơi hai câu; thử gửi lại đáp án khác; đọc báo cáo, export SQL và audit; phát lại event qua Kafka thật.
- **Kết quả:** 4 đáp án accepted, điểm hai người [2, 0]; 8 message replay không thay đổi điểm; tổng thống kê vẫn 4; audit không có sai lệch; không có player_scores, score_processed_events hoặc question_sets.
- **Kiểm thử SQL:** 10 test PGlite dùng migration thật đạt; 4 test Lambda logic đạt. Test ứng dụng: 222 đạt, 17 cloud test skip. Lint phần tích hợp đạt; lint toàn repo còn lỗi có sẵn trong load/questions.
- **Giới hạn:** chưa gọi S3/Lambda AWS, chưa đo hiệu năng cloud hoặc failover trong lượt này.
- **Chạy lại:** pnpm test:streaming, tự dựng và dọn môi trường test riêng.

---

### E00d: Bất biến database và tách dữ liệu theo phòng

- **Ngày:** 19/11/2026; schema test riêng, không thay database dev.
- **Mục tiêu:** không ghép sai phòng/lượt/người chơi khi INSERT hoặc UPDATE; một client tham gia nhiều phòng vẫn có điểm, thống kê và export độc lập.
- **Regression đã tái hiện:** worker cũ tin room_id của event. Với client có membership ở cả hai phòng, event bị đổi phòng không bị từ chối; dedup stats còn có thể PFADD Redis vào phòng sai. Các test mới thất bại trước khi sửa.
- **Sửa:** JOIN outbox/answers để xác thực identity và nội dung event trước marker/score/bucket/Redis, kể cả đường dedup. Không thêm cột hoặc sửa schema.
- **Kết quả:** 24 test SQL/unit đạt; 13 nhóm bất biến chạy lại trên PostgreSQL 16 đều đạt. Lệnh pnpm test:streaming đạt 15/15 test gồm các bất biến và ván Kafka thật: 4 đáp án, replay 8 message, điểm [2,0], thống kê 4, audit 0 sai lệch.
- **Kiểm tra khác:** lint streaming đạt; test ứng dụng 222 đạt, 17 cloud test skip. Toàn bộ tài nguyên test được dọn sau chạy.
- **Phạm vi:** kiểm tra toàn vẹn quan hệ và xử lý event; đây không phải benchmark hoặc nghiệm thu AWS. Replay cần dữ liệu answers/outbox gốc.

---

### E00e: Bất biến nghiệp vụ và trường quản lý room

- **Ngày:** 19/11/2026; dependency Docker riêng, không thay DB dev/AWS.
- **Phạm vi:** một answer/round/player; atomic answer/outbox; deadline; duplicate và tổng điểm; kill coordinator sau commit; lịch sử và game mode độc lập catalog; valid coordinator; locked admission; runtime/current_position, host state và lease fields.
- **Regression:** lease hợp lệ của room B có thể đóng round của room A; test PostgreSQL thật thất bại trước sửa. Đã buộc withLease so khớp room đích, thêm guard attachLease cho Game/CloudGame.
- **Cách làm:** trigger fault injection ở ba điểm transaction; PostgreSQL constraints/snapshot; HTTP/Socket.IO qua hai gateway; SIGKILL process Node thật và chờ takeover; đổi/xóa catalog trước kill và khi ván kết thúc; replay qua Kafka thật.
- **Kết quả:** SQL/unit 31/31; backend thực 53/53 (5 file, 47,91 giây, không skip); PG/Kafka 22/22, điểm [2,0], thống kê 4, audit 0 sai lệch. Backend tsc và lint phần sửa đạt.
- **Tái lập:** pnpm test:cloud và pnpm test:streaming tự dựng/dọn môi trường riêng. File cloud integration chạy tuần tự; 64 request trong bài burst vẫn concurrent. Một lượt chạy file song song đã gặp timeout pool, không tăng timeout production để bỏ qua lỗi.
- **Giới hạn:** đây là kiểm thử correctness tại local; chưa benchmark tải lớn, chưa failover RDS hoặc triển khai AWS.

---

## Kế hoạch

### E01: Baseline Razzia gốc ở local (ưu tiên cao nhất)

- **Mục tiêu:** tìm mức tải mà Razzia 4.0.2 gốc (1 process, state trong RAM) bắt đầu hỏng, và hỏng theo kiểu nào.
- **Giả thuyết** (viết trước khi đo):
  - H1: nút thắt đầu tiên là **CPU của một luồng Node**. Mỗi sự kiện bảng điểm phát tới N người (O(N)), event loop nghẽn. Dấu hiệu: p95 tăng vọt khi CPU kẹt 100% trên đúng 1 core, các core khác rảnh.
  - H2: **burst cuối câu** (kiểu chờ `end`) làm p95 xấu hơn nhiều so với `random` ở cùng số người.
  - H3: RAM theo số kết nối không phải nút thắt đầu tiên.
  - H4 (độ sẵn sàng, không phụ thuộc tải): kill process giữa ván thì mất toàn bộ ván.
- **Cấu hình:** image từ nhánh `main` (target `runner`, hoặc `ralex91/razzia:4.0.2`), 1 container. k6 dùng `role-d/load/k6/player.js`, host dùng `role-d/load/host.mjs`. Bậc tải 50, 100, 200, 500 (và 1000 nếu còn sống). 1 phòng, kiểu chờ `random`; lặp lại với `end`.
- **Lưu ý:** k6 và server chạy chung máy sẽ tranh CPU. Phải ghi CPU của k6, và chỉ coi kết quả này là bậc độ lớn.
- **Metric cho H1** (thêm 16/11): `cooldown_jitter_ms` (độ lệch nhịp `game:cooldown` so với 1000 ms, đại diện độ trễ event loop) và độ lan broadcast: chạy k6 với `BCAST_LOG=1 --console-output=<file>`, rồi `node load/bcast-spread.mjs <file>`. `SHOW_RESULT` được gửi từng người trong vòng `forEach`, nên độ lan của nó cho thấy chi phí O(N). Mỗi câu trả lời còn kích hoạt `game:playerAnswer` gửi cả phòng, nên tổng số tin là O(N²) mỗi câu (xem `ws_msgs_received`).
- **Kết quả:**

| N        | mode   | ack p50/p95 | join p95 | ws_connect p95 | jitter p95       | lan SHOW_RESULT max | lỗi                                         | CPU server max/avg | CPU k6 max | ws_msgs_received |
| -------- | ------ | ----------- | -------- | -------------- | ---------------- | ------------------- | ------------------------------------------- | ------------------ | ---------- | ---------------- |
| 20 (thử) | random | –/4 ms      | –        | –              | 12 ms            | 8 ms                | 0%                                          | –                  | –          | –                |
| 50       | random | 1,5/7 ms    | 80 ms    | 177 ms         | (chưa có metric) | (chưa có)           | 0% (1 VU chết vì bug setTimeout(0), đã sửa) | 11,9%/2,2%         | 65%        | 45.908           |

**Lượt 17/11/2026** (`scripts/bench/e01.sh`, server cpuset 0 = 1 core, k6 core 1–5, file `~/e01/summary.csv`). CPU server lấy mẫu `docker stats` mỗi 1 s nên đỉnh ngắn bị làm phẳng.

| N   | mode   | ack p50/p95/max (ms)         | join p95 | ws_connect p95 | jitter p95               | lan SELECT/SHOW_RESULT max | lỗi player    | CPU server max/avg | CPU k6 max | ws_msgs_received |
| --- | ------ | ---------------------------- | -------- | -------------- | ------------------------ | -------------------------- | ------------- | ------------------ | ---------- | ---------------- |
| 50  | random | 2/13/120                     | 82 ms    | 189 ms         | 16 ms                    | 15/13 ms                   | 0%            | 13,5%/3,4%         | 33%        | 46.275           |
| 100 | random | 2/39/519                     | 122 ms   | 425 ms         | 36 ms                    | 26/48 ms                   | 0%            | 32,7%/9,3%         | 31%        | 175.050          |
| 200 | random | 13/93/146                    | 194 ms   | 1.119 ms       | 60 ms                    | 33/81 ms                   | 0%            | 45,1%/19,9%        | 200%       | 680.100          |
| 500 | random | **không có câu trả lời nào** | 402 ms   | 4.203 ms       | (35 mẫu, không tin được) | –                          | 4,4% (22/500) | 76,9%/3,4%         | 81%        | 177.993          |
| 50  | end    | 145/531/588                  | 52 ms    | 166 ms         | 15 ms                    | 12/29 ms                   | 0%            | 21,4%/2,1%         | 44%        | 47.118           |
| 100 | end    | 348/637/741                  | 111 ms   | 342 ms         | 24 ms                    | 31/9 ms                    | 0%            | 45,2%/3,3%         | 150%       | 176.750          |
| 200 | end    | 1.311/2.461/2.869            | 277 ms   | 1.080 ms       | 28 ms                    | 37/17 ms                   | 0%            | 67,3%/11,7%        | 300%       | 683.500          |
| 500 | end    | **không có câu trả lời nào** | 423 ms   | 4.711 ms       | 5 ms                     | –                          | 4,4% (22/500) | 76,5%/3,0%         | 116%       | 202.890          |

- `ws_msgs_received` tăng gần đúng N²: 46k → 175k → 680k khi N tăng gấp đôi (≈ ×3,8 và ×3,9), khớp phân tích O(N²) do `game:playerAnswer` gửi cả phòng.
- Kiểu `end` làm ack p95 tăng 20–40 lần so với `random` ở cùng N (200 người: 2,46 s so với 93 ms), CPU server vẫn chưa kẹt 100% theo mẫu 1 s. Ủng hộ H2.
- **N=500 hỏng do nginx trong image, không phải Node:** `error.log` ghi `1024 worker_connections are not enough, reusing connections` lúc 02:27:59 và 02:48:33 (UTC). Mỗi kết nối qua proxy tốn 2 slot (client + upstream), 478 WS đã chiếm khoảng 956. 22 VU nhận `EOF` ở `/api/auth/session` hoặc `/api/games/join`. 478 người vào phòng, nhận `SHOW_START`, nhưng không nhận câu hỏi nào; server vẫn chạy hết ván và lưu kết quả, các VU ngắt đúng lúc hết `SOCKET_MS` (5 phút). Đây là giới hạn cấu hình của bản gốc, cũng là một điểm hỏng hợp lệ, nhưng chưa đo được giới hạn của Node.
- Cần chạy lại 500 (và 300–400) với `worker_connections` lớn hơn, hoặc gọi thẳng cổng 3001 của Node, để tách hai giới hạn.

### E02: Baseline Razzia gốc trên một EC2

- **Mục tiêu:** số đo sạch hơn E01, k6 chạy trên một máy riêng (`role-d/load/ec2-loadgen.sh`).
- **Cấu hình:** 1 EC2 (ví dụ c6i.large) chạy Razzia gốc, 1 EC2 riêng cho k6, cùng AZ. Kết hợp đo t3 (burstable) với c6i cho chương hypervisor (xem `CPUCreditBalance`).
- **Chi phí dự kiến:** dưới 1 USD.
- **Kết quả:** _chưa chạy_

### E03 đến E14: Bộ thí nghiệm của D trên hệ mới

Ánh xạ vào 12 dòng của `role-d/experiments/results-template.csv`:

| #   | Thí nghiệm                             | Câu hỏi                                                                                                       |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 1   | baseline 100/500/1000 người, 1 replica | So sánh trực tiếp với E01 và E02                                                                              |
| 2   | 1 phòng và 10 phòng                    | Partition theo `room_id` có chia tải đều không                                                                |
| 3   | burst cuối câu                         | Outbox và Kafka có tạo backpressure, lag tăng bao nhiêu                                                       |
| 4   | 2 replica cố định và HPA               | Độ trễ scale (HPA, sau đó Cluster Autoscaler thêm node mất 2–4 phút); kết nối cũ không tự chuyển sang pod mới |
| 5   | gửi trùng và replay                    | Idempotent ở cả client lẫn consumer                                                                           |
| 6   | kill pod, drain node                   | Lease chuyển trong khoảng 9 s; p95 reconnect; điểm cuối có khớp không                                         |

**Điều kiện để bắt đầu:** hợp đồng B đã sửa và tích hợp local đạt ngày 19/11; còn cần Helm chart và `up.sh` chạy được trên AWS.

### Ý tưởng thí nghiệm thêm

- **Độ trễ hiện bảng điểm:** từ lúc đóng câu đến lúc mọi người chơi nhận bảng điểm. Outbox poll 500 ms cộng Kafka được kỳ vọng làm hệ mới **chậm hơn** bản gốc ở mức tải thấp. Cần đo và ghi thật vào báo cáo.
- **Chi phí trên 1.000 người chơi mỗi giờ:** so sánh hệ cố định với autoscale.
- **NAT instance và NAT Gateway:** thời gian kéo image, chi phí data.

### E03 thực tế trên EKS, 04/12/2026

- **Mục tiêu:** nghiệm thu luồng A/B/C/D qua ALB, đo 10/50/100/200 người, kill socket pod và scale 1→2.
- **Cấu hình:** `ap-southeast-2`, EKS `razzia`, một node Spot t3.small; một socket replica ở các lượt tải chính; quiz 8 câu; k6 trên WSL của máy phát tải. Source là nhánh `dev` HEAD nền `964047f` cộng thay đổi chưa commit. Log/CSV thô ở `.tools/e03-eks*`, `.tools/e03-kill`, `.tools/e03-2rep` trên máy phát tải (không commit).
- **Kết quả:** 10 người 80/80 ACK (p95 558 ms); 50 người 400/400 (p95 1.046 ms). Lượt 100 đầu 384/800 (p95 của ACK đã nhận 26.803 ms), thử lại với 8 CPU WSL 579/800 (p95 17.980 ms). Lượt 200 với một replica nhận 120 ACK trên 200 đáp án đã gửi, DB lưu cả 200, nhưng 200 WebSocket rớt và host phải dừng. `k6_exit=0` ở những lượt lỗi không đồng nghĩa ván thành công; script bench đã thêm cổng kiểm tra số ACK kỳ vọng và player failures.
- **Toàn vẹn dữ liệu:** audit từng room 10/50/100/100-thử-lại/200 cho thấy answer đã lưu = outbox published = score processed = stats processed; 0 sai lệch điểm. Lag cuối ở các mẫu đã lấy bằng 0, chưa đo lag cực đại.
- **Sự cố/scale:** kill socket pod giữa ván 50 người, pod mới Ready sau 9 giây; 50 socket rớt, 150/400 đáp án được nhận, host không tự reconnect. Scale hai socket replica Ready trên cùng node; lượt 200 với hai replica bị người dùng dừng giữa chừng (44 ACK), nên không dùng để so sánh hiệu năng. Đã scale về 1/1 Ready và dừng load generator.
- **Kết luận:** pipeline lưu và xử lý đúng các đáp án đã nhận, nhưng tải 100/200 và phục hồi kết nối khi pod chết chưa đạt. Cần sửa đường reconnect/khả năng phát tải rồi mới đo lại trong một lượt riêng.

### E03 kiểm tra reconnect sau sửa, 04/12/2026

- **Mục tiêu:** xác nhận công cụ host/k6 player tự mở lại socket và tiếp tục ván khi socket pod bị xóa; không dùng lượt này để suy ra khả năng chịu tải 50/100/200 người.
- **Cấu hình:** EKS `razzia` một socket replica, quiz 2 câu, 2 player, `ANSWER_MODE=immediate`; log local ở `.tools/reconnect-smoke`. Mã host/k6 mới chỉ chạy trên máy phát tải, không đổi image EKS.
- **Chủ động ngắt player:** cả 2 player ngắt sau câu đầu và dùng `player:reconnect`; 4/4 đáp án được nhận, 2 lần reconnect, `player_failures=0`, host kết thúc ván.
- **Xóa pod khi ván đang chạy:** host ghi nhận socket đóng và gọi lại `manager:reconnect`; 2 player nối lại, p95 reconnect 2,06 giây, 4/4 đáp án được nhận, `player_failures=0`, host kết thúc ván. RDS có 4 answer = 4 outbox published = 4 score processed = 4 stats processed; audit 0 sai lệch.
- **Giới hạn:** lần xóa pod đầu tiên diễn ra sau khi ván đã xong nên không được dùng làm bằng chứng; kết quả trên là lần xóa pod sớm hơn khi ván đang chạy.
- **Đo lại kill pod 50 người sau sửa reconnect (`role-d/experiments/eks-kill-50.csv`):**
  - `kill-50-retest-1` (room `01a241d6-62e2-71bd-93fe-327d69ee1aac`): xóa socket pod lúc 32 giây sau start, pod mới Ready sau **15 giây**, 50/50 người nối lại (p95 reconnect **1.830,1 ms**), ACK p50/p95 **501 / 1.776,9 ms**, **399/400** đáp án accepted (1 người thiếu câu 6 sau khi pod đã phục hồi); RDS có 399 answer = 399 outbox published = 399 score/stats processed, `score-audit` = **0**.
  - `kill-50-retest-2` (room `01a241db-95c7-77cc-b6b9-b171a07babf4`): xóa socket pod giữa ván, pod mới Ready sau **12 giây**, 50/50 người nối lại (p95 reconnect **2.304,3 ms**), ACK p50/p95 **370,5 / 937,85 ms**, **400/400** đáp án accepted (`player_failures=0`); RDS có 400 answer = 400 outbox published = 400 score/stats processed, `score-audit` = **0**.

### FaaS import/export thực tế, 04/12/2026

- **Mục tiêu:** kiểm tra S3 → Lambda → RDS và Lambda → CSV sau triển khai Terraform.
- **Cấu hình:** state S3 riêng `role-d/terraform.tfstate`, hai Lambda Node.js 22 trong VPC, bucket import/export riêng (`razzia-imports-f4c0`, `razzia-exports-f4c0`). Sau lỗi thiếu `lambda:CreateFunction` ở lần đầu, plan mới có 4 tạo, 0 sửa, 0 xóa và apply thành công. File plan tạm chứa DB URL đã được xóa.
- **Kết quả:** import file mẫu 2 câu (`quiz_id=425ca114-f7f9-4824-843e-6459915b8090`) và bank 120 câu (`quiz_id=4c296cf4-e3db-46ff-8d87-1f50e87cfc15`); RDS cùng API manager xác nhận đúng số câu và bản quyền `CC BY-SA 4.0`. Upload lại bank cùng key/nội dung, Lambda chạy lại và RDS vẫn có 120 câu cho key đó, không nhân đôi. Export room P1 `01a24183-21d2-74d0-bdc7-c1b61fe22fd8` trả 2 người chơi, 4 đáp án, `mismatches=0`; hai CSV xuất hiện dưới `exports/<roomId>/`.

### E03b: Elasticity (1 vs 2 socket replica & 1 phòng vs nhiều phòng) + Kafka Lag + Chi phí thực, 05/12/2026

- **Mục tiêu:** hoàn thành phép đo Elasticity 1 so với 2 replica `razzia-socket` trên EKS Sydney (`ap-southeast-2`), tách bạch giới hạn tuần tự của một phòng lớn với khả năng mở rộng ngang theo nhiều phòng, đo `razzia_kafka_consumer_lag` trong lúc chạy tải và đối chiếu chi phí thực trên AWS Cost Explorer.
- **Độ trễ mạng nền tới Sydney ALB (`curl /health/live`, 7 mẫu):** TCP `time_connect` trung vị **190,8 ms** (185,4–281,8 ms), HTTP TTFB trung vị **373,8 ms** (363,1–637,1 ms). Do đó mọi số ACK client đo từ Việt Nam sang Sydney đều cộng ~250–300 ms RTT mạng so với E01 local (~1–2 ms).
- **Cấu hình:** scale `deploy/razzia-socket --replicas=2` (pod 2 Ready sau **8 giây** trên node Spot `t3.small`), đo đồng thời cgroup CPU/RAM + `/metrics` của cả hai pod socket và `/metrics` của `publisher` (9101), `score` (9102), `stats` (9103). Bảng tổng hợp: `role-d/experiments/eks-elasticity-summary.csv` và `role-d/experiments/results-template.csv`.
- **Kết quả đo:**

| Kịch bản              | Người chơi / Phòng / Replica | ACK accepted / kỳ vọng | Client ACK p50 / p95 (ms) | Server ACK avg (ms) | Kết nối pod1 / pod2 | Lease phòng pod1 / pod2 | CPU socket pod1 / pod2 max | Kafka lag max (score / stats) | Audit sai lệch |
| --------------------- | ---------------------------- | ---------------------: | ------------------------: | ------------------: | ------------------: | ----------------------: | -------------------------: | ----------------------------: | -------------: |
| Baseline 50           | 50 / 1 / 1                   |              400 / 400 |           358,0 / 1.046,1 |                   – |              51 / 0 |                   1 / 0 |                  13,1% / – |                  0 / 0 (cuối) |              0 |
| Scale 50              | 50 / 1 / 2                   |          **400 / 400** |         **301,0 / 582,2** |         **28,3 ms** |         **27 / 24** |                   1 / 0 |                8,6% / 4,6% |                     3 / 4 → 0 |              0 |
| 100 người 1 phòng     | 100 / 1 / 1                  |              579 / 800 |        4.237,0 / 17.979,9 |                   – |             101 / 0 |                   1 / 0 |                  14,4% / – |                  0 / 0 (cuối) |              0 |
| **100 người 4 phòng** | **100 / 4 / 2**              |          **800 / 800** |         **245,0 / 339,1** |         **29,4 ms** |         **54 / 50** |               **2 / 2** |               10,1% / 8,8% |                         0 / 0 |              0 |
| 200 người 1 phòng     | 200 / 1 / 1                  |  120 / 1.600 (DB: 200) |      70.090,0 / 141.065,6 |                   – |             201 / 0 |                   1 / 0 |                  37,6% / – |                  0 / 0 (cuối) |              0 |
| 200 người 1 phòng     | 200 / 1 / 2                  |  147 / 1.600 (DB: 206) |      85.219,0 / 161.777,9 |            564,7 ms |        **99 / 102** |                   1 / 0 |               16,8% / 8,0% |                     0 / 9 → 0 |              0 |
| **200 người 8 phòng** | **200 / 8 / 2**              |      **1.600 / 1.600** |         **287,0 / 448,1** |         **30,8 ms** |       **101 / 107** |               **5 / 3** |              14,2% / 11,5% |                         0 / 0 |              0 |

- **Toàn vẹn dữ liệu & Streaming toàn cục:** Tổng số event trên topic `answers` (3 partition) sau toàn bộ các đợt đo là **5.816** (`partition 0 = 1.607`, `partition 1 = 1.463`, `partition 2 = 2.746`); `razzia-score` và `razzia-stats` đều đã commit đúng offset `5.816`, lag cuối = `0`. Truy vấn `score_audit` toàn cục trên RDS trả **0 dòng sai lệch**. Redis HyperLogLog (`PFCOUNT`) trả đúng `25` cho tất cả 12 phòng 25 người, `50` cho phòng 50 người và `201` cho phòng 200 người (sai số chuẩn HLL 0,5%).
- **Giao diện Web UI thực tế qua ALB:** Đã chơi ván trực tiếp mã `638156` (room `01a2421d-5d9a-72bb-ac32-da65e992bcb2`) trên trình duyệt qua ALB Sydney; người chơi `sv_cloud` trả lời đúng 2/2 câu, nhận đúng `+1` điểm mỗi câu, kết thúc hạng 1 với `2 pts` (ảnh lưu tại `docs/assets/ui-01-home-pin.png` và `docs/assets/ui-02-final-podium-2pts.png`). Đã scale `razzia-socket` về lại `1/1 Ready`.
- **Chi phí thực từ AWS Cost Explorer (`RECORD_TYPE=Usage`, account `251783110206`):** Giai đoạn 20/11–01/12 tiêu thụ **43,72 USD**; giai đoạn 01/12–05/12 (83 giờ chạy liên tục) tiêu thụ **18,34 USD**, tương đương tốc độ thực tế **0,2210 USD/giờ (~5,30 USD/ngày)** — gồm EKS `0,1000`/h, RDS `0,0287`/h, ALB `0,0252`/h, ElastiCache `0,0240`/h, EC2+EBS (node Spot `0,0108`/h + Kafka + NAT) `0,0262`/h, Public IPv4 VPC `0,0150`/h, KMS/Secrets/ECR/S3 `0,0019`/h (được trừ bởi AWS Free Plan credit nên hóa đơn thực trả `0 USD`).
- **Kết luận kiến trúc:**
  1. Ở 50 người/1 phòng, tăng từ 1 lên 2 replica giúp chia đều kết nối WebSocket (`27` và `24` không cần sticky session) và giảm p95 ACK 44% (`1.046 ms` → `582 ms`), thời gian xử lý tại server chỉ `~28 ms` (kể cả hop RPC qua Redis).
  2. Ở 200 người dồn trong **1 phòng duy nhất**, tăng từ 1 lên 2 replica **không giải quyết nghẽn** (`120` so với `147` ACK) vì mọi lệnh trong cùng `gameId` vẫn tuần tự hóa qua một coordinator giữ khóa hàng `rooms` trên RDS cộng bão broadcast `O(N²)`.
  3. Khi chia tải ngang thành **4 phòng (100 người)** và **8 phòng (200 người)** trên **2 replica**, các lease phòng phân bổ sang cả hai pod (`2+2` và `5+3`) cùng 3 partition Kafka, đạt tuyệt đối **800/800** và **1.600/1.600 đáp án (0% lỗi)** với p95 ACK chỉ **339–448 ms** (gồm ~250 ms RTT Sydney).

---

### E04 đến E14: Trọn bộ 12 thí nghiệm chuẩn trên EKS đa AZ + EC2 Load Generator (05/12/2026)

- **Ngày / RunId:** 05/12/2026 · `RunId=manual` (cụm EKS) & `RunId=20261205-full-12exp` (EC2 `Role=loadgen`).
- **Mục tiêu:** Triệt tiêu hoàn toàn nghẽn đơn phòng phát hiện ở E03/E03b, nâng cụm EKS lên đa node phủ 2 AZ kèm HPA + Cluster Autoscaler + Prometheus/Grafana + CloudWatch Container Insights, dựng máy EC2 `Role=loadgen` riêng tại Sydney (`ap-southeast-2a`) và đo thực tế đầy đủ **cả 6 thí nghiệm / 12 dòng chuẩn** trong `role-d/experiments/results-template.csv`.
- **Các tối ưu kiến trúc đã thực hiện trước khi đo (`commit 54a0d04`, image ECR tag `54a0d0452e37`):**
  1. **Khóa chia sẻ `FOR SHARE` (`withSharedLease`):** Chuyển `savePlayer` và `accept` từ `SELECT ... FOR UPDATE` sang `SELECT ... FOR SHARE` trên bảng `rooms`, cho phép hàng trăm đáp án trong cùng một phòng ghi song song vào PostgreSQL mà vẫn chặn `acquireLocked` (`FOR UPDATE SKIP LOCKED`) và bảo toàn fencing `owner_token` / `owner_epoch` / `lease_until`.
  2. **Ghi hàng loạt trạng thái cuối câu (`UNNEST`):** Gộp `N` giao dịch `playerState` tuần tự ở `SHOW_RESULT` thành đúng **1 giao dịch `UPDATE ... FROM UNNEST(...)`**.
  3. **Triệt tiêu bão gói tin `O(N²)` và `O(N³)`:** Gộp nhịp phát `game:totalPlayers` / `game:playerAnswer` theo cửa sổ `100–500 ms` cho phòng ≥ 32 người, và gộp kênh pub/sub `razzia:leaderboard` trong `packages/socket/src/app.ts` theo cửa sổ `1000 ms` (giới hạn top 20 khi phòng đông) thay vì truy vấn toàn bảng và phát mảng `N` phần tử tới `N` kết nối sau mỗi đáp án đơn lẻ.
  4. **Batch Kafka Consumer (`eachBatch`):** Nâng cấp `packages/streaming/src/consume.mjs` xử lý song song 3 partition (`WORKER_CONCURRENCY=8`, làm mới `razzia_kafka_consumer_lag` mỗi `2000 ms`).
- **Cấu hình hạ tầng đo:**
  - Cụm EKS `razzia` (`ap-southeast-2`): cặp worker node `m7i-flex.large` (Intel Xeon Platinum 8488C trên Nitro KVM, 2 vCPU / 8 GiB RAM, tối đa 29 pod/node) trải trên 2 AZ (`ip-10-0-10-18` On-Demand tại `ap-southeast-2a` và `ip-10-0-12-152` Spot tại `ap-southeast-2b`), cài `metrics-server`, `cluster-autoscaler`, `kube-prometheus-stack` (Prometheus + Grafana + 4 `ServiceMonitor`) và addon `amazon-cloudwatch-observability`.
  - Máy phát tải độc lập: EC2 `i-0fecb64a5d73c25b3` (`c7i-flex.large`, 2 vCPU / 4 GiB RAM, `Role=loadgen`, bật CloudWatch Detailed Monitoring 1 phút, Node.js `v22.23.5`, `k6 v2.4.0`, `ulimit -n 262144`) đặt tại `ap-southeast-2a` đi thẳng tới ALB Sydney (loại bỏ độ trễ RTT xuyên quốc gia và tách biệt hoàn toàn CPU máy phát tải khỏi CPU cụm EKS).
- **Kết quả đầy đủ 12 dòng chuẩn (`role-d/experiments/results-template.csv`):**

| Dòng CSV       | Người / Phòng / Replica | Kiểu chờ    | ACK p50 / p95 (ms) |   ACK đạt / gửi |  Đáp án/s | Tỉ lệ lỗi | Kafka lag max | Reconnect p95 (ms) | CPU k6 / CW EC2 | CPU socket max | Audit DB | Room ID / Ghi chú xác thực                                                                                               |
| -------------- | ----------------------- | ----------- | -----------------: | --------------: | --------: | --------: | ------------: | -----------------: | --------------: | -------------: | -------: | ------------------------------------------------------------------------------------------------------------------------ |
| `1-baseline`   | 100 / 1 / 1             | `random`    |        13,0 / 20,0 |       800 / 800 |      6,96 |        0% |             0 |                  – |    16,9% / 5,5% |           8,5% |        0 | `01a244f6-e363-7611-b266-63d7dd96cb57` (server ACK avg `7,92 ms`)                                                        |
| `1-baseline`   | 500 / 1 / 1             | `random`    |       13,0 / 150,0 |   4.000 / 4.000 |     33,33 |        0% |             0 |                  – |   80,5% / 21,4% |          20,3% |        0 | `01a244fb-6eca-7774-8be9-056c08e95536` (vượt hoàn toàn giới hạn 500 của E01)                                             |
| `1-baseline`   | **1000 / 1 / 1**        | `random`    |   **59,5 / 355,0** | **8.000/8.000** | **65,04** |    **0%** |        **71** |                  – |  156,1% / 39,7% |          35,2% |    **0** | `01a244fd-ce04-77e3-a825-dcd4936d9aca` (**1.000 người đồng thời trong 1 phòng**)                                         |
| `2-one-room`   | 500 / 1 / 1             | `random`    |       13,0 / 144,0 |   4.000 / 4.000 |     33,90 |        0% |            20 |                  – |   82,5% / 39,7% |          17,8% |        0 | `01a24500-1a48-71b9-97c8-26163f6987fe` (lan `SHOW_RESULT` max `27 ms`)                                                   |
| `2-many-rooms` | 500 / 10 / 1            | `random`    |    **13,0 / 81,0** |   4.000 / 4.000 |     33,61 |        0% |             0 |                  – |   78,5% / 20,9% |          17,5% |        0 | 10 phòng × 50 người (`01a24502-6e2e...` → `7603...`), **giảm 44% p95 ACK** so với 1 phòng                                |
| `3-burst`      | 500 / 1 / 1             | `end`       |    558,0 / 1.190,1 |   3.987 / 4.000 |     28,28 |     2,60% |       **213** |                  – |    69,6% / 6,3% |          15,6% |        0 | `01a24506-2baf-7597-b6a2-968cc42b3911` (dồn 1,5s cuối câu; 13 câu sát vạch đóng bị chặn `round_closed`, DB=3987)         |
| `4-fixed`      | 500 / 1 / 2             | `random`    |       14,0 / 149,0 |   4.000 / 4.000 |     33,33 |        0% |            39 |                  – |   77,6% / 21,7% |          15,5% |        0 | `01a24510-3c94-7126-bcb2-37858f1c111b` (2 replica trải 2 AZ, giảm tải CPU mỗi pod từ `20,3%` → `15,5%`)                  |
| `4-autoscale`  | 500 / 1 / `hpa`         | `random`    |       15,0 / 153,0 |   4.000 / 4.000 |     32,79 |        0% |            17 |                  – |   80,3% / 19,5% |          21,1% |        0 | `01a2451a-27b9-7615-9281-9aabdd1153e3` (**HPA `2→6` lúc `+22,9s`**, **Cluster Autoscaler thêm node `Ready` lúc `+68s`**) |
| `5-duplicate`  | 100 / 1 / 1             | `immediate` |      103,0 / 273,0 |     800 / 1.600 |     12,70 |        0% |             0 |                  – |    15,8% / 2,8% |           5,2% |        0 | `01a24508-fcb9-73f1-a1bb-c9bec3562667` (`800` bản gửi trùng, `duplicate_acks=800`, RDS lưu đúng `800` đáp án)            |
| `5-replay`     | 100 / 1 / 1             | `immediate` |       89,0 / 180,0 |       800 / 800 |     12,70 |        0% |    **32.769** |                  – |    13,9% / 2,6% |           4,1% |        0 | `01a2450a-a685-73c4-974b-b4d85272d390` + reset offset Kafka phát lại `32.769` event, **Exact Match = True**              |
| `6-kill-pod`   | 100 / 1 / 2             | `random`    |        15,0 / 21,0 |       797 / 800 |      6,81 |     3,00% |             0 |        **1.424,4** |   17,9% / 21,7% |          17,4% |        0 | `01a24512-9e28-7740-80fe-9bb596bff2b4` (xóa coordinator `h2v5p` lúc `+35s`; 49 reconnect; **RDS bảo toàn 800/800**)      |
| `6-drain-node` | 100 / 1 / 2             | `random`    |        12,0 / 21,4 |       793 / 793 |      5,92 |     7,00% |             0 |       **11.057,8** |    17,9% / 3,7% |           5,7% |        0 | `01a24515-27c9-71a5-8a6a-99081a82a63a` (`kubectl drain ip-10-0-12-152` lúc `+35s`; PDB giữ ≥1 pod; 50 reconnect)         |

- **Kiểm toán toàn cục & Thu hồi tài nguyên:**
  - Truy vấn tổng kết sau toàn bộ **54 phòng** trên RDS ghi nhận **42.602 đáp án** (`5.973` dòng `results`), phân phối trên 3 partition Kafka lần lượt **`17.613` / `9.856` / `15.133`** bản tin, **`score_audit` toàn cục = `0` dòng sai lệch**.
  - Sau khi tải `4-autoscale` kết thúc, HPA tự hạ `razzia-socket` từ `6 → 2` replica và Cluster Autoscaler tự thu hồi các node Spot dư về trạng thái ổn định. Máy EC2 phát tải tạm thời `i-0fecb64a5d73c25b3` và SG `sg-09e19cae727467d43` đã được xóa sạch ngay sau khi lưu kết quả; ảnh chụp trực tiếp dashboard Grafana lưu tại `docs/assets/grafana-live-load.png`.

### E15: Đo lại failover và chụp hình cho báo cáo, 08/12/2026

- **Cấu hình:** EKS Sydney, 2 replica socket (`4wgbt` ở `ip-10-0-10-18`, `69vp6` ở `ip-10-0-10-19`, cùng AZ 2a), 50 người 1 phòng, quiz 8 câu, `random`, k6 chạy từ máy cá nhân ở Việt Nam qua ALB. Timeline 2 pod + `owner_epoch` trong RDS ghi mỗi ~4–8 s: `role-d/experiments/eks-failover-20261208.csv`.
- **Kết quả:** `kubectl delete pod --force` pod giữ lease ở +57,4 s (lease còn 8,2 s, epoch 1). Đến +67,8 s `69vp6` giữ lease, `owner_epoch=2`, `razzia_rooms_recovered_total=1`, kết nối 27 → 51. Pod thay thế `2zbwq` lên ở AZ 2b. 400/400 đáp án accepted, ACK p50/p95 190/234 ms, reconnect p95 5,4 s (24 lượt), `http_req_failed` 10,2% trong lúc xóa pod, `player_failures=0`. RDS 400 answer = 400 published = 400 score processed; `score_audit` phòng = 0.
- **Lambda:** upload `imports/fig6-20261208.json` 2 lần cùng ETag: lần 1 cold start 859 ms (init 467 ms), lần 2 warm 189 ms, RDS chỉ 1 dòng `quiz_imports`. Export phòng failover: 50 người, 400 đáp án, `mismatches=0`.
- **Audit toàn cục sau E15:** 43.022 answers = published = score processed = stats processed, 63 phòng, 0 sai lệch.
- **Không hợp lệ:** 200 người/4 phòng (2 lần) và 100 người/2 phòng từ máy cá nhân. 5–40% `POST /api/auth/session` lỗi `dial: i/o timeout` khi k6 mở kết nối đồng loạt, host chờ đủ `WAIT_MS=300000` rồi mới bắt đầu, đúng lúc socket k6 hết `SOCKET_MS`, chỉ 10 ACK mỗi lượt. Cả 2 IP ALB trả 200 khi kiểm tra riêng, 150 curl song song đều 200. Đo tải lớn phải dùng loadgen trong Sydney như E04–E14.
- **Chi phí (Cost Explorer, Usage, trước credit):** 20/11–07/12 tổng 105,60 USD; ~5,3 USD/ngày đến 04/12, ~14,4–14,7 USD/ngày từ 05/12 (EC2 ~4,6, CloudWatch + X-Ray ~4,5–5). Tag `RunId` chưa bật cost allocation nên không tách theo RunId được.
- **Hình:** `docs/assets/report/` (Hình 4, 6, 9, 10, 11). Grafana có thêm dashboard `razzia-fig10` dùng cho Hình 10.

## E16: Quay lại video demo sau khi sửa lỗi khôi phục phòng, 10/12/2026

- Image `0253a674564e` (Helm rev 10). Phòng 502373: 30 k6 + 1 người chơi thật. Xóa pod giữ lease khi câu 2 (90 s) còn mở 21 s và đã có 29/31 đáp án; `owner_epoch` 1 → 2.
- Đáp án theo câu: 31/31/31/31/31/31. k6: 180/180 đáp án được nhận (186 lượt gửi, 6 lượt gửi lại sau reconnect), 0/30 người lỗi, reconnect p95 1,66 s. `score_audit` 0 dòng, Kafka lag 0.
- Video: `~/Videos/razzia-demo-20261210.mp4` (9 phút 26 giây, 1920×1080). Bản 08/12 bị thay thế.
