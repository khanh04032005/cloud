# Báo cáo bổ sung: Đo ngưỡng chịu tải và giới hạn hệ thống (E15)

> **Ngày đo:** 12/12/2026, 17:12–17:42 (giờ Việt Nam)
> **Môi trường:** Amazon EKS, region `ap-southeast-2` (Sydney)
> **Dữ liệu thô và script:** [`role-d/experiments/step-20261212/`](../../role-d/experiments/step-20261212/)
> **Nhật ký thí nghiệm:** mục E15 trong [`EXPERIMENTS.md`](../../EXPERIMENTS.md)

---

## 1. Lý do đo bổ sung

Sau buổi báo cáo, giảng viên nhận xét như sau:

> *"Khi đưa vào sản phẩm thực tế: cần nâng cấp tầng dữ liệu lên đa AZ/đa bản sao, cân nhắc tách luồng broadcast phòng siêu lớn khỏi coordinator, tối ưu chi phí giám sát/quan sát và bổ sung chạy lặp đa lần để có khoảng tin cậy thống kê. Cần báo cáo rõ giới hạn tải tối đa."*

Đối chiếu nhận xét với các thí nghiệm đã có (E04–E14, ngày 05/12), nhóm thấy còn ba chỗ thiếu:

| Yêu cầu của giảng viên | Tình trạng trước buổi đo bổ sung |
|---|---|
| Báo cáo rõ giới hạn tải tối đa | Mức cao nhất đã đo là 1.000 người/phòng và hệ thống **chưa gãy**. Vì vậy chưa biết giới hạn nằm ở đâu. |
| Chạy lặp nhiều lần để có khoảng tin cậy | Mỗi cấu hình chỉ chạy **1 lần**, nên không có khoảng tin cậy. |
| Có cơ sở cho việc nâng tầng dữ liệu và tách broadcast | Chưa có số đo chỉ ra **thành phần nào gãy trước** khi vượt ngưỡng. |

Thí nghiệm E15 được thiết kế để trả lời ba câu hỏi:

1. Một phòng chịu được tối đa bao nhiêu người trước khi vượt ngưỡng thời gian thực?
2. Kết quả có lặp lại được không? Khoảng tin cậy của p95 là bao nhiêu?
3. Khi vượt ngưỡng, thành phần nào là nút thắt: pod socket, tầng phát tin (broadcast), RDS, Redis hay Kafka?

Các đề xuất còn lại (đa AZ cho tầng dữ liệu, tối ưu chi phí giám sát) là hướng phát triển. Chúng được bàn ở mục 7, kèm số đo hỗ trợ.

---

## 2. Tiêu chí ngưỡng thời gian thực

| Tiêu chí | Ngưỡng | Lý do |
|---|---|---|
| ACK p95 (từ lúc gửi đáp án tới lúc nhận phản hồi `WAIT`) | **≤ 500 ms** | Dưới khoảng nửa giây, người chơi vẫn cảm thấy phản hồi tức thì. |
| Tỉ lệ người chơi gặp lỗi (`player_failures`) | **≤ 1%** | |
| Đáp án hợp lệ bị mất | **0** | Mọi đáp án gửi trước hạn đều phải được lưu. |
| Kiểm toán `score_audit` | **0 dòng sai lệch** | Điểm phải đúng tuyệt đối. |

**Ngưỡng chịu tải** được định nghĩa là số người chơi lớn nhất mà vẫn thỏa đồng thời các tiêu chí trên.

---

## 3. Phương pháp

### 3.1 Cấu hình hệ thống lúc đo

| Thành phần | Cấu hình |
|---|---|
| EKS | Kubernetes 1.35, 2 worker node `m7i-flex.large` (2 vCPU / 8 GiB): On-Demand ở AZ 2a, Spot ở AZ 2b |
| `razzia-socket` | HPA từ 2 đến 6 replica, ngưỡng CPU 60% (tính trên request 250m); PDB `minAvailable: 1` |
| `razzia-web` | 2 replica |
| Worker | `publisher`, `score`, `stats` mỗi loại 1 replica; topic Kafka có 3 partition |
| RDS PostgreSQL 16 | `db.t4g.micro`, single-AZ |
| ElastiCache Redis 7 | `cache.t4g.micro`, 1 node |
| Kafka 3.9 KRaft | 1 broker trên EC2 `t4g.small` |
| Cluster Autoscaler | Bật. Node group Spot tối đa 3 node |

