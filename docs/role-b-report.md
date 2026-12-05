# Báo cáo phần B — Data streaming

## Mục tiêu và phạm vi

Phần B tiếp nhận các đáp án đã được backend xác thực, chuyển chúng qua Kafka, tính điểm và thống kê theo luồng. Backend A xác nhận câu hỏi còn mở, kiểm tra đáp án và ghi đáp án cùng outbox trong một transaction PostgreSQL. Phần B đọc outbox, gửi event Kafka rồi xử lý ở hai consumer group độc lập: `razzia-score` và `razzia-stats`.

Mỗi event mang `event_id`, `room_id`, `round_id`, `player_id`, `choice`, `is_correct`, `accepted_at`. `room_id` được dùng làm Kafka key. Topic có 3 partition để giữ thứ tự event trong từng phòng, đồng thời cho phép các phòng khác nhau xử lý song song. Số partition cũng giới hạn mức song song tối đa của mỗi consumer group ở 3 worker.

## Độ tin cậy và tính điểm

Publisher khóa các hàng outbox chưa gửi bằng `FOR UPDATE SKIP LOCKED`, gửi với `acks=all`, rồi đánh dấu `published_at`. Nếu publisher bị dừng sau khi broker nhận event nhưng trước khi PostgreSQL commit, event có thể được gửi lại. Consumer chỉ commit Kafka offset sau khi xử lý thành công; do đó hệ thống dùng ngữ nghĩa **at least once** ở đường đi này. [Tài liệu thiết kế Kafka](https://kafka.apache.org/41/design/design/) cũng nêu khả năng gửi lại khi producer không biết request trước đã thành công hay chưa.

Để không cộng điểm hai lần, score worker ghi `event_id` vào `processed_answer_events` có khóa duy nhất trong cùng transaction với cập nhật `results`. Đáp án đúng cộng 1 điểm, đáp án sai cộng 0 điểm, không xét thời gian. Stats worker dùng khóa duy nhất tương tự cho bảng `answer_rate_buckets`. Sau khi commit DB, score worker phát notification room_id qua Redis để gateway đọc results; nếu việc phát Redis lỗi, Kafka offset chưa commit nên worker thử lại mà không cộng điểm trùng.

## Thống kê luồng

Stats worker gom các đáp án theo cửa sổ một giây dựa trên `accepted_at`, lưu số event ở `answer_rate_buckets`. Redis HyperLogLog nhận `PFADD` với `player_id` và trả ước lượng số người chơi khác nhau qua `PFCOUNT`; đây là **ước lượng**, không dùng làm dữ liệu tính điểm. [Tài liệu Redis](https://redis.io/docs/latest/data-types/probabilistic/hyperloglogs/) mô tả cách dùng HyperLogLog cho đếm phần tử duy nhất.

Bloom filter trong RAM chỉ là bộ lọc nhanh: nếu event có thể đã thấy, worker hỏi PostgreSQL trước; nếu chưa thấy, worker bỏ qua truy vấn kiểm tra trước. Lệnh `INSERT ... ON CONFLICT DO NOTHING` và khóa duy nhất của PostgreSQL luôn quyết định cuối cùng, kể cả sau khi worker khởi động lại hoặc Bloom filter báo dương tính giả. Chế độ `STATS_DEDUP_MODE=db` luôn truy vấn trước để so sánh với chế độ `bloom`.

## Hạ tầng IaaS và vận hành

Theo phân công, Kafka chạy chế độ KRaft trên EC2 do C cấp máy và security group. B cấu hình broker và topic. EC2 là máy ảo do nhóm chịu trách nhiệm cài đặt, giám sát, cập nhật và khôi phục Kafka. Một broker với replication factor 1 là điểm lỗi đơn, phù hợp phạm vi thí nghiệm nhưng không có khả năng failover. [Amazon MSK](https://docs.aws.amazon.com/msk/) là lựa chọn managed để giảm công vận hành; báo cáo so sánh dịch vụ này, còn phần làm thật dùng EC2.

Theo dõi `razzia_kafka_consumer_lag`, số event đã xử lý, số event trùng, số truy vấn DB trước khi chèn và dương tính giả Bloom. Khi worker chậm, lag tăng vì offset chưa được commit; nhóm có thể tăng worker tới mức số partition, điều chỉnh batch/poll hoặc đo nút thắt ở DB/Kafka trước khi tăng partition.

## Thí nghiệm local với dịch vụ thật

Ngày 01/11/2026 (giờ Việt Nam), chạy Docker Compose với Kafka 3.9.1 KRaft, PostgreSQL 16 và Redis 7. Publisher và hai worker chạy bằng Node.js 24. Sau khi gửi ba đáp án ở `live-test`, truy vấn trả về 2 người chơi duy nhất, hai người cùng 1 điểm, và hai đáp án đến trong cùng giây được gom vào một bucket có `answer_count = 2`.

**Replay:** dừng hai worker, chạy `replay.mjs reset` để đưa offset của cả hai nhóm về đầu topic, rồi khởi động lại. `replay.mjs verify` trả thành công. Metrics ghi nhận 3 bản trùng ở score worker và 3 bản trùng ở stats worker; lag của cả hai nhóm về 0.

| Chỉ số                                       | Trước replay | Sau replay |
| -------------------------------------------- | -----------: | ---------: |
| Tổng điểm                                    |            2 |          2 |
| Tổng đáp án đã nhận                          |            3 |          3 |
| Số event trùng được chặn ở score / stats     |        0 / 0 |      3 / 3 |
| Consumer lag cuối thí nghiệm (score / stats) |        0 / 0 |      0 / 0 |

**Bloom so với DB-only:** chạy 10 event mới ở chế độ `bloom` và 10 event mới ở chế độ `db`, mỗi chế độ trong một phòng riêng. Cả hai đều ghi đủ 10 đáp án, 10 điểm và `PFCOUNT = 10`. Trên 10 event mới, chế độ Bloom thực hiện **0** truy vấn kiểm tra trùng trước khi chèn; DB-only thực hiện **10**. Không ghi nhận dương tính giả Bloom trong mẫu nhỏ này. Phép đo chỉ chứng minh số truy vấn kiểm tra trước, chưa đo thời gian xử lý hoặc hiệu năng ở tải lớn.

Trong lượt DB-only, một lần đọc `/metrics` cho thấy consumer lag 8 khi sự kiện đang được xử lý; lần đọc sau khi hoàn tất cho thấy lag 0. Đây là quan sát tức thời, chưa phải số lag cực đại. Cần đo lag cực đại, thời gian bắt kịp, CPU và độ trễ DB trên EKS trước khi kết luận về backpressure hoặc tăng số worker.

## Kiểm chứng trên AWS ngày 04–05/12/2026

Ván P1 qua ALB Sydney (`ap-southeast-2`), room `01a24183-21d2-74d0-bdc7-c1b61fe22fd8`, có 4 đáp án được lưu; cả 4 outbox đã publish, score/stats mỗi bên xử lý 4 event, điểm cuối `[2, 0]` và audit 0 sai lệch. Ván kiểm chứng giao diện Web UI qua trình duyệt (mã `638156`, room `01a2421d-5d9a-72bb-ac32-da65e992bcb2`) cũng cộng đúng `+1` điểm mỗi câu đúng và hiển thị `2 pts` ở màn hình kết thúc. Đây là nghiệm thu đường đi A → B → RDS → Redis → UI trên EKS.

Qua toàn bộ các đợt đo tải trên EKS (bao gồm trọn bộ **12 thí nghiệm chuẩn** từ 100, 500 tới **1.000 người chơi đồng thời trong 1 phòng**, so sánh 1 phòng với 10 phòng, burst cuối câu, duplicate, replay offset thực tế, kill pod và drain node trên đa AZ), tổng cộng **42.602 sự kiện** trên **54 phòng** (`5.973` bản ghi `results`) đã đi qua topic `answers` trên Kafka EC2 (`10.0.10.174:9092`) và phân phối trên cả 3 partition theo khóa `room_id`:

| Partition (`answers`) | High watermark | Offset đã commit (`razzia-score`) | Offset đã commit (`razzia-stats`) | Consumer lag cuối |
| --------------------- | -------------: | --------------------------------: | --------------------------------: | ----------------: |
| Partition 0           |         17.613 |                            17.613 |                            17.613 |                 0 |
| Partition 1           |          9.856 |                             9.856 |                             9.856 |                 0 |
| Partition 2           |         15.133 |                            15.133 |                            15.133 |                 0 |
| **Tổng cộng**         |     **42.602** |                        **42.602** |                        **42.602** |             **0** |

Kết quả quan sát chi tiết các thành phần của phần B dưới tải lớn thực tế (image `54a0d0452e37`, batch consumer `eachBatch` song song 3 partition):

- **Toàn vẹn dữ liệu tuyệt đối (`score_audit`):** Truy vấn `score_audit` toàn cục trên RDS sau toàn bộ **42.602 sự kiện** trả về **0 dòng sai lệch** (`point_delta = 0`, không thiếu `results`, không thiếu `outbox`, không sót marker `processed_answer_events`). Ở mọi kịch bản (kể cả 1.000 người/phòng, xóa nóng coordinator pod và `kubectl drain` worker node), số đáp án commit trong `answers` luôn khớp 100% với `outbox.published_at`, `score_processed` và `stats_processed`.
- **Consumer lag & Backpressure dưới tải lớn (`1-baseline` 1.000 người & `3-burst` 500 người):** Ở mức **1.000 người chơi / 1 phòng (`8.000/8.000` đáp án, `65,04` đáp án/giây)**, `razzia_kafka_consumer_lag` đạt đỉnh **71** rồi xả về **0**. Ở thí nghiệm **`3-burst` (500 người nộp dồn 1,5 giây cuối câu)**, Kafka hấp thụ xung tải với consumer lag đỉnh **213** và kéo về **0** ngay trong chu kỳ kế tiếp mà không làm mất sự kiện (`3.987` đáp án lưu DB = `3.987` outbox = `3.987` score/stats, `audit = 0`).
- **Thí nghiệm `5-replay` trực tiếp trên Kafka EC2 (`10.0.10.174:9092`):** Dừng tạm thời `razzia-score` và `razzia-stats`, reset offset của cả hai nhóm về `earliest` (phát lại toàn bộ **32.769 sự kiện** lịch sử trên 3 partition, hiển thị rõ đỉnh lag `~32,8k` và tốc độ chặn trùng `~490 duplicate/s` trên Grafana `docs/assets/grafana-live-load.png`), sau khi lag về `0` snapshot bảng `results` và `answer_rate_buckets` khớp tuyệt đối 100% (`Exact Match: True`, `audit = 0`).
- **Tumbling window 1 giây & Redis HyperLogLog (`PFCOUNT`):** Bảng `answer_rate_buckets` và metric `rate(razzia_stats_events_total[1m])` trên Grafana ghi nhận thông lượng đỉnh **~74 sự kiện/giây** trong đợt 1.000 người chơi; HyperLogLog `razzia:unique:<room_id>` ước lượng số người chơi duy nhất với sai số trong ngưỡng chuẩn 0,81% và bộ nhớ cố định ~12 KB/phòng.
- **Chịu lỗi xóa pod (`6-kill-pod`) & rút cạn node (`6-drain-node`) với 100 người chơi:** Xóa pod coordinator giữ nguyên **800/800** đáp án trong RDS (`797` ACK client, reconnect p95 `1.424,4 ms`); `kubectl drain` node `ip-10-0-12-152` di tản cả `score`/`stats`/`socket` sang node AZ còn lại và hoàn tất ván với **793/800** đáp án, `score_audit` ở cả hai thí nghiệm đều bằng **0**.
- **Giới hạn kiến trúc đã nêu rõ:** Kafka chạy 1 broker KRaft trên EC2 `t4g.small` (`replication.factor = 1`) là lựa chọn tối ưu chi phí IaaS; thiết kế đối chiếu với Amazon MSK đa AZ được trình bày tại báo cáo tổng hợp.
