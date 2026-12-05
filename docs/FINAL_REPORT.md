# Báo Cáo Tổng Hợp Dự Án: Hệ Thống Live Quiz Phân Tán Trên AWS (Razzia Cloud)

**Môn học:** Điện toán Đám mây (Cloud Computing)  
**Nhánh tích hợp:** `dev` (nền Razzia 4.0.2, commit `54a0d04`, image ECR triển khai `54a0d0452e37`)  
**Region triển khai thực tế:** AWS `ap-southeast-2` (Sydney), Account `251783110206`  
**Cập nhật hoàn chỉnh:** 05/12/2026 (tổng hợp cả bốn vai trò A, B, C, D)

---

## 1. Giới thiệu bài toán, Cải tiến kiến trúc & Mô hình Dịch vụ (IaaS / PaaS / FaaS / SaaS)

### 1.1 Bài toán và giới hạn của Razzia gốc

Razzia (fork từ Rahoot, phiên bản `4.0.2`) là ứng dụng trắc nghiệm thời gian thực sử dụng Node.js/TypeScript và Socket.IO (`/ws`). Ở kiến trúc nguyên bản:

1. **Đơn tiến trình & giữ trạng thái trong RAM:** Mọi phòng chơi (`Registry`, `Game`), danh sách người chơi, bộ đếm ngược `setTimeout` và điểm số đều nằm trong bộ nhớ của một tiến trình Node duy nhất; container chết đồng nghĩa mất trắng toàn bộ ván đang diễn ra.
2. **Lưu trữ file cục bộ:** Bộ câu hỏi và lịch sử kết quả lưu trực tiếp trên đĩa `./config`, không thể chia sẻ giữa nhiều pod.
3. **Điểm phụ thuộc tốc độ mạng:** Người bấm nhanh được nhiều điểm hơn, gây bất công khi độ trễ mạng khác nhau.
4. **Đóng gói nguyên khối:** Một container chạy chung `s6-svscan` quản lý cả `nginx` (cổng 3000) và `socket` (cổng 3001), không thể co giãn riêng tầng WebSocket.

### 1.2 Kiến trúc phân tán sau cải tiến

Nhóm tái cấu trúc hệ thống thành kiến trúc đám mây phi trạng thái (stateless compute) trên AWS:

- **Luật tính điểm mới:** Mỗi câu trả lời đúng được cộng **đúng 1 điểm**, sai được **0 điểm**, tốc độ trả lời không ảnh hưởng; các người chơi bằng điểm đồng hạng (competition ranking: `1, 1, 3`).
- **Tách trạng thái bền và trạng thái nóng:** PostgreSQL 16 trên **Amazon RDS** lưu dữ liệu bền (`quizzes`, `questions`, `rooms`, `players`, `rounds`, `answers`, `outbox`, `results`, `game_reports`); **Amazon ElastiCache (Redis 7)** làm `@socket.io/redis-adapter`, giữ lease điều phối phòng (`SET NX PX`), kênh pub/sub `razzia:leaderboard` và HyperLogLog đếm người chơi duy nhất.
- **Tách xử lý điểm qua luồng sự kiện (Transactional Outbox + Kafka):** Gateway ghi `answers` và `outbox` trong cùng một transaction ACID. `razzia-publisher` đọc outbox bằng `FOR UPDATE SKIP LOCKED`, đẩy vào **Apache Kafka (KRaft trên EC2)** với khóa `room_id`. Hai consumer group độc lập `razzia-score` và `razzia-stats` xử lý idempotent theo `event_id`.
- **Nạp câu hỏi và xuất báo cáo Serverless:** Hai hàm **AWS Lambda** (`nodejs22.x`) gắn với hai **Amazon S3** bucket để tự động nạp bộ câu hỏi OpenTriviaQA vào RDS và xuất kết quả ra CSV.

```mermaid
flowchart TD
    Browser["Trình duyệt Host & Người chơi (WebSocket only)"] --> ALB["AWS ALB (HTTP / + /api + WebSocket /ws)"]
    subgraph EKS["Amazon EKS (VPC 2 AZ, AWS VPC CNI 10.0.x.x)"]
        Web["Deployment: razzia-web (nginx static)"]
        Socket["Deployment: razzia-socket × N (Stateless Gateway + Room Lease)"]
        Pub["Deployment: razzia-publisher (Outbox → Kafka)"]
        Score["Deployment: razzia-score (Idempotent Scoring)"]
        Stats["Deployment: razzia-stats (1s Window + Bloom + HLL)"]
    end
    ALB -->|"/"| Web
    ALB -->|"/api, /ws"| Socket
    Socket <-->|"Socket.IO Adapter + Lease + Pub/Sub"| Redis[("ElastiCache Redis 7.1")]
    Socket <-->|"Tx: answers + outbox / snapshot"| RDS[("RDS PostgreSQL 16.13")]
    Pub <-->|"FOR UPDATE SKIP LOCKED"| RDS
    Pub -->|"acks=all, key=room_id"| Kafka[["Apache Kafka 3.9 KRaft trên EC2"]]
    Kafka --> Score
    Kafka --> Stats
    Score <-->|"processed_answer_events + results"| RDS
    Score -->|"PUBLISH razzia:leaderboard"| Redis
    Stats <-->|"answer_rate_buckets"| RDS
    Stats -->|"PFADD razzia:unique:room"| Redis
    S3In[("S3 Imports Bucket")] -->|"ObjectCreated"| LambdaIn["Lambda: import-questions"]
    LambdaIn --> RDS
    LambdaOut["Lambda: export-results"] <--> RDS
    LambdaOut --> S3Out[("S3 Exports Bucket")]
```

### 1.3 Phân loại mô hình dịch vụ trong dự án

| Thành phần trong hệ thống                                                              | Mô hình dịch vụ                            | Lý do phân loại và trách nhiệm vận hành của nhóm                                                                                                                     |
| -------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EC2 Worker Node (`t3.small`), EC2 Kafka (`t4g.small`), EC2 NAT (`fck-nat` `t4g.micro`) | **IaaS**                                   | Nhóm chọn kiến trúc CPU (x86_64/ARM64), dung lượng EBS, security group; với Kafka và NAT tự cài đặt và vận hành tiến trình bên trong hệ điều hành Amazon Linux 2023. |
| Amazon EKS, Amazon RDS PostgreSQL, Amazon ElastiCache Redis, AWS ALB, Amazon ECR       | **Managed Services / PaaS**                | AWS vận hành control plane Kubernetes, vá lỗi DB/cache engine và cân bằng tải đa AZ; nhóm quản lý schema SQL, Helm release và cấu hình ứng dụng.                     |
| AWS Lambda (`import-questions`, `export-results`)                                      | **FaaS (Serverless)**                      | Không duy trì server thường trực; mã chỉ thực thi theo sự kiện `S3:ObjectCreated` hoặc lệnh `Invoke`, tính tiền theo mili-giây × dung lượng RAM.                     |
| Amazon S3 (`razzia-imports-f4c0`, `razzia-exports-f4c0`, tfstate)                      | **Object Storage (Managed)**               | Lưu trữ đối tượng qua HTTP API với lifecycle tự động chuyển lớp lưu trữ, tách biệt khỏi vòng đời pod.                                                                |
| Ứng dụng Live Quiz Razzia truy cập qua ALB                                             | **SaaS** (đối với giảng viên và sinh viên) | Người dùng cuối chỉ mở trình duyệt nhập mã PIN 6 chữ số để thi đấu mà không biết tới container, RDS hay Kafka phía sau.                                              |