### 3.2 Máy phát tải

- 1 EC2 `c7i-flex.large` (2 vCPU / 4 GiB) đặt ở `ap-southeast-2a`, cùng Region với cụm. Nhờ vậy số đo không bị cộng thêm RTT từ Việt Nam tới Sydney (khoảng 190 ms).
- Công cụ: k6 v2.4.0 với script `role-d/load/k6/player.js`, và `role-d/load/host.mjs` đóng vai host điều khiển ván.
- Quiz 8 câu, mỗi câu 10 giây, `ANSWER_MODE=random` (người chơi trả lời rải đều trong thời gian của câu). Mỗi người chơi gửi đúng 8 đáp án.
- CPU máy phát tải được lấy mẫu **mỗi giây** từ `/proc/stat`, kèm CloudWatch chu kỳ 1 phút. Quy ước: nếu CPU máy phát tải vượt 80%, số đo phía client được coi là bị máy phát tải ảnh hưởng.

### 3.3 Hai cách đo độ trễ

| Chỉ số | Đo ở đâu | Gồm những gì |
|---|---|---|
| **ACK client** (`answer_ack_ms`, k6) | Máy phát tải | Mạng trong Region, ALB, chuyển tiếp đáp án tới coordinator, xử lý và ghi DB, phát phản hồi, **và cả thời gian chính máy phát tải xử lý tin nhắn** |
| **ACK server** (`razzia_answer_ack_seconds`, Prometheus) | Bên trong pod socket | Chỉ thời gian xử lý đáp án ở server |

Dùng cả hai cách đo để tách được phần trễ do server và phần trễ do mạng hoặc máy phát tải.

### 3.4 Quy trình

Toàn bộ chạy tự động bằng `batch.sh`. Mỗi lượt gồm các bước:

1. Host tạo phòng (1 hoặc 10 phòng) rồi chờ đủ N người.
2. k6 mở N kết nối WebSocket, chơi trọn 8 câu.
3. Song song, máy local lấy mẫu mỗi 5 giây: số replica HPA, số node, CPU từng pod (`kubectl top`), Kafka lag.
4. Sau mỗi lượt: lấy ACK phía server từ Prometheus và chạy truy vấn `score_audit` trên RDS.
5. Sau cả buổi: lấy CPU và số kết nối của RDS và Redis từ CloudWatch.

Kế hoạch đo gồm ba bước:

- **Bước A, dò ngưỡng:** tăng dần 1.000 → 1.500 → 2.000 người trong 1 phòng.
- **Bước B, lặp lại:** mỗi mức 1.000 và 1.500 người chạy đủ 3 lần.
- **Bước C, tìm nút thắt:** chạy 1.500 người chia 10 phòng, đối chiếu với tài nguyên RDS, Redis, Kafka và pod.

---

## 4. Kết quả

### 4.1 Số đo từng lượt

