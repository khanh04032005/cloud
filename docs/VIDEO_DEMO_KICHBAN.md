# Kịch bản quay video demo Razzia Cloud (bản chờ duyệt)

- **Độ dài dự kiến:** khoảng 10 phút.
- **Quay không tiếng.** Thuyết minh bằng thẻ tiêu đề và dòng chú thích. **Nên lồng tiếng sau** (mỗi thành viên nói phần của mình), vì thầy chấm cả phần trình bày.
- **Góc trên phải mỗi cảnh** có nhãn vai trò (A/B/C/D) và chương môn học tương ứng.
- **Màn hình:** 1920×1080, quay bằng `ffmpeg` (x11grab, 30 fps).
  - Bố cục chính: **trái** là Chrome (960 px), **phải** là terminal `alacritty` chữ to (960 px).
  - Một số cảnh Chrome mở toàn màn hình.
- **Ai điều khiển:** Claude.
  - Terminal chạy script `scripts/demo/video.sh`: hiện từng lệnh như đang gõ, chạy lệnh, rồi in dòng chú thích.
  - Chrome được điều khiển qua Claude in Chrome.
  - Người chơi giả là k6.
- **File ra:** `~/Videos/razzia-demo-YYYYMMDD.mp4`, kèm bản thô từng cảnh để cắt ghép lại nếu cần.

---

## Cảnh 0: Mở đầu (10 s)

Thẻ tiêu đề (ffmpeg tạo):

> **Xây dựng và triển khai hệ thống Live Quiz phân tán trên AWS (Razzia)**
> Điện toán đám mây CO3141 · Nhóm 07 · L01 · EKS Sydney `ap-southeast-2`

## Cảnh 1: Bài toán (35 s)

Thẻ chữ, 3 dòng hiện lần lượt:

1. Razzia gốc: toàn bộ trạng thái nằm trong RAM của **1 tiến trình**, tính điểm theo tốc độ, lưu file `./config`.
2. Đo E01: **500 người là sập**, nộp dồn cuối câu làm p95 lên 2,46 s.
3. Mục tiêu: nhiều replica, pod chết không mất ván, 1 điểm mỗi câu đúng, chạy trên AWS.

*(Nếu bạn gửi ảnh Hình 1 (kiến trúc) từ báo cáo, mình chèn thêm 10 s cho ảnh đó.)*

## Cảnh 2: Hạ tầng đang chạy (1 phút 20 s), terminal toàn màn hình · Vai trò C

| Lệnh | Chú thích hiện ra |
|---|---|
| `kubectl get nodes -L zone,instance-type,capacityType` | Node trên 2 AZ, có On-Demand và Spot (Kubernetes, Elasticity) |
| `kubectl -n razzia get pods -o wide` | IP pod nằm trong dải VPC 10.0.x.x nhờ AWS VPC CNI (DC networking) |
| `kubectl -n razzia get ingress,hpa,pdb` | ALB định tuyến WebSocket, HPA 2–6, PDB minAvailable 1 |
| `curl $ALB/health/ready` | 200, readiness kiểm tra Postgres và Redis |
| `aws ec2 describe-instance-types …` | Nitro/KVM, driver ENA và NVMe, t3 là burstable (Hypervisor) |
| `terraform … state list \| wc -l` và `helm list` | Hạ tầng khai báo bằng Terraform, ứng dụng triển khai bằng Helm (IaC) |

## Cảnh 3: FaaS nạp câu hỏi (1 phút 15 s), chia đôi Chrome và terminal · Vai trò D · FaaS, Storage

1. Terminal: `aws s3 cp role-d/questions/p1-smoke.json s3://razzia-imports-f4c0/imports/video-<giờ>.json`
2. Terminal: chờ khoảng 8 s, rồi `aws logs filter-log-events … REPORT`. Chú thích: *"Lambda tự chạy khi có file upload lên S3, chạy trong VPC, ghi vào RDS"*.
3. Chrome: mở `ALB/manager`, đăng nhập, **bộ đề mới hiện trong danh sách**.
   Ô mật khẩu chỉ hiện dấu chấm. Mật khẩu không hiện trong terminal và không được ghi vào script.