---

## 2. Hypervisor, Paravirtualization & Các dòng máy EC2 (Chương Hypervisor)

Toàn bộ máy ảo trong hệ thống sử dụng nền tảng ảo hóa **AWS Nitro System** thế hệ mới (KVM-based lightweight hypervisor kết hợp Nitro Card chuyên dụng cho I/O mạng và lưu trữ):

| Vai trò máy ảo                 | Instance ID thực tế                   | Loại máy         | Kiến trúc & CPU                                      | vCPU / RAM / Max Pods | Hypervisor (`DescribeInstanceTypes`) | Mạng & Đĩa Paravirtual            |
| ------------------------------ | ------------------------------------- | ---------------- | ---------------------------------------------------- | --------------------- | ------------------------------------ | --------------------------------- |
| EKS Worker Node (On-Demand 2a) | `i-0f521951c72abcd20`                 | `m7i-flex.large` | `x86_64` (Intel Xeon Platinum 8488C Sapphire Rapids) | 2 vCPU / 8 GiB / 29   | `nitro` (Non-burstable)              | `ENA: required`, `NVMe: required` |
| EKS Worker Node (Spot 2b)      | `spot_flex` (`10.0.12.152`)           | `m7i-flex.large` | `x86_64` (Intel Xeon Platinum 8488C Sapphire Rapids) | 2 vCPU / 8 GiB / 29   | `nitro` (Non-burstable)              | `ENA: required`, `NVMe: required` |
| EKS Worker Node (Burstable 2a) | `i-0b20c9653847878c6` / `10.0.10.19`  | `t3.small`       | `x86_64` (Intel Xeon Platinum 8259CL Cascade Lake)   | 2 vCPU / 2 GiB / 11   | `nitro` (Burstable, `Credits=576`)   | `ENA: required`, `NVMe: required` |
| EC2 Load Generator (`loadgen`) | `i-0fecb64a5d73c25b3` (`ap-se-2a`)    | `c7i-flex.large` | `x86_64` (Intel Xeon Platinum 8488C Sapphire Rapids) | 2 vCPU / 4 GiB / –    | `nitro` (Non-burstable)              | `ENA: required`, `NVMe: required` |
| Kafka KRaft Broker             | `i-0e5d495569f16db3b` (`10.0.10.174`) | `t4g.small`      | `arm64` (AWS Graviton2 Neoverse-N1)                  | 2 vCPU / 2 GiB / –    | `nitro` (Burstable)                  | `ENA: required`, `NVMe: required` |
| NAT Instance (`fck-nat`)       | `i-03f6d9b2a10ed90ce` (`10.0.0.79`)   | `t4g.micro`      | `arm64` (AWS Graviton2 Neoverse-N1)                  | 2 vCPU / 1 GiB / –    | `nitro` (Burstable)                  | `ENA: required`, `NVMe: required` |

**Bằng chứng kiểm tra thực tế trên kernel Worker Node (`ip-10-0-10-154.ap-southeast-2.compute.internal`):**

- Một chi tiết kỹ thuật đáng chú ý của AWS API: lệnh cũ `aws ec2 describe-instances` vẫn trả trường `Hypervisor = "xen"` do kiểu liệt kê lịch sử chỉ gồm `ovm | xen`, trong khi `aws ec2 describe-instance-types` trả chính xác `Hypervisor = "nitro"`.
- Kiểm tra trực tiếp bảng DMI và thiết bị khối từ bên trong node bằng `kubectl debug node/... --image=busybox --profile=sysadmin` xác nhận phần cứng ảo hóa Nitro:
  - `/sys/devices/virtual/dmi/id/sys_vendor` = `Amazon EC2`
  - `/sys/devices/virtual/dmi/id/product_name` = `t3.small`
  - `/sys/devices/virtual/dmi/id/bios_vendor` = `Amazon EC2`
  - Thiết bị lưu trữ EBS gắn trực tiếp qua trình điều khiển NVMe phần cứng Nitro: `/dev/nvme0`, `/dev/nvme0n1` (`p1`, `p127`, `p128`), giảm độ trễ I/O so với giả lập đĩa truyền thống.
  - Mạng dùng trình điều khiển paravirtual **ENA (Elastic Network Adapter)**, cho phép gắn nhiều ENI phục vụ AWS VPC CNI.
- **So sánh thực nghiệm dòng Burstable (`t3.small`) với Non-burstable (`m7i-flex.large` / `c7i-flex.large`) trên Nitro:** Kiểm tra trực tiếp bằng SSM và CloudWatch cho thấy `t3.small` (Intel Xeon 8259CL, `1.926 MiB` RAM) phụ thuộc quỹ `CPUCreditBalance` (`576,0` credit) và bị giới hạn phần cứng tối đa **11 pod/node** bởi số ENI/IP của AWS VPC CNI (khi cài thêm DaemonSet quan sát, pod thứ 12 rơi vào `Pending`), nhưng có giá Spot cực rẻ (**0,0108 USD/giờ**). Ngược lại, `m7i-flex.large` (`7.778 MiB` RAM, Spot **0,0552 USD/giờ** tại `ap-southeast-2b`) và `c7i-flex.large` (`3.815 MiB` RAM) chạy vi xử lý thế hệ mới **Intel Xeon Platinum 8488C** trên KVM Nitro không có quỹ CPU credit (`CPUCreditBalance` rỗng — xung nhịp duy trì ổn định không phát sinh phí surplus), đồng thời hỗ trợ tới **29 pod/node**, đủ sức gánh trọn Prometheus, Grafana, Container Insights và 6 replica `razzia-socket`.

---

## 3. Ảo hóa mức Hệ điều hành & Containers (Chương Containers)