| Lượt | N | Phòng | Replica (lúc đầu → cao nhất) | ACK client p50 / p95 / p99 (ms) | ACK server p50 / p95 / p99 (ms) | Đáp án nhận / gửi | Lỗi | CPU máy phát tải max (1 s) | Kafka lag max | `score_audit` |
|---|---:|---:|---|---|---|---:|---:|---:|---:|---:|
| A1 | 1.000 | 1 | 2 → 2 | 46 / **346** / 444 | 8,8 / 39,7 / 77,4 | 8.000 / 8.000 | 0% | 75% | 0 | 0 |
| B1 | 1.000 | 1 | 6 → 6 | 37 / **362** / 493 | 19,2 / 48,3 / 87,9 | 8.000 / 8.000 | 0% | 77% | 60 | 0 |
| B2 | 1.000 | 1 | 4 → 3 → 4 | 40 / **655** / 2.197 | 10,3 / 734,4 / 2.205 | 8.000 / 8.011 | 0% | 84% | 21 | 0 |
| A2 | 1.500 | 1 | 2 → 4 | 201 / 736 / 984 | 20,3 / **92,6** / 208,1 | 12.000 / 12.000 | 0% | 100% | 135 | 0 |
| B3 | 1.500 | 1 | 3 → 3 | 184 / 725 / 902 | 20,2 / **86,6** / 193,3 | 12.000 / 12.000 | 0% | 100% | 94 | 0 |
| B4 | 1.500 | 1 | 3 → 3 | 177 / 657 / 915 | 19,9 / **75,3** / 135,3 | 12.000 / 12.000 | 0% | 100% | 52 | 0 |
| C1 | 1.500 | **10** | 3 → 4 | 323 / **3.563** / 4.715 | 61,7 / **4.278** / 4.985 | **11.573** / 12.251 | **26,4%** | 100% | 229 | 0 |
| A3 | 2.000 | 1 | 4 → 6 | 299 / **1.164** / 1.601 | 59,1 / **357,5** / 1.842 | 16.000 / 16.000 | 0% | 100% | 159 | 0 |

Ghi chú:
- **B2:** lúc lượt bắt đầu, HPA đang thu replica từ 4 về 3 (do lượt trước để lại). Pod bị xóa làm **246 kết nối WebSocket bị ngắt** (`close 1005`). Client tự nối lại, reconnect p95 là 3.296 ms. Có 11 đáp án được gửi lại, **không mất đáp án nào**.
- **C1:** 396 người chơi thiếu đáp án (365 người thiếu 1 câu, 31 người thiếu 2 câu), vì đáp án tới server sau khi câu đã đóng.
- Đáp án gửi lớn hơn 8 × N là các lần client gửi lại sau khi nối lại. Ràng buộc `UNIQUE (round_id, player_id)` bảo đảm mỗi người chỉ được lưu một đáp án cho mỗi câu.
- Phân vị của ACK server được nội suy từ histogram Prometheus (các mốc 50, 100, 250, 500 ms, 1 s, 2,5 s, 5 s), nên chỉ mang tính xấp xỉ.

### 4.2 Thống kê lặp lại (khoảng tin cậy 95%, phân phối t)

| Mức | Chỉ số | Các lần đo | Trung bình ± CI 95% |
|---|---|---|---|
| 1.000 người | ACK client p95 | 346 / 362 / 655 | 454,3 ± 432,2 ms (n=3) |
| 1.000 người | ACK client p95, **bỏ lần B2 bị HPA thu pod** | 346 / 362 | 354,0 ± 101,6 ms (n=2) |
| 1.000 người | ACK client p50 | 46 / 37 / 40 | 41,0 ± 11,4 ms |
| 1.500 người | ACK **server** p95 | 92,6 / 86,6 / 75,3 | **84,8 ± 21,8 ms** (n=3) |
| 1.500 người | ACK client p95 (máy phát tải quá tải) | 736 / 725 / 657 | 706,0 ± 106,3 ms |
| 1.500 người | ACK client p50 | 201 / 184 / 177 | 187,3 ± 30,7 ms |

### 4.3 Tài nguyên dùng chung (CloudWatch, giá trị lớn nhất mỗi phút)

| Lượt | RDS CPU | Kết nối RDS | Redis engine CPU | Kết nối Redis |
|---|---:|---:|---:|---:|
| 1.000 × 1 phòng (3 lần) | 22,7 – 32,3% | 27 – 34 | 1,6 – 4,0% | 11 – 19 |
| 1.500 × 1 phòng (3 lần) | 32,4 – 35,7% | 28 – 29 | 2,4 – 2,7% | 13 – 15 |
| **1.500 × 10 phòng** | **61,6%** | **53** | 2,8% | 15 |
| 2.000 × 1 phòng | 50,0% | 37 | 4,0% | 19 |

### 4.4 Hình minh họa

![Grafana: kết nối, ACK phía server, Kafka lag, CPU pod](images/grafana-step-20261212-socket-cpu-lag.png)
*Hình S1. Dashboard Grafana trong buổi step test. ACK phía server vọt lên khoảng 5 s ở lượt 1.500 người chia 10 phòng (khoảng 17:35–17:37). Kafka lag và CPU pod tăng theo từng lượt.*

