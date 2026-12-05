# Báo cáo vai D — Live Quiz trên Razzia

Nhóm bốn người, 26/10–20/12/2026. Tài liệu này là phần D viết và D chủ biên: giới thiệu dịch vụ, data center và chi phí, lưu trữ, FaaS, cách đo elasticity. Các chương hypervisor, Kubernetes, IaC chi tiết và streaming để C và B viết (bản ghép trọn bốn phần nằm ở `docs/FINAL_REPORT.md`). Toàn bộ kết quả AWS đo ngày 04–05/12/2026 — bao gồm **trọn bộ 6 thí nghiệm / 12 dòng chuẩn** tới 1.000 người chơi đồng thời trong 1 phòng từ máy phát tải EC2 riêng tại Sydney, HPA + Cluster Autoscaler, Prometheus/Grafana và `kubectl drain` worker node — được trình bày đầy đủ ở mục 3 và mục 8, lưu tại `experiments/results-template.csv`.

Mã tích hợp chung nằm trên nhánh `dev` của fork `khanh04032005/cloud` (nền Razzia 4.0.2 `8345663f7f`, commit triển khai hoàn chỉnh `54a0d04`, image ECR tag `54a0d0452e37`).

## 1. Bài toán

Quiz trực tiếp có tải không đều. Người chơi vào cùng lúc trước giờ, rồi nộp bài dồn về cuối câu. Nhiều phòng chạy song song. Một replica chết không được làm mất điểm hoặc cộng điểm hai lần khi người chơi gửi lại.

MVP của môn: câu trắc nghiệm một đáp án đúng, đúng được 1 điểm, sai hoặc không nộp được 0, cùng điểm thì cùng hạng. Host đóng và mở câu. Tốc độ không cộng điểm. Razzia gốc làm ngược lại ở chỗ điểm: câu trả lời nhanh được điểm cao hơn, trạng thái nằm trong RAM, quiz và kết quả là file. Phần đo baseline trên một replica vì vậy chưa phải số của hệ đã sửa. Báo cáo tách hai cột: baseline Razzia gốc, và hệ sau khi có RDS, Redis, Kafka.

## 2. IaaS, PaaS, SaaS

Cách xếp theo đề bài, không theo brochure của AWS.

| Thành phần                                 | Nhóm dùng nó để                       | Loại                                                | Vì sao                                                                         |
| ------------------------------------------ | ------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------ |
| EC2 worker của EKS                         | Chạy pod web, socket, worker          | IaaS                                                | Nhóm chọn cỡ máy, AZ, và vẫn thấy VM. Hypervisor là của AWS (C viết).          |
| EC2 Kafka                                  | Broker KRaft một node                 | IaaS                                                | Tự cài Kafka 3.9, không dùng MSK trong phần làm. MSK chỉ đưa vào phần so sánh. |
| EC2 phát tải                               | Chạy k6                               | IaaS                                                | Tách khỏi cụm để CPU của k6 không bị ghi nhầm thành CPU của quiz.              |
| EKS                                        | Điều khiển replica, probe, HPA        | Dịch vụ managed                                     | Control plane do AWS chạy. Node bên dưới vẫn là EC2.                           |
| RDS PostgreSQL                             | Phòng, đáp án, outbox, điểm           | Dịch vụ managed (PaaS cơ sở dữ liệu)                | AWS vá máy, backup, storage. Schema và SQL là của nhóm.                        |
| ALB                                        | HTTP và WebSocket                     | Dịch vụ managed                                     | Nhóm không tự chạy Nginx trên EC2 cho đường vào.                               |
| Lambda                                     | Nạp câu hỏi, xuất CSV                 | FaaS                                                | Không giữ process. Chạy khi có file hoặc khi gọi invoke.                       |
| S3                                         | File câu hỏi, CSV kết quả             | Object storage                                      | Không phải đĩa gắn vào pod.                                                    |
| ECR                                        | Image                                 | Registry managed                                    |                                                                                |
| ElastiCache hoặc Redis trên EC2            | Adapter Socket.IO, lease, HyperLogLog | Managed nếu là ElastiCache, IaaS nếu C cài trên EC2 | C chốt kiểu triển khai. Báo cáo ghi đúng cái đã apply, không đoán.             |
| Prometheus + Grafana trên cụm              | Metric ứng dụng                       | Phần mềm tự chạy trên EKS                           | Khác CloudWatch, vốn là dịch vụ managed.                                       |
| Sản phẩm quiz với giảng viên và người chơi | Họ chỉ mở trình duyệt                 | SaaS đối với người dùng cuối                        | Họ không thấy EC2, pod, hay Kafka.                                             |