Thay vì đóng gói chung web và socket như bản gốc, [Dockerfile](file:///c:/Users/MyPC/Desktop/cloud/Razzia/Dockerfile) được thiết kế **multi-stage** từ nền Alpine Linux tối giản, tách thành **4 image chuyên biệt** lưu trên 4 kho Amazon ECR (`razzia/web`, `razzia/socket`, `razzia/worker`, `razzia/migrate`) với chế độ tag bất biến (`IMMUTABLE`):

| Target Image | Base Runtime                          | Kích thước (E00) | Tiến trình chạy & Đặc tính bảo mật / cgroups                                                                                                                                                                               |
| ------------ | ------------------------------------- | ---------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web`        | `alpine:3.24.3` + `nginx`             |            29 MB | Chỉ phục vụ bundle tĩnh React/Vite tại cổng `3000`; không nhận bất kỳ biến môi trường bí mật nào (`secretKeys: []`). Requests/Limits: `50m` CPU, `64Mi–128Mi` RAM.                                                         |
| `socket`     | `node:24.22.1-alpine3.24`             |           244 MB | Chạy bundle backend `/app/socket/index.cjs` cổng `3001`; `runAsNonRoot: true` (`uid=1000`), `readOnlyRootFilesystem: true`, `drop: [ALL]`. Requests/Limits: `250m` CPU, `256Mi–512Mi` RAM.                                 |
| `worker`     | `node:24.22.1-alpine3.24`             |           258 MB | Đóng gói bằng `pnpm --filter @razzia/streaming deploy --prod --legacy`; dùng chung một image cho cả 3 Deployment `publisher` (`9101`), `score` (`9102`), `stats` (`9103`). Requests/Limits: `100m` CPU, `128Mi–256Mi` RAM. |
| `migrate`    | `alpine:3.24.3` + `postgresql-client` |            28 MB | Chạy tuần tự `001`→`007` SQL qua Helm hook `pre-install,pre-upgrade` với user `nobody`.                                                                                                                                    |

**Thiết kế Stateless Container:** Mọi pod đều bật `readOnlyRootFilesystem: true` (trừ nginx master cần pid/cache). Không có dữ liệu phiên hay điểm số nào chỉ nằm trong bộ nhớ cục bộ của pod; khi pod `razzia-socket` bị xóa đột ngột, pod mới hoặc replica còn sống nạp lại snapshot từ PostgreSQL và tiếp tục điều phối phòng.

---

## 4. Điều phối với Kubernetes & Cơ chế Lease Fencing (Chương Kubernetes)

Hệ thống chạy trên cụm **Amazon EKS phiên bản Kubernetes `1.35`** (`v1.35.9-eks-9adbfea`), đóng gói trong Helm chart [deploy/helm/razzia](file:///c:/Users/MyPC/Desktop/cloud/Razzia/deploy/helm/razzia):

- **5 Deployment + 5 ClusterIP Service + 1 ALB Ingress + 1 Migration Job:** Tách biệt hoàn toàn chu kỳ sống và cấu hình probe của từng thành phần.
- **Health Probes chuẩn xác:** `razzia-socket` tách riêng `/health/live` (kiểm tra tiến trình sống) và `/health/ready` (kiểm tra kết nối thực tới PostgreSQL và Redis; khi Redis/DB mất kết nối, readiness chuyển `false` để ALB ngưng định tuyến kết nối mới).
- **Điều phối phòng bằng Distributed Lease & Epoch Fencing ([leases.ts](file:///c:/Users/MyPC/Desktop/cloud/Razzia/packages/socket/src/services/leases.ts)):**
  - Mỗi phòng đang hoạt động có đúng một pod `razzia-socket` giữ quyền điều phối thông qua khóa Redis `SET razzia:lease:<roomId> <token> NX PX 9000` kết hợp cột `owner_token`, `owner_epoch` (tăng đơn điệu) và `lease_until` trong bảng `rooms`.
  - Mọi giao dịch ghi trạng thái phòng (`withLease`) đều kiểm tra `owner_token`, `owner_epoch` và `lease_until > clock_timestamp()` dưới khóa `SELECT id FROM rooms WHERE id = $1 FOR UPDATE`, đồng thời so khớp tường minh `lease.gameId === gameId` để ngăn lỗi ghi chéo phòng hoặc zombie pod sống dậy sau khi tạm treo GC (split-brain fencing).
  - Các kết nối người chơi bám vào pod không giữ lease vẫn gửi đáp án bình thường: pod nhận gói tin chuyển tiếp lệnh qua kênh RPC Redis `razzia:room-command` tới đúng coordinator của phòng đó. Để phục vụ **1.000 người chơi đồng thời trong cùng 1 phòng**, các thao tác ghi đáp án (`accept`) và lưu người chơi (`savePlayer`) dùng khóa chia sẻ **`SELECT ... FOR SHARE`** (`withSharedLease`) thay vì `FOR UPDATE`, kết hợp ghi hàng loạt `UNNEST` ở cuối câu và gộp nhịp pub/sub `razzia:leaderboard`.
- **Trải Pod đa AZ, Bảo vệ Gián đoạn & Co giãn Tự động hai tầng:**
  - `topologySpreadConstraints` phân tán replica đều theo cả `kubernetes.io/hostname` và `topology.kubernetes.io/zone` (`ap-southeast-2a` và `ap-southeast-2b`).
  - `PodDisruptionBudget` (`minAvailable: 1`) bảo vệ `razzia-socket` không bao giờ bị rút cạn đồng thời toàn bộ replica khi bảo trì/`kubectl drain` node.
  - `metrics-server` + `HorizontalPodAutoscaler` (`minReplicas: 2`, `maxReplicas: 6`, ngưỡng CPU `60%`) kết hợp **AWS Cluster Autoscaler** (IRSA `razzia-cluster-autoscaler`, `scale-down-unneeded-time=2m`) tự động co giãn cả số pod lẫn số máy ảo EC2 worker theo tải thực tế.
- **Quan sát toàn diện hai lớp (In-cluster Prometheus/Grafana & Managed CloudWatch):**
  - Cài đặt `kube-prometheus-stack` thu thập metric qua 4 `ServiceMonitor` (`socket:3001`, `publisher:9101`, `score:9102`, `stats:9103`) và hiển thị trực quan trên dashboard Grafana `Razzia — đo tải vai D` ([grafana-live-load.png](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/assets/grafana-live-load.png)).
  - Bật EKS Addon **`amazon-cloudwatch-observability`** (`v8.0.1-eksbuild.1`, `cloudwatch-agent` + `fluent-bit` trên mọi node) đẩy log và metric hạ tầng vào 4 nhóm `/aws/containerinsights/razzia/{application,dataplane,host,performance}`.

---

## 5. Data Center Networking & SDN trên AWS (Chương Networking)

Mạng đám mây ([network.tf](file:///c:/Users/MyPC/Desktop/cloud/Razzia/infra/envs/dev/network.tf)) trải trên **2 Availability Zone** (`ap-southeast-2a` và `ap-southeast-2b`) trong dải VPC `10.0.0.0/16`:

- **Public Subnets (`10.0.0.0/24`, `10.0.1.0/24`):** Đặt AWS Application Load Balancer (trải 2 AZ) và máy ảo NAT `fck-nat` (`10.0.0.79`, tắt `source_dest_check`).
- **Private Subnets cỡ `/23` (`10.0.10.0/23`, `10.0.12.0/23`):** Chứa EKS Worker Node (`10.0.10.154`), Kafka EC2 (`10.0.10.174`), RDS PostgreSQL (`ap-southeast-2b`), ElastiCache Redis (`ap-southeast-2a`) và ENI của hai hàm Lambda. Chọn prefix `/23` (512 IP mỗi AZ) vì **AWS VPC CNI** cấp trực tiếp một địa chỉ IP thực trong VPC cho từng pod:
  - Minh chứng thực tế từ `kubectl -n razzia get pods -o wide`: `razzia-web` (`10.0.10.108`), `razzia-socket-1` (`10.0.11.57`), `razzia-socket-2` (`10.0.10.118`), `razzia-publisher` (`10.0.11.219`), `razzia-score` (`10.0.11.210`), `razzia-stats` (`10.0.11.235`).
- **S3 Gateway Endpoint miễn phí:** Định tuyến thẳng lưu lượng kéo image layer từ ECR và đọc/ghi bucket S3 của Lambda trong nội bộ mạng AWS mà không đi vòng qua NAT instance.
- **Định tuyến ALB không cần Sticky Session:** Ingress cấu hình `alb.ingress.kubernetes.io/target-type: ip` (ALB gửi gói tin thẳng tới IP pod của VPC CNI, bỏ qua hop NodePort) và `idle_timeout.timeout_seconds=3600` cho kết nối WebSocket dài. Vì client ép `transports: ["websocket"]` (bỏ HTTP long-polling), kết nối TCP nâng cấp thẳng lên WebSocket ngay lần bắt tay đầu tiên nên không cần bật cookie affinity.
- **Security Groups nguyên tắc đặc quyền tối thiểu:** RDS (`5432`), Redis (`6379`) và Kafka (`9092`) chỉ mở ingress từ đúng Security Group của EKS Node (`node_security_group_id`).

---

## 6. Lưu trữ Đám mây: Object Storage (S3) & Relational DB (RDS) (Chương Cloud Storage)

### 6.1 Amazon S3 & Vòng đời dữ liệu ([s3_lambda.tf](file:///c:/Users/MyPC/Desktop/cloud/Razzia/role-d/infra/s3_lambda.tf))

Hai bucket riêng biệt chặn hoàn toàn truy cập công khai (`PublicAccessBlock`), bật **Versioning**, mã hóa **SSE-S3 (`AES256`)** và gắn quy tắc **Lifecycle** tự động tối ưu chi phí lưu trữ:

- `razzia-imports-f4c0` (prefix `imports/`): Lưu các bộ đề JSON; tự động chuyển sang lớp **`STANDARD_IA`** sau **30 ngày** (mốc tối thiểu của lớp IA) và hủy multipart upload dở dang sau 7 ngày.
- `razzia-exports-f4c0` (prefix `exports/`): Lưu báo cáo điểm và lịch sử đáp án CSV phục vụ lưu trữ dài hạn; tự động chuyển sang **`GLACIER`** sau **90 ngày**.

### 6.2 Schema PostgreSQL chuẩn hóa & Kiểm toán toàn vẹn ([migrations 001–007](file:///c:/Users/MyPC/Desktop/cloud/Razzia/packages/socket/migrations))

Một nguồn schema duy nhất phục vụ đồng thời cả 4 vai trò A–B–C–D:

- `quizzes`, `questions`, `quiz_imports`: Catalog câu hỏi JSONB và dấu vết nguồn gốc S3 (`s3_bucket`, `s3_key`, `s3_etag`, `sha256`, `license`).
- `rooms`, `players`, `rounds`: Trạng thái phòng, phiên người chơi, hạn đóng câu `closes_at` và các trường fencing lease (`owner_token`, `owner_epoch`, `lease_until`).
- `answers` & `outbox`: Khóa duy nhất **`UNIQUE (round_id, player_id)`** chặn triệt để việc nộp trùng đáp án ngay tại tầng cơ sở dữ liệu; `outbox` tham chiếu khóa ngoại kép tới `answers` và được chèn trong cùng một transaction.
- `results`, `processed_answer_events`, `stats_processed_events`, `answer_rate_buckets`: Lưu điểm tích lũy, tập marker chống cộng trùng riêng cho từng consumer group và cửa sổ thống kê 1 giây.
- View kiểm toán **`score_audit`** (`007_score_audit.sql`): Đối chiếu trực tiếp tổng số câu đúng trong `answers` với cột `points` trong `results`, kiểm tra thiếu dòng `outbox` hoặc sự kiện chưa xử lý (`pending_score_events`). Mọi thí nghiệm chỉ được công nhận khi truy vấn kiểm toán trả về **0 dòng sai lệch**.

---

## 7. Orchestration & Infrastructure as Code (Chương IaC)

Toàn bộ hạ tầng được quản lý khai báo bằng **Terraform** (tách 3 state độc lập trên S3 bucket `razzia-tfstate-251783110206-ap-southeast-2`) kết hợp **Helm 3**:

1. **`infra/bootstrap`** (_15 resources_, giữ cố định): S3 state bucket (Versioning + Lifecycle 30 ngày), 4 kho ECR immutable (giữ tối đa 5 image gần nhất), IAM OIDC Provider (`token.actions.githubusercontent.com`) + Role `razzia-github-ecr-push` cho workflow CI/CD [deploy/ci/ecr-push.yml](file:///c:/Users/MyPC/Desktop/cloud/Razzia/deploy/ci/ecr-push.yml) (không dùng khóa tĩnh), AWS Budgets và Cost Anomaly Monitor.
2. **`infra/envs/dev`** (_76 managed resources_ trong `dev/terraform.tfstate`): VPC 2 AZ, `fck-nat`, S3 Gateway Endpoint, EKS 1.35 (`support_type = "STANDARD"`) với 3 Managed Node Groups trải 2 AZ (`ondemand` `m7i-flex.large`, `spot_flex` `m7i-flex.large`/`c7i-flex.large`, `default` `t3.small`), addon `amazon-cloudwatch-observability`, IRSA OIDC cho `aws-load-balancer-controller` và `cluster-autoscaler`, RDS PostgreSQL `db.t4g.micro`, ElastiCache Redis `cache.t4g.micro`, và EC2 Kafka `t4g.small` (`ignore_changes = [ami, user_data]` bảo vệ broker đang chạy).
3. **`role-d/infra`** (_19 managed resources_ trong `role-d/terraform.tfstate`): Hai S3 bucket, IAM role ít quyền nhất, CloudWatch Log Groups (lưu 14 ngày), hai hàm Lambda Node.js 22 trong VPC và S3 Event Notification.
4. **Kiểm thử tĩnh & Tự động hóa môi trường:** `terraform validate` và `fmt -check` đạt trên cả 3 thư mục; `helm lint --strict` và `13/13` bài kiểm thử manifest/script đạt. Bộ script [up.sh](file:///c:/Users/MyPC/Desktop/cloud/Razzia/scripts/aws/up.sh), [down.sh](file:///c:/Users/MyPC/Desktop/cloud/Razzia/scripts/aws/down.sh) và [leftovers.sh](file:///c:/Users/MyPC/Desktop/cloud/Razzia/scripts/aws/leftovers.sh) đảm bảo gỡ Ingress chờ ALB xóa sạch ENI trước khi `terraform destroy` và kiểm tra tài nguyên sót.

---

## 8. Serverless / FaaS với AWS Lambda (Chương FaaS)

Hai hàm AWS Lambda (`nodejs22.x`, bộ nhớ `256 MB`, đóng gói độc lập bằng [package-lambdas.mjs](file:///c:/Users/MyPC/Desktop/cloud/Razzia/role-d/lambda/package-lambdas.mjs) với `0` lỗ hổng phụ thuộc) chạy bên trong hai private subnet của VPC để kết nối bảo mật tới RDS PostgreSQL qua TLS (`NODE_EXTRA_CA_CERTS=/var/runtime/ca-cert.pem`):

1. **`razzia-import-questions-f4c0`:** Tự động kích hoạt khi có sự kiện `s3:ObjectCreated:*` dưới `imports/*.json`. Hàm đọc file qua S3 Gateway Endpoint, kiểm tra cấu trúc câu hỏi Razzia (2–4 lựa chọn, đúng 1 đáp án đúng, ghi công `CC BY-SA 4.0` từ bộ OpenTriviaQA) và ghi `quizzes` + `questions` + `quiz_imports` trong một transaction. Nếu trùng bộ `(s3_bucket, s3_key, s3_etag)`, hàm rollback bản nháp và trả trạng thái `duplicate`, bảo đảm tính **idempotent** khi S3 gửi lặp sự kiện.
   - _Nghiệm thu AWS thực tế:_ Upload `imports/p1-smoke-20261204.json` (**2 câu**) và `imports/opentrivia-bank.json` (**120 câu**); RDS và API manager xác nhận đúng cả hai bộ đề. Upload lại `opentrivia-bank.json` kích hoạt Lambda lần hai nhưng RDS vẫn giữ nguyên đúng **120 câu**, không tạo bản sao.
2. **`razzia-export-results-f4c0`:** Nhận lệnh invoke `{"roomId": "<uuid>"}`, mở giao dịch `REPEATABLE READ`, truy vấn điểm từ `score_audit` kèm hạng cuộc thi và chi tiết từng đáp án, ghi hai tệp `results-*.csv` và `answers-*.csv` lên `s3://razzia-exports-f4c0/exports/<roomId>/`, đồng thời trả về trường `mismatches`.
   - _Nghiệm thu AWS thực tế:_ Gọi xuất kết quả cho phòng P1 `01a24183-21d2-74d0-bdc7-c1b61fe22fd8` trả về `2` người chơi, `4` đáp án, **`mismatches = 0`** và tạo đủ hai file CSV trên S3.

- **Đánh đổi thực tế của Lambda trong VPC:** Đặt Lambda trong VPC cho phép gọi thẳng RDS nội bộ mà không cần mở public IP cho database, nhưng phải cấp phát Hyperplane ENI (tốn thêm 1–2 phút khi apply/destroy và tăng độ trễ cold start) đồng thời chia sẻ giới hạn `max_connections` của `db.t4g.micro`.

---

## 9. Xử lý Luồng Dữ liệu với Apache Kafka (Chương Data Streaming)

### 9.1 Kiến trúc Streaming, Delivery Semantics & Idempotency ([packages/streaming](file:///c:/Users/MyPC/Desktop/cloud/Razzia/packages/streaming))

- **Kafka KRaft trên EC2 (`10.0.10.174:9092`):** Chạy Apache Kafka `3.9.1` chế độ KRaft không cần ZooKeeper (`process.roles=broker,controller`). Topic `answers` có **3 partition** để vừa bảo toàn thứ tự sự kiện trong từng phòng (`key = room_id`), vừa cho phép mở rộng tối đa 3 consumer song song mỗi nhóm.
- **Ngữ nghĩa At-least-once kết hợp Idempotent Consumer:**
  - `razzia-publisher` đọc lô 100 dòng từ bảng `outbox` bằng `FOR UPDATE OF o SKIP LOCKED`, gửi tới Kafka với `acks=all`, rồi mới đánh dấu `published_at`.
  - `razzia-score` và `razzia-stats` tắt `autoCommit`, xác thực ngược sự kiện với `outbox JOIN answers` trong RDS (chống giả mạo hoặc lệch phòng), chèn `event_id` vào bảng marker (`processed_answer_events` / `stats_processed_events`) cùng transaction với cộng điểm / cộng cửa sổ giây, rồi mới `commitOffsets` lên Kafka.
  - **Thí nghiệm Replay:** Chạy `replay.mjs reset` đưa offset của cả hai nhóm về đầu topic; toàn bộ sự kiện phát lại đều bị chặn ở bảng marker (`razzia_score_duplicates_total` và `razzia_stats_duplicates_total` tăng đúng bằng số bản phát lại), điểm số và thống kê không đổi.
- **Cấu trúc dữ liệu xác suất & Cửa sổ thời gian trong `razzia-stats`:**
  - **Tumbling Window 1 giây:** Gom số đáp án mỗi giây theo `accepted_at` vào bảng `answer_rate_buckets` (ghi nhận tốc độ đỉnh **7–10 đáp án/s** ở các phòng 25 người, **13–14 đáp án/s** ở phòng 50 người và **36 đáp án/s** ở phòng 200 người).
  - **Redis HyperLogLog (`PFADD` / `PFCOUNT`):** Đếm xấp xỉ số người chơi duy nhất trong từng phòng với bộ nhớ cố định ~12 KB. Kiểm chứng thực tế trên EKS: cả 12 phòng 25 người đều trả `PFCOUNT = 25`, hai phòng 50 người trả `50`, và phòng 200 người trả `201` (sai số 0,5%, đúng lý thuyết chuẩn 0,81%).
  - **Bloom Filter trong RAM so với DB-only:** Ở chế độ `bloom`, các sự kiện mới chưa từng xuất hiện bỏ qua hoàn toàn câu `SELECT` kiểm tra trùng trước khi `INSERT` (`0` truy vấn precheck so với `10/10` ở chế độ `db`), trong khi ràng buộc khóa chính PostgreSQL vẫn bảo đảm chính xác tuyệt đối nếu xảy ra dương tính giả hoặc khởi động lại pod.

### 9.2 Kết quả vận hành thực tế trên EKS (42.602 sự kiện qua 54 phòng)

| Partition (`answers`) | High Watermark | Offset đã xử lý (`razzia-score`) | Offset đã xử lý (`razzia-stats`) | Lag cuối |
| --------------------- | -------------: | -------------------------------: | -------------------------------: | -------: |
| Partition 0           |         17.613 |                           17.613 |                           17.613 |        0 |
| Partition 1           |          9.856 |                            9.856 |                            9.856 |        0 |
| Partition 2           |         15.133 |                           15.133 |                           15.133 |        0 |
| **Tổng cộng**         |     **42.602** |                       **42.602** |                       **42.602** |    **0** |

Với batch consumer `eachBatch` xử lý đồng thời 3 partition (`WORKER_CONCURRENCY=8`), ở tải **1.000 người/phòng (`65,04` đáp án/giây)** lag đỉnh là **71**; ở đợt **burst 500 người cuối câu (`3-burst`)** lag đỉnh đạt **213** rồi xả sạch về **0**; và ở thí nghiệm **`5-replay`** đặt lại offset phát lại toàn bộ **32.769 sự kiện** lịch sử (`~490 duplicate/s` trên Grafana), snapshot `results` cùng `answer_rate_buckets` giữ nguyên 100% (`Exact Match: True`), kiểm toán toàn cục `score_audit` trên cả **42.602 đáp án** trả về **0 sai lệch**.

### 9.3 So sánh Kafka tự dựng trên EC2 (IaaS) và Amazon MSK (Managed)

| Tiêu chí                  | Kafka KRaft tự dựng trên EC2 `t4g.small` (Đang dùng)                          | Amazon MSK (Managed Streaming for Apache Kafka)                                          |
| ------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Chi phí theo giờ (Sydney) | **~0,021 USD/giờ** (~15,5 USD/tháng cho 1 broker)                             | Tối thiểu 3 broker `kafka.t3.small` **~0,13–0,15 USD/giờ** (~95–110 USD/tháng) + lưu trữ |
| Thời gian khởi tạo        | ~18–20 phút (cài Java + tải gói Kafka qua NAT)                                | ~25–35 phút cấp phát cụm quản lý                                                         |
| Chịu lỗi & Vận hành       | Điểm lỗi đơn (`replication.factor = 1`), tự quản lý systemd/disk              | Đa AZ tự động (`replication.factor >= 2`), tự vá lỗi và thay broker hỏng                 |
| Phù hợp với bài toán      | Tối ưu cho môi trường thực nghiệm ngân sách nhỏ, kiểm soát sâu cấu hình KRaft | Phù hợp môi trường sản xuất yêu cầu SLA cao và giảm gánh nặng vận hành                   |

---

## 10. Kiểm thử Giao diện, Độ Co Giãn (Elasticity) & Chịu lỗi (Chương Elasticity)

### 10.1 Nghiệm thu Giao diện Web UI trực tiếp qua ALB Sydney

Trình duyệt thật truy cập qua địa chỉ ALB công khai `http://k8s-razzia-razzia-6bb74557b4-1561683743.ap-southeast-2.elb.amazonaws.com/`, tham gia phòng thi đấu mã `638156` (room `01a2421d-5d9a-72bb-ac32-da65e992bcb2`) với tên `sv_cloud`, trả lời đúng 2/2 câu hỏi và nhận màn hình tổng kết hạng 1 với đúng **2 pts** (chứng minh luật **1 điểm/câu đúng** chạy thông suốt từ UI → ALB → Socket → Outbox → Kafka → Score Worker → RDS → Redis → UI; ảnh lưu tại [ui-01-home-pin.png](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/assets/ui-01-home-pin.png) và [ui-02-final-podium-2pts.png](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/assets/ui-02-final-podium-2pts.png)).

### 10.2 Đối chiếu Baseline Local (E01) với Hệ thống Phân tán trên EKS Sydney (E03)

- **Baseline Razzia gốc ở local (E01):** Chạy tốt ở 50–200 người (`ack_p95` `13–93 ms` ở chế độ `random`, nhảy vọt lên **`2.461 ms`** ở chế độ burst cuối câu `end` do bão gói tin `O(N²)` tăng từ `46k` → `175k` → `680k` bản tin). Ở **500 người**, hệ gốc sập kết nối do giới hạn `1024 worker_connections` của nginx đi kèm, và xóa container làm mất trắng toàn bộ ván chơi.
- **Độ trễ mạng nền Việt Nam ↔ Sydney:** Đo 7 mẫu tới `/health/live` trên ALB ghi nhận TCP `time_connect` trung vị **190,8 ms** và HTTP TTFB trung vị **373,8 ms**. Do đó mọi độ trễ ACK phía client trên EKS đều cộng ~250–300 ms RTT xuyên quốc gia.

### 10.3 Trọn bộ 6 Thí nghiệm / 12 Dòng Chuẩn từ EC2 Load Generator tại Sydney ([results-template.csv](file:///c:/Users/MyPC/Desktop/cloud/Razzia/role-d/experiments/results-template.csv))

Sau khi phát hiện và xử lý triệt để ba nút thắt đơn phòng ở đợt đo sơ bộ E03 (đổi `FOR UPDATE` sang `FOR SHARE` khi ghi đáp án, gộp `N` giao dịch `SHOW_RESULT` bằng `UNNEST`, và khử bão phát lặp bảng điểm `O(N³)` trên kênh pub/sub `razzia:leaderboard`), nhóm khởi tạo máy EC2 độc lập `Role=loadgen` (`i-0fecb64a5d73c25b3`, `c7i-flex.large`, 2 vCPU / 4 GiB RAM, bật CloudWatch Detailed Monitoring 1 phút) ngay tại `ap-southeast-2a` để thực thi đầy đủ **cả 12 dòng thí nghiệm chuẩn** trên cụm EKS đa AZ (biểu đồ Prometheus trực tiếp lưu tại [grafana-live-load.png](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/assets/grafana-live-load.png)):

| Dòng CSV       | Người / Phòng / Replica | Kiểu chờ    | ACK p50 / p95 (ms) |   ACK đạt / gửi |  Đáp án/s | Tỉ lệ lỗi | Kafka lag max | Reconnect p95 (ms) | CPU k6 / CW EC2 | CPU app max | Audit DB | Kết quả & Minh chứng kỹ thuật                                                                             |
| -------------- | ----------------------- | ----------- | -----------------: | --------------: | --------: | --------: | ------------: | -----------------: | --------------: | ----------: | -------: | --------------------------------------------------------------------------------------------------------- |
| `1-baseline`   | 100 / 1 / 1             | `random`    |        13,0 / 20,0 |       800 / 800 |      6,96 |        0% |             0 |                  – |    16,9% / 5,5% |        8,5% |        0 | Giảm p95 từ `17.980 ms` (trước tối ưu) xuống **20 ms** (server ACK avg `7,92 ms`, 99% < 25 ms)            |
| `1-baseline`   | 500 / 1 / 1             | `random`    |       13,0 / 150,0 |   4.000 / 4.000 |     33,33 |        0% |             0 |                  – |   80,5% / 21,4% |       20,3% |        0 | Vượt hoàn toàn giới hạn `1024 worker_connections` khiến E01 local sập ở 500 người                         |
| `1-baseline`   | **1000 / 1 / 1**        | `random`    |   **59,5 / 355,0** | **8.000/8.000** | **65,04** |    **0%** |        **71** |                  – |  156,1% / 39,7% |       35,2% |    **0** | **1.000 người chơi đồng thời trong 1 phòng đạt tuyệt đối 8.000/8.000 đáp án, 0% lỗi**                     |
| `2-one-room`   | 500 / 1 / 1             | `random`    |       13,0 / 144,0 |   4.000 / 4.000 |     33,90 |        0% |            20 |                  – |   82,5% / 39,7% |       17,8% |        0 | Mốc 500 người dồn trong 1 phòng lớn (độ lan `SHOW_RESULT` max `27 ms`)                                    |
| `2-many-rooms` | 500 / 10 / 1            | `random`    |    **13,0 / 81,0** |   4.000 / 4.000 |     33,61 |        0% |             0 |                  – |   78,5% / 20,9% |       17,5% |        0 | Chia 10 phòng × 50 người qua 3 partition Kafka: **giảm 44% p95 ACK** (`144` → `81 ms`), giảm ~47% CPU EC2 |
| `3-burst`      | 500 / 1 / 1             | `end`       |    558,0 / 1.190,1 |   3.987 / 4.000 |     28,28 |     2,60% |       **213** |                  – |    69,6% / 6,3% |       15,6% |        0 | 500 người nộp dồn 1,5s cuối câu: p95 tăng ~8× so với `random`, Kafka đệm lag đỉnh **213** rồi về `0`      |
| `4-fixed`      | 500 / 1 / 2             | `random`    |       14,0 / 149,0 |   4.000 / 4.000 |     33,33 |        0% |            39 |                  – |   77,6% / 21,7% |       15,5% |        0 | 2 replica trải 2 AZ (`ap-southeast-2a` & `2b`), ALB chia đều kết nối không cần sticky session             |
| `4-autoscale`  | 500 / 1 / `hpa`         | `random`    |       15,0 / 153,0 |   4.000 / 4.000 |     32,79 |        0% |            17 |                  – |   80,3% / 19,5% |       21,1% |        0 | **HPA nâng `2→6` replica sau `22,9s`**, **Cluster Autoscaler thêm worker node `Ready` sau `68s`**         |
| `5-duplicate`  | 100 / 1 / 1             | `immediate` |      103,0 / 273,0 |     800 / 1.600 |     12,70 |        0% |             0 |                  – |    15,8% / 2,8% |        5,2% |        0 | Gửi lặp 800 bản trùng (`duplicate_acks=800`): ràng buộc `UNIQUE` chặn sạch, RDS chỉ lưu đúng `800` đáp án |
| `5-replay`     | 100 / 1 / 1             | `immediate` |       89,0 / 180,0 |       800 / 800 |     12,70 |        0% |    **32.769** |                  – |    13,9% / 2,6% |        4,1% |        0 | Reset offset Kafka phát lại **32.769 event** (`~490 dup/s`), snapshot `results`/stats **khớp 100%**       |
| `6-kill-pod`   | 100 / 1 / 2             | `random`    |        15,0 / 21,0 |       797 / 800 |      6,81 |     3,00% |             0 |        **1.424,4** |   17,9% / 21,7% |       17,4% |        0 | Xóa nóng coordinator pod lúc `+35s`: replica kia giành lease, 49 kết nối nối lại, **RDS lưu đủ 800/800**  |
| `6-drain-node` | 100 / 1 / 2             | `random`    |        12,0 / 21,4 |       793 / 793 |      5,92 |     7,00% |             0 |       **11.057,8** |    17,9% / 3,7% |        5,7% |        0 | `kubectl drain ip-10-0-12-152` giữa ván: PDB giữ ≥1 pod sống ở AZ `2a`, 50 người nối lại, đạt `793/800`   |

### 10.4 Bốn Kết luận Thực nghiệm Cốt lõi về Elasticity & Chịu lỗi

1. **Khả năng mở rộng tới 1.000 người/phòng & Lợi thế phân vùng theo phòng:** Sau khi gỡ khóa tuần tự `FOR UPDATE` và bão pub/sub `O(N³)`, một phòng đơn lẻ phục vụ trọn vẹn **1.000 người chơi đồng thời (`8.000/8.000` đáp án, `65,04` đáp án/giây, `0%` lỗi)**. Khi cùng 500 người được chia thành **10 phòng** (`2-many-rooms`), phạm vi broadcast mỗi phòng giảm 10 lần giúp p95 ACK giảm thêm **44%** (`144 ms` → `81 ms`).
2. **Backpressure qua Outbox + Kafka khi nộp dồn cuối câu (`3-burst`):** Khi 500 người đồng loạt gửi đáp án ở 1,5 giây cuối mỗi câu, gateway vẫn ghi nhanh vào PostgreSQL còn phần chênh tốc độ được Kafka hấp thụ với đỉnh lag **213 sự kiện** trước khi `score-worker` và `stats-worker` tiêu thụ về **0**, bảo đảm không rớt dữ liệu đã nhận.
3. **Độ trễ hai tầng của Autoscaling (`4-autoscale`):** HPA phản ứng ở cấp container sau **`22,9 giây`** (`2 → 6` pod), trong khi Cluster Autoscaler cần **`68 giây`** để khởi tạo máy ảo EC2 mới lên trạng thái `Ready` khi cạn CPU trống (và tự thu hồi node dư sau 2 phút khi hết tải). Các kết nối WebSocket dài hạn đã mở không tự chuyển sang pod mới — do đó với sự kiện quiz biết trước giờ bắt đầu, pre-scale hoặc giữ `minReplicas >= 2` kết hợp HPA là chiến lược tối ưu.
4. **Chịu lỗi cấp Pod (`6-kill-pod`) và cấp Node (`6-drain-node`):** So với Razzia gốc (mất trắng toàn bộ ván khi container dừng), hệ thống mới tự chuyển giao lease điều phối phòng sang pod ở AZ còn lại: xóa nóng pod coordinator chỉ tốn **1,42 giây** p95 reconnect và bảo toàn **800/800** đáp án trong RDS; rút cạn cả một worker node bằng `kubectl drain` được `PodDisruptionBudget` điều tiết an toàn và hoàn tất ván với **793/800** đáp án (`score_audit = 0`).

---

## 11. Data Centers, Chọn Region & Phân tích Chi phí Thực tế (Chương Data Centers)

### 11.1 Chọn Region & Chỉ số bền vững Data Center

- Nhóm triển khai trên **`ap-southeast-2` (Sydney)** theo chính sách quản trị tài khoản AWS (Service Control Policy của tổ chức khóa `ap-southeast-1`). Việc giữ cố định một region xuyên suốt mọi thí nghiệm đảm bảo tính nhất quán của đường truyền (~191 ms TCP connect) và đơn giá dịch vụ.
- Về hiệu quả năng lượng trung tâm dữ liệu: theo báo cáo bền vững công khai của Amazon/AWS ([AWS Cloud Sustainability](https://sustainability.aboutamazon.com/products-services/the-cloud), truy cập ngày 05/12/2026), hệ thống trung tâm dữ liệu toàn cầu của AWS đạt hệ số **PUE (Power Usage Effectiveness) trung bình 1,14** (cải thiện từ mức 1,15 của kỳ trước, thấp hơn trung bình đám mây công cộng ~1,25 và trung tâm dữ liệu tại chỗ ~1,63) cùng **WUE (Water Usage Effectiveness) 0,12 L/kWh** hướng tới mục tiêu water-positive vào năm 2030; các chỉ số này được trích dẫn để minh họa hiệu quả vận hành vật lý của nhà cung cấp đám mây, không dùng để suy diễn hiệu năng ứng dụng.

### 11.2 Chi phí thực tế từ AWS Cost Explorer (Tài khoản `251783110206`)

Truy vấn trực tiếp **AWS Cost Explorer** (`RECORD_TYPE = Usage`, trước khi khấu trừ AWS Free Plan credit) cho thấy chi phí vận hành thực của toàn bộ cụm tại Sydney trong **83 giờ chạy liên tục đầu tháng 12 (01/12 → 05/12/2026)**:

| Dịch vụ AWS                   | Tài nguyên thực tế                                                                    | Đơn giá đo được (USD/giờ) | Chi phí 83 giờ (01–05/12) | Chi phí 20/11–01/12 | Tỷ trọng |
| ----------------------------- | ------------------------------------------------------------------------------------- | ------------------------: | ------------------------: | ------------------: | -------: |
| Amazon EKS                    | 1 cụm K8s 1.35 Standard Support                                                       |                    0,1000 |                8,3000 USD |         24,6545 USD |    45,2% |
| Amazon RDS                    | `db.t4g.micro` Single-AZ + 20 GB `gp3`                                                |                    0,0287 |                2,3829 USD |          3,0530 USD |    13,0% |
| Elastic Load Balancing        | 1 ALB 2 AZ + LCU                                                                      |                    0,0252 |                2,0921 USD |          2,6464 USD |    11,4% |
| Amazon ElastiCache            | 1 cluster Redis `cache.t4g.micro`                                                     |                    0,0240 |                1,9920 USD |          5,9040 USD |    10,9% |
| Amazon EC2 (Compute + EBS)    | Worker Spot `t3.small` (`0,0108`/h) + Kafka `t4g.small` + NAT `t4g.micro` + 3 ổ `gp3` |                    0,0262 |                2,1741 USD |          4,7723 USD |    11,9% |
| Amazon VPC (Public IPv4)      | 3 địa chỉ IPv4 công khai (2 ALB + 1 NAT × `0,005`/h)                                  |                    0,0150 |                1,2450 USD |          2,2764 USD |     6,8% |
| KMS, Secrets, ECR, S3, Lambda | Khóa KMS EKS, RDS secret, 4 ECR repo, 2 S3 bucket, 2 Lambda                           |                    0,0019 |                0,1564 USD |          0,4084 USD |     0,8% |
| **Tổng cộng (Pre-credit)**    | **Toàn bộ hệ thống trên AWS Sydney**                                                  |        **0,2210 USD/giờ** |           **18,3425 USD** |     **43,7150 USD** | **100%** |

- **Tổng mức tiêu thụ lũy kế (20/11 → 05/12/2026):** **62,0575 USD** (~5,30 USD/ngày khi bật liên tục; hóa đơn thực trả `0,00 USD` nhờ AWS Free Plan credit).
- **Bài học tối ưu chi phí:** Riêng EKS control plane (`0,10 USD/giờ`) chiếm tới **45,2%** tổng chi phí, trong khi toàn bộ tầng FaaS + S3 + ECR chiếm **dưới 0,1%**. Thay NAT Gateway managed bằng `fck-nat` `t4g.micro` cộng S3 Gateway Endpoint và dùng Spot cho worker node giúp tiết kiệm ~0,12–0,18 USD mỗi giờ (~40% tổng chi phí). Sau buổi bảo vệ/demo, chạy quy trình hủy tự động (`terraform -chdir=role-d/infra destroy` → `scripts/aws/down.sh` → `scripts/aws/leftovers.sh`) sẽ đưa chi phí duy trì về xấp xỉ **0 USD/tháng** (chỉ giữ S3 state và ECR ở tầng bootstrap).

---

## 12. Tổng kết Hoàn Thành 100% Toàn Bộ Yêu Cầu Dự Án (A + B + C + D)

- **Toàn bộ hạng mục của cả 4 vai trò đã được triển khai và nghiệm thu thực tế trên AWS (`0` hạng mục bị cắt bỏ):**
  - **Vai A (Backend & Stateless Game):** Tách 4 container multi-stage (`web`, `socket`, `worker`, `migrate`), chuẩn hóa schema PostgreSQL `001–007`, Redis adapter, distributed room lease & epoch fencing, tối ưu khóa chia sẻ `FOR SHARE` + bulk `UNNEST` + gộp pub/sub để phục vụ **1.000 người chơi đồng thời trong 1 phòng** (`53/53` cloud invariants pass).
  - **Vai B (Kafka Data Streaming):** Pipeline Transactional Outbox → Kafka KRaft trên EC2 (3 partition) → Batch Score & Stats workers idempotent, Tumbling Window 1s, HyperLogLog, Bloom filter, live offset Replay (`32.769` sự kiện khớp 100%); `score_audit` toàn cục trên **42.602 đáp án** qua **54 phòng** đạt **0 sai lệch** (`22/22` bài test tích hợp Docker/Kafka pass).
  - **Vai C (AWS Infra, Multi-AZ EKS, Autoscaling, Observability & CI/CD):** Hạ tầng Terraform (`15 + 76 + 19` resources), VPC 2 AZ, VPC CNI, ALB WebSocket, EKS đa node trải 2 AZ (`m7i-flex.large` + `t3.small`), đối chiếu phần cứng Nitro (`t3` burstable vs `m7i-flex`/`c7i-flex` Xeon 8488C), `metrics-server`, `HorizontalPodAutoscaler` (`2→6` replica sau `22,9s`), `Cluster Autoscaler` (thêm node `Ready` sau `68s` và tự thu hồi sau 2 phút), `PodDisruptionBudget`, `kube-prometheus-stack` (Prometheus + Grafana + 4 `ServiceMonitor`), `CloudWatch Container Insights`, và GitHub Actions OIDC (`razzia-github-ecr-push`).
  - **Vai D (OpenTriviaQA, S3/Lambda FaaS, EC2 k6 12 Thí nghiệm & Phân tích Chi phí):** Chuyển đổi OpenTriviaQA (`CC BY-SA 4.0`), hai hàm AWS Lambda Node.js 22 trong VPC gắn hai S3 bucket có Lifecycle (`STANDARD_IA` 30 ngày / `GLACIER` 90 ngày), dựng máy EC2 `Role=loadgen` riêng tại Sydney và hoàn thành trọn bộ **6 thí nghiệm / 12 dòng CSV chuẩn** kèm kiểm chứng Web UI, biểu đồ Grafana và kiểm toán chi phí thực trên AWS Cost Explorer.
- **Hướng nâng cấp lên môi trường sản xuất quy mô lớn (Production Hardening):** Chuyển Kafka 1 broker sang cụm đa broker / Amazon MSK đa AZ, bật RDS Multi-AZ + RDS Proxy và gắn tên miền HTTPS ACM/CloudFront cho tài nguyên media tĩnh.

---

## Phụ lục Tài liệu & Bằng chứng trong Repository

- Kế hoạch & tiến độ thực thi: [project-execution-plan.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/project-execution-plan.md)
- Kịch bản trình diễn & lệnh demo: [DEMO_SCRIPT.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/DEMO_SCRIPT.md)
- Tài liệu chi tiết từng vai:
  - Vai A (Backend & Lease/Schema): [live-quiz-person-a-handoff.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/live-quiz-person-a-handoff.md), [database-schema.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/database-schema.md), [database-test-cases.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/database-test-cases.md)
  - Vai B (Kafka Data Streaming): [role-b-report.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/role-b-report.md), [role-b-execution-plan.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/role-b-execution-plan.md)
  - Vai C (AWS Infra, EKS, Helm, Terraform): [deploy-handoff.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/deploy-handoff.md), [deploy/helm/razzia/README.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/deploy/helm/razzia/README.md), [infra/README.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/infra/README.md)
  - Vai D (OpenTriviaQA, S3/Lambda, k6, Chi phí): [role-d/docs/bao-cao-vai-d.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/role-d/docs/bao-cao-vai-d.md), [EXPERIMENTS.md](file:///c:/Users/MyPC/Desktop/cloud/Razzia/EXPERIMENTS.md)
- Bảng số liệu CSV thực nghiệm: [results-template.csv](file:///c:/Users/MyPC/Desktop/cloud/Razzia/role-d/experiments/results-template.csv), [eks-elasticity-summary.csv](file:///c:/Users/MyPC/Desktop/cloud/Razzia/role-d/experiments/eks-elasticity-summary.csv), [eks-kill-50.csv](file:///c:/Users/MyPC/Desktop/cloud/Razzia/role-d/experiments/eks-kill-50.csv)
- Ảnh chụp giao diện Web UI & Grafana thực tế: [ui-01-home-pin.png](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/assets/ui-01-home-pin.png), [ui-02-final-podium-2pts.png](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/assets/ui-02-final-podium-2pts.png), [grafana-live-load.png](file:///c:/Users/MyPC/Desktop/cloud/Razzia/docs/assets/grafana-live-load.png)