![HPA và số node](images/grafana-step-20261212-hpa.png)
*Hình S2. Số replica HPA của `razzia-socket` và số node EKS. HPA tăng 2→4→6 rồi thu 6→4→3 trong khoảng 17:24–17:27, đúng lúc lượt B2 bị ngắt 246 kết nối. Số node giữ nguyên 2, Cluster Autoscaler không cần thêm máy.*

![Kafka và stats worker](images/grafana-step-20261212-kafka-role-d.png)
*Hình S3. Dashboard "Razzia — đo tải vai D". Kafka lag lên tối đa khoảng 400 rồi về 0 sau mỗi lượt; tốc độ tính điểm bám sát tốc độ outbox.*

![RDS và Redis](images/cloudwatch-step-20261212-rds-redis.png)
*Hình S4. CPU và số kết nối của RDS so với Redis (dữ liệu Amazon CloudWatch `GetMetricData`, chu kỳ 60 s, giá trị lớn nhất; biểu đồ do nhóm vẽ lại từ số liệu gốc). Ở lượt 10 phòng (nền đỏ), kết nối RDS tăng lên 53 và CPU lên 61,6%. Redis CPU luôn dưới 5%.*

---

## 5. Phân tích

### 5.1 Giới hạn tải tối đa của một phòng

- **1.000 người: đạt ngưỡng** ở hai trên ba lần (p95 client 346 và 362 ms, 0% lỗi, đủ 8.000 đáp án). Lần còn lại (B2) vượt ngưỡng vì HPA thu pod giữa ván, xem mục 5.3, không phải do hết sức chứa.
- **1.500 người: vượt ngưỡng phía client** ở cả 3 lần (p95 657–736 ms). Hệ thống vẫn không mất đáp án, 0% lỗi, kiểm toán 0 sai lệch.
- **2.000 người:** vượt ngưỡng rõ (p95 client 1.164 ms), và lúc này **chính server cũng chậm đi** (p95 server 358 ms, p99 1,8 s), dù HPA đã mở rộng tối đa 6 replica.

> **Kết luận:** với tiêu chí ACK p95 ≤ 500 ms, giới hạn tải của một phòng nằm trong khoảng **1.000 đến 1.500 người**. Giới hạn chính xác hơn cần đo thêm các bậc ở giữa (xem mục 6).

### 5.2 Độ trễ nằm ở đâu

Ở 1.500 người, server xử lý một đáp án chỉ mất p95 khoảng **85 ms**, nhưng client đo được khoảng **700 ms**. Phần chênh lệch đến từ:

1. **Phát tin hàng loạt (broadcast fan-out):** mỗi sự kiện của phòng (câu hỏi mới, kết quả, bảng xếp hạng) phải gửi tới toàn bộ người chơi. CPU máy phát tải vọt lên 100% đúng theo nhịp các đợt phát tin này. Trong cả 3 lần đo ở 1.500 người, luôn có một pod socket dùng CPU cao hơn hẳn các pod còn lại (khoảng 240–300m so với 60–150m). Nhiều khả năng đó là pod giữ lease của phòng, nhưng nhóm chưa đối chiếu trực tiếp với metric `razzia_owned_rooms`.
2. **Máy phát tải bão hòa:** từ 1.500 người trở lên, một máy 2 vCPU không xử lý kịp lượng tin nhắn nhận về. Vì vậy ACK client ở các mức này bị thổi phồng một phần.

Như vậy, khi phòng rất lớn, nút thắt là **việc phát tin cho số đông và một coordinator duy nhất cho mỗi phòng**, chưa phải phần ghi đáp án. Điều này ủng hộ đề xuất của giảng viên: tách luồng broadcast của phòng siêu lớn ra khỏi coordinator.

### 5.3 HPA thu pod giữa ván làm ngắt kết nối

Ở lượt B2, HPA đang thu replica (4 → 3) đúng lúc ván bắt đầu. Pod bị xóa mang theo các kết nối WebSocket đang mở:

- 246 kết nối bị ngắt, reconnect p95 là 3,3 s.
- ACK p95 tăng từ khoảng 350 ms lên 655 ms (client) và 734 ms (server).
- **Không mất đáp án**, nhờ Transactional Outbox và lease chuyển sang pod khác. Kiểm toán vẫn 0 sai lệch.

Điều này cho thấy HPA đo theo CPU **chưa phù hợp với kết nối giữ lâu như WebSocket**. Cần làm chậm hoặc làm mềm việc thu pod: tăng `scaleDown.stabilizationWindowSeconds`, đặt `preStop` và `terminationGracePeriodSeconds` để rút kết nối từ từ, hoặc co giãn theo số kết nối thay vì theo CPU.

### 5.4 Chia nhiều phòng: nút thắt chuyển xuống tầng dữ liệu

Ở 500 người (đo ngày 05/12), chia 10 phòng làm p95 **giảm 44%**. Nhưng ở 1.500 người, chia 10 phòng lại làm hệ thống **gãy nặng**:

- ACK p95 phía server là 4,3 s; 26,4% người chơi thiếu đáp án vì câu đóng trước khi đáp án được ghi.
- RDS: CPU **61,6%** và **53 kết nối**, gấp khoảng 2 lần lượt 1 phòng cùng số người. Redis gần như không tải (CPU < 3%).

Khi có 10 coordinator, mỗi coordinator mở transaction riêng và giữ khóa riêng trên RDS `db.t4g.micro` (2 vCPU dạng burstable, 1 GiB RAM). Số kết nối và lượng ghi đồng thời tăng gấp đôi. Vì vậy **tầng dữ liệu dùng chung là nút thắt tiếp theo** sau khi đã giải quyết được nút thắt của từng phòng.

Lưu ý: CPU RDS lấy theo chu kỳ 1 phút nên chưa thấy được các đỉnh ngắn hơn. Đây là bằng chứng có tương quan, chưa phải chứng minh nhân quả trực tiếp.

### 5.5 Tính đúng đắn khi quá tải

Ở **cả 8 lượt**, kể cả các lượt vượt ngưỡng hoặc gãy, `score_audit` đều trả về **0 dòng sai lệch**. Kafka lag luôn về 0 sau mỗi lượt. Không có lượt nào bị cộng điểm trùng hoặc mất đáp án đã được ACK. Khi quá tải, hệ thống **chậm đi chứ không sai**.

---

## 6. Hạn chế của phép đo

| Hạn chế | Ảnh hưởng | Cách khắc phục nếu đo tiếp |
|---|---|---|
| Chỉ có **1 máy phát tải 2 vCPU**. Tài khoản bị hạn mức 8 vCPU On-Demand, và SCP của tổ chức chặn tạo máy Spot trực tiếp | Từ 1.500 người, máy phát tải chạm 100% CPU theo từng đợt, ACK client bị thổi phồng | Dùng nhiều máy phát tải, hoặc k6 distributed / k6 Cloud |
| Mỗi mức chỉ lặp **3 lần**; mức 10 phòng và 2.000 người chỉ chạy 1 lần | Khoảng tin cậy rộng (±432 ms ở 1.000 người do lần B2 bất thường) | Lặp ít nhất 5 lần mỗi mức, xáo trộn thứ tự chạy |
| Chưa đo các bậc ở giữa (1.100, 1.200, 1.300, 1.400) | Giới hạn mới xác định ở dạng khoảng 1.000–1.500 | Step test mịn hơn quanh vùng ngưỡng |
| Các lượt chạy liền nhau; HPA chưa kịp trở về trạng thái ban đầu | Số replica lúc bắt đầu khác nhau giữa các lần lặp; gây ra lần B2 bất thường | Chờ HPA ổn định, hoặc cố định số replica khi đo sức chứa |
| CloudWatch RDS chu kỳ 1 phút; ACK server là phân vị nội suy từ histogram | Không thấy đỉnh ngắn; p95 server chỉ là xấp xỉ | Bật Enhanced Monitoring (1 s) và Performance Insights; thêm mốc histogram |
| Chưa đo độ trải broadcast ở mức tải cao | Bằng chứng về broadcast còn gián tiếp (CPU coordinator, CPU máy phát tải) | Bật `BCAST_LOG=1` khi đã có đủ máy phát tải |
| Đo trong cùng Region | Người chơi ở Việt Nam còn chịu thêm khoảng 190 ms RTT | Báo cáo riêng số đo end-to-end từ Việt Nam |