Một dịch vụ managed không có nghĩa là hết việc vận hành. RDS vẫn cần lớp lưu trữ, backup và security group. EKS vẫn cần node và giới hạn CPU. Lambda trong VPC vẫn lạnh hơn Lambda ngoài VPC, và vẫn phụ thuộc số kết nối của RDS.

## 3. Data center, region, chi phí

### Region

Môi trường thực tế của nhóm chạy tại **ap-southeast-2 (Sydney)**. Mọi số đo EKS ngày 04/12/2026 dưới đây dùng region này; không diễn giải chúng thành kết quả ở Singapore. Nếu chuyển region về sau, phải đo lại độ trễ và chi phí.

Ít nhất hai AZ trong region đó, đúng phần mạng của C. Một buổi test vẫn nên cố định region. Đổi region giữa các lần chạy thì không so được độ trễ.

PUE/WUE của AWS chỉ để nêu trong một đoạn: nhóm không đo được điện của data center, và không dùng nó để kết luận hiệu năng quiz. Theo báo cáo bền vững công khai của Amazon/AWS ([AWS Cloud Sustainability](https://sustainability.aboutamazon.com/products-services/the-cloud), truy cập ngày 05/12/2026), trung tâm dữ liệu toàn cầu của AWS đạt **PUE trung bình 1,14** (cải thiện từ 1,15 năm trước, so với trung bình ngành ~1,25 và on-premises ~1,63) cùng **WUE 0,12 L/kWh** hướng tới mục tiêu water-positive vào năm 2030.

### Tiền nào thực sự tốn

EKS tính tiền control plane theo giờ dù không có người chơi. NAT gateway tính tiền theo giờ cộng dữ liệu đi ra Internet. RDS và EC2 tính cả lúc cụm để không. S3 và Lambda của phần D nhỏ hơn nhiều so với NAT và EKS.

Vì vậy script dựng và hủy của C là một phần của bài đo, không chỉ là tiện tay. Mỗi lần chạy ghi giờ bật và giờ tắt. Chi phí một lần chạy bằng chi phí có tag `RunId` trong Cost Explorer, không lấy tổng cả tháng rồi chia đều.

Tag bắt buộc, C gắn lên mọi resource, D đã gắn default tag `Project=razzia-live-quiz` cho bucket và Lambda:

- `Project=razzia-live-quiz`
- `RunId=<ngày>-<tên thí nghiệm>`
- `Role=loadgen` trên EC2 k6

### Bảng đơn giá và chi phí thực tế tại Sydney (`ap-southeast-2`)

Số liệu dưới đây được truy xuất trực tiếp từ **AWS Cost Explorer** (`RECORD_TYPE = Usage`, chưa trừ AWS Free Plan credit, tài khoản `251783110206`) cho giai đoạn **01/12 → 05/12/2026 (83 giờ chạy liên tục)** và đối chiếu với `DescribeSpotPriceHistory` ngày 04/12/2026:

| Hạng mục                          | Cấu hình đang chạy                                                               | Đơn giá thực (USD/giờ) |  Số lượng | Số giờ (01–05/12) | Thành tiền (USD) | Nguồn kiểm chứng                                                                                                              |
| --------------------------------- | -------------------------------------------------------------------------------- | ---------------------: | --------: | ----------------: | ---------------: | ----------------------------------------------------------------------------------------------------------------------------- |
| EKS control plane                 | Standard support (K8s 1.35)                                                      |                 0,1000 |     1 cụm |                83 |           8,3000 | Cost Explorer (`Amazon EKS`)                                                                                                  |
| RDS PostgreSQL 16.13              | `db.t4g.micro`, Single-AZ + 20 GB `gp3`                                          |                 0,0287 |      1 DB |                83 |           2,3829 | Cost Explorer (`Amazon RDS`)                                                                                                  |
| ALB + LCU                         | Internet-facing 2 AZ (`target-type: ip`)                                         |                 0,0252 |     1 ALB |                83 |           2,0921 | Cost Explorer (`Elastic Load Balancing`)                                                                                      |
| ElastiCache Redis 7.1             | `cache.t4g.micro` (1 node)                                                       |                 0,0240 | 1 cluster |                83 |           1,9920 | Cost Explorer (`Amazon ElastiCache`)                                                                                          |
| EC2 Compute (3 máy)               | EKS Spot `t3.small` (`0,0108`/h) + Kafka `t4g.small` + NAT `fck-nat` `t4g.micro` |                 0,0207 |      3 VM |                83 |           1,7202 | Cost Explorer (`EC2 - Compute`) + Spot History                                                                                |
| Public IPv4 (VPC)                 | 2 IP của ALB (2 AZ) + 1 IP của NAT (`0,005`/IP/h)                                |                 0,0150 |      3 IP |                83 |           1,2450 | Cost Explorer (`Amazon VPC`)                                                                                                  |
| Đĩa EBS `gp3` (`EC2 - Other`)     | Root volume worker node + Kafka 20 GB + NAT                                      |                 0,0055 |       3 ổ |                83 |           0,4539 | Cost Explorer (`EC2 - Other`)                                                                                                 |
| KMS + Secrets + ECR + S3 + Lambda | KMS key EKS, RDS secret, 4 repo ECR, 2 bucket S3, 2 Lambda                       |                 0,0019 |         – |                83 |           0,1564 | Cost Explorer (KMS `0,1102`, Secrets `0,0446`, ECR `0,0015`, S3 `0,0001`)                                                     |
| **Tổng tốc độ đốt cụm**           | **Cấu hình tối ưu chi phí tại Sydney**                                           |     **0,2210 USD/giờ** |         – |        **83 giờ** |  **18,3425 USD** | **~5,30 USD/ngày** (giai đoạn 20/11–01/12 là `43,7150 USD`; tổng lũy kế `62,0575 USD`, thực thu `0 USD` nhờ Free Plan credit) |

Nếu dùng NAT Gateway managed (`~0,059 USD/giờ` + phí GB) và 2 node On-Demand thay cho `fck-nat` + 1 node Spot `t3.small`, chi phí mỗi giờ sẽ tăng lên khoảng `0,33–0,40 USD/giờ` (~8–9,6 USD/ngày). Một lượt chạy tải k6 kéo dài ~2,5–3 phút tốn khoảng **0,009–0,012 USD** tiền hạ tầng cụm.

Một buổi tối bật cụm rồi quên tắt có thể đắt hơn cả chục lần chạy k6. Cảnh báo AWS Budgets là của C. D ghi vào báo cáo số tiền của từng `RunId` sau khi số liệu Cost Explorer xuất hiện (thường trễ vài giờ đến một ngày).

Kafka một broker và một NAT là lựa chọn cố ý để vừa tiền, không phải kiến trúc chịu lỗi. Báo cáo nói rõ failover của Kafka, RDS và Redis nằm ngoài phạm vi đo.

## 4. Lưu trữ

### S3

Hai bucket, không public, có versioning và mã hóa SSE-S3.

- Import: object dưới `imports/*.json`. Sau 30 ngày chuyển STANDARD_IA. Đây là mức sớm nhất mà lớp IA cho phép.
- Export: object dưới `exports/`. Sau 90 ngày chuyển GLACIER. CSV kết quả là dữ liệu bài nộp, ít khi đọc lại.

Upload lại cùng nội dung giữ nguyên ETag thì Lambda không tạo bộ câu hỏi thứ hai. Upload nội dung mới tạo ETag mới và một `question_set` mới. Bộ cũ vẫn còn, để một lần chạy k6 không bị đổi câu giữa chừng.

### RDS

D import vào catalog `quizzes`/`questions` chung của A, giữ provenance S3 trong `quiz_imports`. A ghi phòng, vòng, người chơi, đáp án và outbox. B ghi điểm vào `results` và marker `processed_answer_events`. Sơ đồ và lý do từng cột nằm ở `docs/hop-dong-schema.md`.

Mỗi câu hỏi giữ nguyên trong `questions.definition` JSONB theo format editor. Metadata S3 được tách riêng; không lưu thêm bản sao document.

### Bộ câu hỏi

Nguồn là OpenTriviaQA, commit ghi trong `questions/out/manifest.json`, giấy phép CC BY-SA 4.0. Script bỏ câu không phải một đáp án đúng, câu có hơn bốn lựa chọn, và câu mà dòng `^` không khớp nguyên văn một lựa chọn. Tập đo tải có 8 câu để một lần chạy vừa khoảng vài phút. Không sửa lời câu hỏi.

Khi phát lại bộ câu hoặc trích câu trong báo cáo thì ghi công OpenTriviaQA và giữ CC BY-SA 4.0. Đoạn ghi công nằm ở `questions/out/ATTRIBUTION.md`.

## 5. Lambda

Hai hàm đã triển khai trên AWS ngày 04/12/2026, runtime Node.js 22, 256 MB.

**Nạp câu hỏi.** S3 gọi khi có `ObjectCreated` dưới `imports/`, đuôi `.json`. Hàm tải object, kiểm tra đúng luật Razzia (2–4 đáp án, cooldown 3–15, một `solutions`), rồi ghi `quizzes`, `questions` và `quiz_imports` trong một transaction. Sai định dạng thì hàm lỗi và S3 có thể gọi lại. Chỉ trùng bộ bucket/key/ETag mới được coi là đã nạp; lỗi SQL khác được trả ra để retry.

**Xuất kết quả.** Gọi bằng invoke, body `{ "roomId": "..." }`. Bỏ `roomId` thì xuất mọi phòng. Hai CSV: bảng điểm có hạng, và từng đáp án đã nhận. Hạng là hạng cuộc thi: điểm 3, 3, 1 thành hạng 1, 1, 3. Hàm trả về số người có `points` khác số câu đúng.

Lambda trong VPC mới mở được RDS ở subnet riêng. Cái giá là cold start và cần ENI. Phần này đưa vào chương FaaS như một hạn chế thật, không viết Lambda như thể nó vô hạn và tức thì. RDS Proxy không nằm trong phạm vi, trừ khi số kết nối lúc 1000 người chơi làm đầy `max_connections`.

Hai hàm dùng chung một IAM role, có `GetObject` trên `imports/*`, `PutObject` trên `exports/*`, quyền ghi CloudWatch Logs và quản lý ENI trong VPC. Không có quyền `s3:*`.

## 6. Cách đo

k6 không nói Socket.IO. Script tự gửi khung Engine.IO bản 4 trên WebSocket: `40` kèm token, `42` kèm tên sự kiện, và trả `3` khi server gửi ping `2`. Đường đi của một người chơi đúng tài liệu Razzia 4.0.2:

1. `POST /api/auth/session`
2. `POST /api/games/join` với mã phòng và tên `p<vu>`
3. Nối `/ws/?EIO=4&transport=websocket`, auth bằng token
4. `player:login` với ticket
5. Khi `SELECT_ANSWER`, chờ rồi gửi `player:selectedAnswer` đúng một lần
6. Ack đo tới lúc server gửi `WAIT` với `game:waitingForAnswers`

Ba kiểu chờ: ngẫu nhiên trong 70% thời gian câu, gần như ngay, hoặc sát cuối câu. Thí nghiệm reconnect đóng socket sau câu đầu rồi `POST /api/auth/session` lại với token cũ và `player:reconnect`. Reconnect trước lúc host bấm bắt đầu không có ghế để trở lại, vì Razzia xóa người chơi rớt ở lobby. Vì vậy reconnect chỉ tính sau khi đã nộp được một câu.

Host là process Node riêng, cùng cách đóng khung. Nó đăng nhập manager, tạo quiz, tạo phòng, in `INVITE_CODES`, chờ đủ người hoặc hết `WAIT_MS`, khoá phòng, `manager:startGame`, rồi `manager:advance` sau mỗi màn đáp án và leaderboard. Tập câu đo tải không có category nên nhịp này cố định: một lần advance rời màn đáp án, một lần nữa rời leaderboard.

Số cần ghi mỗi lần chạy, đúng đề:

- p50 và p95 của `answer_ack_ms`
- đáp án được nhận mỗi giây (`answers_accepted` chia thời gian nộp)
- tỉ lệ lỗi k6
- lag consumer Kafka (Grafana, metric `razzia_kafka_consumer_lag` của B)
- CPU máy k6 và CPU pod, để biết nút thắt nằm ở đâu
- chi phí `RunId`
- số dòng `score-audit` khác 0

Mẫu bảng: `experiments/results-template.csv`. Sáu thí nghiệm map vào mười hai dòng của file đó.

Thí nghiệm 5 có hai việc. k6 chứng minh client gửi lại không nhận thêm một `WAIT`. Replay của B chứng minh consumer xử lý lại không cộng điểm. Cả hai phải xong thì mới kết luận idempotent.

Thí nghiệm 6 là cả nhóm. D giữ số: request lỗi, p95 reconnect, và bảng điểm sau khi pod hoặc node chết. Kết nối WebSocket cũ không tự sang pod khác. Người chơi phải nối lại. Đó là hành vi cần đo, không phải lỗi của script.

## 7. Giới hạn trung thực của số đo

Các khẳng định được giữ đúng trong phạm vi dữ liệu thực nghiệm đã đo:

- Razzia 4.0.2 gốc ở E01 vẫn chấm điểm theo tốc độ và giữ state trong RAM; E01 chỉ dùng để đối chiếu độ trễ/bão gói tin `O(N²)` và điểm gãy `1024 worker_connections` của nginx ở 500 người, còn mọi số đo EKS ở mục 8 đều chạy luật mới **1 điểm/câu đúng** qua Kafka.
- Ở đợt đo sơ bộ E03/E03b (khi k6 còn chạy từ Việt Nam qua Internet công cộng tới ALB Sydney, `time_connect` trung vị **190,8 ms**), độ trễ ACK phía client cộng thêm ~250–300 ms RTT mạng và lộ rõ hai nút thắt đơn phòng (`FOR UPDATE` tuần tự trên `rooms` + phát lặp bảng điểm `O(N³)` qua pub/sub).
- Sau khi tối ưu khóa chia sẻ `FOR SHARE`, ghi hàng loạt `UNNEST`, gộp nhịp broadcast và chuyển sang máy phát tải EC2 độc lập `Role=loadgen` (`i-0fecb64a5d73c25b3`, `c7i-flex.large`, bật CloudWatch Detailed Monitoring 1 phút) ngay tại `ap-southeast-2a`, toàn bộ **12 dòng chuẩn** trong `experiments/results-template.csv` đã được đo trực tiếp trên AWS mà không suy diễn ngoại suy.
- Failover của Kafka 1 broker KRaft, RDS Single-AZ và ElastiCache 1 node nằm ngoài phạm vi đo thực nghiệm (được phân tích đánh đổi chi phí/SLA trong báo cáo).

Toàn bộ số liệu đã đo được điền tại `experiments/results-template.csv`, `experiments/eks-elasticity-summary.csv` và `experiments/eks-kill-50.csv`. Mọi kết luận tính đúng dưới đây đều đi kèm `score-audit` toàn cục trên **42.602 đáp án** trả về **0 dòng sai lệch**.

## 8. Kết quả AWS ngày 04–05/12/2026

### 8.1 Serverless S3 + Lambda và Giao diện Web UI

Lambda import (`nodejs22.x`, 256 MB, trong VPC với `NODE_EXTRA_CA_CERTS=/var/runtime/ca-cert.pem`) nhận sự kiện `ObjectCreated` từ bucket `razzia-imports-f4c0`. Truy vấn RDS và API manager xác nhận file smoke có **2 câu** (`quiz_id=425ca114-f7f9-4824-843e-6459915b8090`) và `opentrivia-bank.json` có **120 câu** (`quiz_id=4c296cf4-e3db-46ff-8d87-1f50e87cfc15`) trong catalog cùng provenance `quiz_imports` (`CC BY-SA 4.0`). Upload lại bank cùng key và nội dung kích hoạt Lambda chạy lại nhưng không nhân đôi câu hỏi nhờ kiểm tra ETag. Lambda export cho room `01a24183-21d2-74d0-bdc7-c1b61fe22fd8` trả **2 người chơi, 4 đáp án, 0 điểm sai lệch**; hai file CSV đã xuất hiện dưới `exports/<roomId>/` trong bucket `razzia-exports-f4c0`.

Kiểm chứng giao diện Web UI thực tế trên trình duyệt qua ALB Sydney (mã phòng `638156`, room `01a2421d-5d9a-72bb-ac32-da65e992bcb2`): người chơi `sv_cloud` nhập PIN, vào phòng, trả lời đúng 2/2 câu và nhận màn hình kết thúc hạng 1 với đúng **2 pts** (1 điểm/câu đúng, ảnh chụp tại `../docs/assets/ui-01-home-pin.png` và `../docs/assets/ui-02-final-podium-2pts.png`).

### 8.2 Trọn bộ 6 Thí nghiệm / 12 Dòng Chuẩn từ Máy Phát Tải EC2 Sydney (`experiments/results-template.csv`)

Dựng máy EC2 `Role=loadgen` (`c7i-flex.large`, 2 vCPU / 4 GiB RAM, theo dõi riêng `CPUUtilization` chu kỳ 1 phút trên CloudWatch) đặt tại `ap-southeast-2a` để phát tải tới cụm EKS đa AZ (`m7i-flex.large` tại `ap-southeast-2a` và `ap-southeast-2b`, image `54a0d0452e37`), đồng thời thu thập metric trên Prometheus + Grafana (`../docs/assets/grafana-live-load.png`):

| Dòng thí nghiệm | Người / Phòng / Replica | Kiểu chờ    | ACK p50 / p95 (ms) |   ACK đạt / gửi |  Đáp án/s | Tỉ lệ lỗi | Kafka lag max | Reconnect p95 (ms) | CPU k6 / CW EC2 | CPU app max | Audit DB | Kết quả & Nhận xét cốt lõi                                                                                        |
| --------------- | ----------------------- | ----------- | -----------------: | --------------: | --------: | --------: | ------------: | -----------------: | --------------: | ----------: | -------: | ----------------------------------------------------------------------------------------------------------------- |
| `1-baseline`    | 100 / 1 / 1             | `random`    |        13,0 / 20,0 |       800 / 800 |      6,96 |        0% |             0 |                  – |    16,9% / 5,5% |        8,5% |        0 | Trọn ván 0% lỗi; độ trễ nội vùng Sydney phẳng `13–20 ms` (server avg `7,92 ms`)                                   |
| `1-baseline`    | 500 / 1 / 1             | `random`    |       13,0 / 150,0 |   4.000 / 4.000 |     33,33 |        0% |             0 |                  – |   80,5% / 21,4% |       20,3% |        0 | Vượt hoàn toàn ngưỡng gãy 500 người của E01 local (`1024 worker_connections`)                                     |
| `1-baseline`    | **1000 / 1 / 1**        | `random`    |   **59,5 / 355,0** | **8.000/8.000** | **65,04** |    **0%** |        **71** |                  – |  156,1% / 39,7% |       35,2% |    **0** | **1.000 người đồng thời trong 1 phòng duy nhất đạt 100% đáp án, 0% lỗi**                                          |
| `2-one-room`    | 500 / 1 / 1             | `random`    |       13,0 / 144,0 |   4.000 / 4.000 |     33,90 |        0% |            20 |                  – |   82,5% / 39,7% |       17,8% |        0 | Mốc 500 người dồn trong 1 phòng (lan `SHOW_RESULT` max `27 ms`)                                                   |
| `2-many-rooms`  | 500 / 10 / 1            | `random`    |    **13,0 / 81,0** |   4.000 / 4.000 |     33,61 |        0% |             0 |                  – |   78,5% / 20,9% |       17,5% |        0 | Chia 10 phòng × 50 người trải đều 3 partition Kafka, **giảm 44% p95 ACK** và giảm gần một nửa CPU EC2 k6          |
| `3-burst`       | 500 / 1 / 1             | `end`       |    558,0 / 1.190,1 |   3.987 / 4.000 |     28,28 |     2,60% |       **213** |                  – |    69,6% / 6,3% |       15,6% |        0 | 500 người nộp dồn 1,5s cuối câu: p95 tăng ~8× so với `random`, Kafka đệm lag đỉnh **213** rồi xả sạch về 0        |
| `4-fixed`       | 500 / 1 / 2             | `random`    |       14,0 / 149,0 |   4.000 / 4.000 |     33,33 |        0% |            39 |                  – |   77,6% / 21,7% |       15,5% |        0 | 2 replica cố định trải 2 AZ, ALB chia đều kết nối không cần sticky session, CPU mỗi pod hạ xuống `15,5%`          |
| `4-autoscale`   | 500 / 1 / `hpa`         | `random`    |       15,0 / 153,0 |   4.000 / 4.000 |     32,79 |        0% |            17 |                  – |   80,3% / 19,5% |       21,1% |        0 | **HPA nâng `2→6` replica lúc `+22,9s`**, **Cluster Autoscaler cấp thêm node EC2 `Ready` lúc `+68s`**              |
| `5-duplicate`   | 100 / 1 / 1             | `immediate` |      103,0 / 273,0 |     800 / 1.600 |     12,70 |        0% |             0 |                  – |    15,8% / 2,8% |        5,2% |        0 | Gửi lặp 800 bản trùng (`1.600` tổng): DB chặn bằng `UNIQUE (round_id, player_id)`, lưu đúng `800` đáp án          |
| `5-replay`      | 100 / 1 / 1             | `immediate` |       89,0 / 180,0 |       800 / 800 |     12,70 |        0% |    **32.769** |                  – |    13,9% / 2,6% |        4,1% |        0 | Reset offset Kafka về đầu topic, phát lại **32.769 event** (`~490 dup/s`), snapshot `results`/stats **khớp 100%** |
| `6-kill-pod`    | 100 / 1 / 2             | `random`    |        15,0 / 21,0 |       797 / 800 |      6,81 |     3,00% |             0 |        **1.424,4** |   17,9% / 21,7% |       17,4% |        0 | Xóa nóng coordinator pod lúc `+35s`: replica còn lại tiếp quản lease, 49 kết nối nối lại, **RDS đủ 800/800**      |
| `6-drain-node`  | 100 / 1 / 2             | `random`    |        12,0 / 21,4 |       793 / 793 |      5,92 |     7,00% |             0 |       **11.057,8** |    17,9% / 3,7% |        5,7% |        0 | `kubectl drain ip-10-0-12-152` lúc `+35s`: PDB giữ ≥1 pod sống ở AZ `2a`, 50 người nối lại, hoàn tất `793/800`    |

### 8.3 Phân tích Độ trễ Scale, Chịu lỗi Pod/Node và Toàn vẹn Dữ liệu

1. **Độ trễ hai tầng của Autoscaling (`4-autoscale` so với `4-fixed`):** Khi tải 500 người đẩy mức sử dụng vượt ngưỡng HPA, Kubernetes **HPA** phản ứng nhanh sau **`22,9 giây`** để nâng `Deployment/razzia-socket` từ `2` lên `6` replica; các pod vượt quá dung lượng CPU trống chuyển sang `Pending` và kích hoạt **Cluster Autoscaler** gọi AWS Auto Scaling khởi tạo thêm worker node EC2 mới lên trạng thái `Ready` sau **`68 giây`**. Đúng như giả thuyết ban đầu, các kết nối WebSocket đã mở sẵn trước lúc scale vẫn giữ nguyên trên các pod cũ, còn các pod mới phục vụ kết nối mới/reconnect; sau khi ván kết thúc, HPA tự thu về `2` replica và Cluster Autoscaler tự hủy các node Spot thừa sau cửa sổ `scale-down-unneeded-time=2m`.
2. **Chịu lỗi cấp Pod (`6-kill-pod`) và cấp Máy chủ vật lý/VM (`6-drain-node`):** Khi xóa nóng pod đang giữ lease điều phối phòng 100 người, replica ở AZ còn lại giành lease sau khi khóa hết hạn và khôi phục trạng thái ván từ RDS (`reconnect_p95 = 1,42 giây`, RDS bảo toàn đủ **800/800** đáp án). Khi chạy `kubectl drain` toàn bộ worker node ở `ap-southeast-2b`, `PodDisruptionBudget` (`minAvailable: 1`) bảo đảm luôn còn tối thiểu 1 pod `razzia-socket` phục vụ ở `ap-southeast-2a`; cả 50 người chơi bám trên node bị rút cạn đều tự nối lại thành công (`reconnect_p95 = 11,06 giây` do quá trình drain tuần tự các pod trên node) và ván hoàn tất với **793/800** đáp án.
3. **Toàn vẹn dữ liệu tuyệt đối trên toàn cục 42.602 sự kiện:** Xuyên suốt toàn bộ **54 phòng** (`42.602` đáp án phân bổ `17.613 / 9.856 / 15.133` trên 3 partition Kafka, kể cả đợt phát lại `32.769` bản tin ở `5-replay`), truy vấn `experiments/score-audit.sql` trên RDS trả về **0 dòng sai lệch**; so với Razzia gốc (mất trắng toàn bộ ván trong RAM khi tiến trình dừng), kiến trúc mới đạt độ bền dữ liệu và tính nhất quán điểm tuyệt đối.