4. Chú thích: *"Upload lại cùng file thì không bị nhân đôi (ETag). Bucket có lifecycle STANDARD_IA và GLACIER."*

## Cảnh 4: Chơi thật và xóa pod giữa ván (3 phút), cảnh chính · Vai trò A + C · Fault tolerance

Bố cục: bên trái là 2 cửa sổ Chrome xếp chồng: trên là **màn hình host (manager)**, dưới là **1 người chơi thật** (để thầy thấy giao diện người chơi và cảnh người chơi tự nối lại). Terminal ở bên phải.
Người chơi thật do Claude bấm qua Claude in Chrome. 30 người còn lại là k6.

1. Chrome: tạo phòng từ bộ đề vừa nạp. Màn hình hiện **mã PIN**.
2. Terminal: chạy 30 người chơi giả vào đúng PIN đó:
   `INVITE_CODES=<PIN> ANSWER_MODE=random k6 run --vus 30 role-d/load/k6/player.js`
   Chrome hiện danh sách người chơi tăng dần tới 31 (30 k6 + 1 người chơi thật).
3. Chrome: bấm Start. Câu 1 chạy, rồi hiện bảng điểm. Chú thích: *"Đúng là +1, không phụ thuộc tốc độ"*.
4. **Trong lúc câu 2 đang mở** (câu 2 dài 90 s; người chơi thật **chưa bấm** câu 2 cho tới khi xóa pod xong, để câu không tự đóng sớm), terminal:
   - in `razzia_owned_rooms` của từng pod socket để chỉ ra **pod đang giữ lease**;
   - `select owner_epoch` cho kết quả **1**;
   - `kubectl delete pod <pod đó>`.

   Chú thích: *"Xóa pod đang điều phối phòng"*.
5. Terminal: `kubectl get pods`, pod mới đang được tạo. k6 in ra các lượt reconnect.
   Khoảng 15 s sau, `select owner_epoch` cho kết quả **2**. Chú thích: *"Pod còn lại giành lease (Redis TTL 9 s, fencing trên Postgres)"*.
6. Chrome: cửa sổ người chơi thật hiện "đang kết nối lại" rồi vào lại đúng câu đang chơi. Ván chạy tiếp hết các câu và hiện **bục vinh danh**.

> Rủi ro: chính trình duyệt host có thể đang nối vào pod bị xóa. Khi đó host cũng khựng vài giây rồi tự `manager:reconnect`.
> Lượt chạy thử sẽ cho biết chuyện này có xảy ra không. Nếu host không tự hồi phục, mình sẽ báo bạn chứ không cắt đoạn đó đi.

## Cảnh 5: Kafka và kiểm toán (1 phút), terminal · Vai trò B + D · Data streaming

| Lệnh | Chú thích |
|---|---|
| metrics của publisher, score, stats (lọc `outbox`, `score`, `stats`, `lag`) | Ba số khớp nhau, lag bằng 0. Outbox và Kafka cho at-least-once, consumer idempotent (Data streaming) |
| `score-audit.sql` | **0 dòng sai lệch**, kể cả sau khi vừa xóa pod |
| Đếm `answers` theo từng câu của phòng | Câu nào cũng có đáp án, kể cả câu 2 (xóa pod) và câu 3 (ngay sau đó). `score_audit` không bắt được câu bị từ chối hết, nên phải đếm riêng |
| `aws lambda invoke razzia-export-results …` cho phòng vừa chơi | `mismatches: 0`, file CSV được ghi lên S3 |

## Cảnh 6: Giám sát, co giãn và so sánh trước/sau (1 phút 30 s), Chrome toàn màn hình · Vai trò C + D · Elasticity, Monitoring