---

## 7. Đề xuất khi đưa vào sản phẩm thực tế

Đề xuất bám theo nhận xét của giảng viên, kèm số đo của E15:

1. **Nâng tầng dữ liệu lên đa AZ và đa bản sao.**
   - Bằng chứng: lượt 10 phòng làm CPU và kết nối RDS tăng gấp đôi; RDS hiện chỉ có 1 instance single-AZ.
   - Đề xuất: RDS Multi-AZ hoặc Aurora; **RDS Proxy** để gom kết nối từ nhiều coordinator và Lambda; read replica cho truy vấn đọc (báo cáo, bảng xếp hạng); Kafka 3 broker hoặc Amazon MSK; ElastiCache có replica.
2. **Tách luồng broadcast của phòng siêu lớn khỏi coordinator.**
   - Bằng chứng: server xử lý đáp án chỉ khoảng 85 ms ở 1.500 người nhưng ACK client khoảng 700 ms; luôn có một pod socket (nhiều khả năng là coordinator) dùng CPU cao gấp đôi các pod khác.
   - Đề xuất: coordinator chỉ quyết định trạng thái; việc phát tin tới người chơi do các pod socket đang giữ kết nối của từng người tự đảm nhận (qua Redis pub/sub), hoặc dùng dịch vụ fan-out riêng. Gộp hoặc nén bảng xếp hạng thay vì gửi toàn bộ.
3. **Điều chỉnh autoscaling cho kết nối giữ lâu.**
   - Bằng chứng: lượt B2 bị ngắt 246 kết nối khi HPA thu pod.
   - Đề xuất: tăng thời gian chờ trước khi thu pod, thêm `preStop` để rút kết nối từ từ, co giãn theo số kết nối hoặc số đáp án mỗi giây.
4. **Tối ưu chi phí giám sát.**
   - Bằng chứng: bật Container Insights làm chi phí tăng từ khoảng 5,3 lên khoảng 14 USD/ngày, phần giám sát managed tốn khoảng 5 USD/ngày, ngang tiền EC2.
   - Đề xuất: giữ Prometheus/Grafana trong cụm cho metric ứng dụng; lọc log của fluent-bit; chỉ bật Container Insights khi điều tra sự cố.
5. **Quy trình đo chuẩn:** nhiều máy phát tải, lặp ít nhất 5 lần, step test mịn quanh ngưỡng, báo cáo trung bình ± CI 95% cho từng mức.

---

## 8. Chi phí buổi đo

- Máy phát tải `c7i-flex.large` chạy khoảng 50 phút. Máy, Security Group và khóa SSH đã bị xóa ngay sau buổi đo.
- Cụm EKS vẫn chạy như trước, khoảng 0,6 USD/giờ.
- Ước tính chi phí riêng cho buổi đo: **dưới 1 USD**.

---

## 9. Tái lập thí nghiệm

Các script nằm trong `role-d/experiments/step-20261212/`:

| File | Vai trò |
|---|---|
| `run.sh` | Chạy trên máy phát tải: host mở phòng, k6 chơi, lấy mẫu CPU mỗi giây |
| `one.sh` | Chạy trên máy local: điều khiển 1 lượt, theo dõi HPA, node, CPU pod, Kafka lag, chạy `score_audit`, tổng hợp kết quả |
| `watch.sh` | Lấy mẫu trạng thái cụm mỗi 5 giây |
| `batch.sh` | Chạy liền các lượt B1, B2, B3, B4, C1, A3 |
| `srv.py` | Tính ACK p50/p95/p99 phía server từ histogram Prometheus |
| `*.k6.json`, `*.watch.csv`, `*.cpu.csv`, `*.host.log`, `*.audit` | Dữ liệu thô của từng lượt |