- Grafana dashboard `razzia-role-d`, khung 10 phút gần nhất: kết nối theo pod (thấy rõ cú chuyển pod), ACK p50/p95, lag, `owned_rooms` chuyển từ pod này sang pod kia.
- Thẻ chữ **so sánh Razzia gốc (E01) với bản trên EKS**:

  | | Razzia gốc (E01, local) | Razzia trên EKS |
  |---|---|---|
  | 500 người, 1 phòng | Sập (giới hạn 1024 kết nối nginx) | 4.000/4.000 đáp án, p95 150 ms |
  | 1.000 người, 1 phòng | Không chạy được | 8.000/8.000 đáp án, p95 355 ms |
  | Xóa pod giữa ván | Mất trắng ván chơi | Pod khác giành lease, 400/400 đáp án được lưu |
  | Co giãn | 1 tiến trình cố định | HPA 2→6 pod sau 22,9 s, node mới Ready sau 68 s |

  Dòng chú thích nhỏ: *"Số liệu HPA/CA và 1.000 người lấy từ các lượt đo 12 dòng trước đó (EXPERIMENTS.md), không quay trực tiếp. E01 chạy local nên hai cột chưa cùng điều kiện phần cứng."*

## Cảnh 7: Chi phí, giới hạn và kết thúc (50 s) · Vai trò D

- Ảnh Cost Explorer (`role-d-k6-cost-explorer.png`): tổng **105,60 USD** từ 20/11 đến 07/12. Cấu hình nhỏ khoảng **5,3 USD/ngày**, từ 05/12 cấu hình đầy đủ (thêm node, HPA, CA, Container Insights) khoảng **14 USD/ngày**.
- Thẻ **giới hạn** (nói thẳng, không giấu):
  - Xóa pod vẫn làm người chơi rớt kết nối khoảng 4–5 s (reconnect p95 5,4 s), chưa phải liền mạch.
  - Kafka 1 broker, RDS và Redis 1 AZ: vẫn còn điểm lỗi đơn.
  - So sánh với E01 chưa cùng phần cứng, E02 (bản gốc trên EC2) chưa chạy.
- Thẻ **kết thúc**: bảng thành viên, mỗi người một dòng: vai trò A/B/C/D, phần đã làm, % đóng góp; link repo.

---

## Bản quay 08/12 và lỗi đã sửa 10/12

- Bản `~/Videos/razzia-demo-20261208.mp4` **không dùng được**: pod bị xóa sau khi câu 2 đã đóng, và câu 3 bị đóng ngay khi mở nên mất cả 30 đáp án k6. Ngoài ra, chú thích "xóa ngay giữa câu hỏi" trong bản đó là sai.
- Nguyên nhân và cách sửa ghi ở cuối `docs/DEMO_SCRIPT.md`. Sau khi deploy image socket mới phải **quay lại**.
- Script quay (`scripts/demo/record.mjs`) đã được chỉnh: người chơi thật giữ câu 2 tới khi xóa pod xong, và cảnh 5 có thêm bảng đếm đáp án theo câu.
- Pod `razzia-demo-psql` đã bị xóa. Tạo lại bằng lệnh trong phần "Chuẩn bị" của `docs/DEMO_SCRIPT.md` trước khi chạy `record.mjs`.

## Tác động lên AWS khi quay (mỗi lượt, gồm cả lượt chạy thử)

1. Upload 1 file lên `razzia-imports-f4c0`, Lambda tạo thêm 1 bộ đề trong RDS.
2. 30 người chơi giả kết nối qua ALB.
3. Xóa 1 pod `razzia-socket`. Kubernetes tự tạo lại pod.
4. Gọi Lambda export, ghi 2 file CSV vào `razzia-exports-f4c0`.

Không thay đổi Terraform, Helm, IAM hay dữ liệu cũ.

## Trình tự làm

1. Bạn duyệt kịch bản này (sửa thời lượng, bỏ hoặc thêm cảnh).
2. Mình viết `scripts/demo/video.sh` và **chạy thử một lượt không quay**, rồi báo kết quả.
3. Bạn đóng các cửa sổ riêng tư. Trong lúc quay không chạm chuột và bàn phím.
4. Quay thật, ghép thẻ tiêu đề, xuất mp4, rồi bạn xem lại.
