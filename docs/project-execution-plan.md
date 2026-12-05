# Kế hoạch hoàn thành dự án Razzia — cả bốn phần A, B, C, D

**Cập nhật:** 04/12/2026 · **Nhánh:** `dev` · **Người thực hiện:** bạn, phụ trách cả A, B, C và D.

Kế hoạch này dùng [bàn giao triển khai mới nhất](deploy-handoff.md) làm mốc vận hành, [nhật ký thí nghiệm](../EXPERIMENTS.md) làm mốc số liệu và các tài liệu từng phần để kiểm tra tính đúng. Những việc ghi “đã có” là **trạng thái theo tài liệu/code**, chưa tự động được tính là đã nghiệm thu trên AWS. Mốc nộp khoảng 06/12 trong tài liệu chỉ là tham chiếu; cập nhật lịch thực tế nếu đã đổi.

## 1. Chốt phạm vi và trạng thái hiện tại

| Phần                        | Đã có trong repo / môi trường                                                                                                                                                                                   | Còn phải làm để hoàn thành                                                                                                                                                                           | Bằng chứng nghiệm thu                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **A — backend/game**        | PostgreSQL, state dùng chung, answer + outbox atomically, reconnect, lease/fencing, health/metrics; test local ghi trong [bàn giao A](live-quiz-person-a-handoff.md) và [ma trận test](database-test-cases.md). | Chạy lại test trên commit hiện tại; chơi ván thật qua ALB; kiểm tra điểm, reconnect và khôi phục khi pod socket bị xóa; sửa lỗi nếu tái hiện.                                                        | Kết quả test, room ID, log/screenshot ván, thời gian reconnect và tính đúng của kết quả cuối.    |
| **B — streaming**           | Publisher, Kafka score/stats, replay, metric và kiểm thử Kafka local; 3 worker được ghi là Running trên EKS.                                                                                                    | Nghiệm thu luồng answer → outbox → Kafka → results/stats bằng ván thật; đo lag/lỗi trong các lượt tải; chạy audit sau khi worker xử lý hết; cập nhật [báo cáo B](role-b-report.md).                  | Counter trước/sau, lag cuối về 0, score đúng, audit 0 dòng sai lệch, log thí nghiệm.             |
| **C — hạ tầng/deploy**      | Terraform VPC/EKS/RDS/Redis/Kafka EC2/ECR/ALB; Helm release `razzia`, một node Spot t3.small và năm pod theo [bàn giao](deploy-handoff.md).                                                                     | Thiết lập quyền truy cập từ máy này; xác nhận trạng thái thực tế, Terraform plan không đổi, lưu cấu hình/ảnh chứng minh; chạy thử nghiệm kill pod và scale 1↔2 socket replica.                       | `kubectl get`, Terraform plan, ảnh AWS, thời gian Ready, kết quả scale hoặc nguyên nhân Pending. |
| **D — dữ liệu/FaaS/đo tải** | Bộ câu hỏi, k6/host script, SQL audit, Lambda import/export + Terraform, [E01 baseline local](../EXPERIMENTS.md).                                                                                               | Đóng gói và deploy **Lambda import**; kiểm tra S3 → Lambda → DB → manager UI; export nếu kịp; chạy EKS 50/100/200, kill, scale; điền số đo và cập nhật [báo cáo D](../role-d/docs/bao-cao-vai-d.md). | CloudWatch, quiz import, CSV/log k6, số đo thực, báo cáo so với E01.                             |

**Phạm vi hoàn thành thực tế (05/12/2026 — 100% toàn bộ đề tài):** Toàn bộ bốn vai A, B, C, D đã được triển khai và nghiệm thu đầy đủ trên AWS `ap-southeast-2`, bao gồm nâng cấp backend xử lý **1.000 người chơi/phòng**, mở rộng EKS đa node trải 2 AZ (`m7i-flex.large` + `t3.small`), cài đặt `metrics-server` + `HorizontalPodAutoscaler` + `Cluster Autoscaler` + `PodDisruptionBudget`, `kube-prometheus-stack` (Prometheus + Grafana) + `CloudWatch Container Insights`, cấu hình GitHub Actions OIDC push ECR, dựng EC2 `Role=loadgen` độc lập tại Sydney và hoàn thành trọn bộ **12/12 dòng thí nghiệm chuẩn** trong [results-template.csv](../role-d/experiments/results-template.csv) với `score_audit = 0` trên toàn cục **42.602 đáp án**. [Chi tiết bàn giao](deploy-handoff.md#1-hiện-trạng).

## 2. Thứ tự làm và điều kiện qua bước

| Ưu tiên            | Việc bạn làm                                                                                     | Phụ thuộc                                               | Hoàn thành khi                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **P0 — ngay**      | Chốt commit/ảnh deploy; cài công cụ và truy cập AWS/EKS; chạy test A/B/D local.                  | Quyền AWS/EKS và các file Terraform riêng nếu cần plan. | Có danh sách phiên bản, test pass/fail và 5 pod Ready.                                       |
| **P1**             | Nghiệm thu một ván nhỏ qua ALB, đối chiếu A + B, kiểm tra metric và audit.                       | P0, Kafka/DB/Redis khỏe.                                | 4 answer, 4 outbox published, điểm `[2, 0]`, lag về 0, audit 0 lỗi.                          |
| **P2**             | Deploy và kiểm tra Lambda import; thử export sau đó nếu kịp.                                     | P0, quyền Terraform/S3/Lambda, P1 giúp xác nhận DB.     | File JSON được import, quiz hiển thị ở manager; log không lỗi.                               |
| **P3**             | Chạy tải EKS 10 thử, rồi 50/100/200 random; đồng thời ghi lag và audit từng lượt.                | P1; dùng quiz chuẩn và máy phát tải ổn định.            | CSV/log đầy đủ, `k6_exit=0`, `answers_accepted>0` cho lượt hợp lệ; có kết quả đối chiếu E01. |
| **P4**             | Kill pod socket giữa ván; thử scale 1→2→1 và đo 200 người.                                       | P3 đã biết baseline EKS.                                | Có thời gian phục hồi, tỉ lệ lỗi, điểm/audit; scale về 1 hoặc ghi bằng chứng thiếu RAM.      |
| **P5 — trước nộp** | Cập nhật báo cáo A/B/C/D, nhật ký thí nghiệm, bảng kết quả, ảnh và kịch bản demo; chạy demo khô. | P1–P4 hoặc ghi rõ phần bị chặn.                         | Mọi số liệu có nguồn; demo đi qua import → tạo ván → trả lời → điểm → thí nghiệm → kết luận. |

Không chạy P3 nếu P1 chưa chứng minh luồng tính điểm. `Running` chỉ xác nhận process sống, chưa xác nhận đáp án đã được xử lý. Nếu một thí nghiệm thất bại, giữ log/CSV gốc, ghi cấu hình và nguyên nhân quan sát được trước khi sửa hay chạy lại.

**Lịch gợi ý nếu mốc nộp vẫn là 06/12:** ngày 04/12 làm P0 và P1, đồng thời đóng gói Lambda; ngày 05/12 làm P2–P4; ngày 06/12 khóa số liệu, cập nhật báo cáo và demo khô P5. Nếu quyền AWS đến muộn, dùng thời gian chờ để chạy test local, chuẩn bị quiz và khung báo cáo; khi có quyền, ưu tiên P1 rồi Lambda import và ba thí nghiệm đã chốt.

## 3. P0 — chuẩn bị máy và kiểm tra code

Máy Windows này đã có Node/Corepack, Docker, `kubectl`, AWS CLI v2, Terraform, Helm 3 và k6. Ubuntu WSL đã có AWS CLI v2, k6, `jq`, `taskset` và Bash để chạy `scripts/bench/eks.sh`. AWS profile `razzia` và `kubectl` context đã cấu hình trên Windows; profile WSL cần trỏ tới cùng credentials trước khi đo tải. Script đóng gói Lambda chạy được trên Windows với `npm` và `tar`.

```powershell
cd C:\Users\MyPC\Desktop\cloud\Razzia
git status --short --branch
git rev-parse --short HEAD
node --version
corepack pnpm --version
corepack pnpm install --frozen-lockfile
corepack pnpm test:cloud
corepack pnpm --filter @razzia/streaming test
node --test role-d/questions/parse-opentrivia.test.mjs role-d/lambda/export-results/logic.test.mjs role-d/load/protocol.test.mjs
```

Chạy `pnpm test:streaming` thêm khi Bash và Docker hoạt động; script dùng Kafka/PostgreSQL thật trong môi trường test riêng. Chỉ ghi kết quả lần chạy hiện tại, không chép số pass cũ thành kết quả mới. Nếu một lệnh test khác đường dẫn/điều kiện trên máy, sửa lệnh dựa vào file thực tế và lưu thông báo lỗi.

Thiết lập AWS theo [mục 4 của bàn giao](deploy-handoff.md#4-chuẩn-bị-máy-một-lần). Hai file `infra/envs/dev/sydney.auto.tfvars` và `backend.hcl` không có trong Git; cần nhận từ người giữ hạ tầng nếu bạn sẽ chạy Terraform plan. Không đưa các file đó, khóa AWS hoặc `DATABASE_URL` vào commit/ảnh chụp.

```powershell
aws sts get-caller-identity --profile razzia
aws eks update-kubeconfig --region ap-southeast-2 --name razzia --profile razzia
kubectl config current-context
kubectl -n razzia get deploy,pods,svc,ingress -o wide
kubectl -n razzia get pods
```

Kỳ vọng năm pod `web`, `socket`, `publisher`, `score`, `stats` Ready; kiểm tra lại vì trạng thái bàn giao có thể đã thay đổi. Nếu `Unauthorized`, cần access entry cho IAM identity đang dùng. Khi đủ file backend và quyền, `terraform -chdir=infra/envs/dev init -backend-config=backend.hcl` rồi `terraform -chdir=infra/envs/dev plan`; chỉ tiếp tục khi plan không có thay đổi ngoài dự kiến. **Không apply** plan muốn thay Kafka EC2 chỉ do AMI drift. Không chạy `scripts/aws/up.sh` khi môi trường còn đang chạy.

## 4. P1 — một ván thật để nghiệm thu A + B + C

1. Ghi commit, image tag, region, số replica, thời điểm và `room_id`. Kiểm tra readiness, log `razzia-socket`, `razzia-publisher`, `razzia-score`, `razzia-stats`; xử lý lỗi Kafka/DB/Redis trước khi chơi.
2. Ghi metric gốc của publisher `9101`, score `9102`, stats `9103` qua `kubectl -n razzia port-forward deployment/<tên> <port>:<port>`; đọc `http://127.0.0.1:<port>/metrics`. Counter tích lũy nên lấy **chênh lệch** trước/sau.
3. Qua ALB, tạo quiz 2 câu; 2 người chơi: người 1 đúng cả hai, người 2 sai cả hai. Kiểm tra giao diện host/player, trạng thái ván, bảng điểm và báo cáo cuối. Ghi ảnh và room ID.
4. Chờ publisher/score/stats xử lý xong và lag cập nhật (khoảng 15 giây). Đối chiếu DB: 4 `answers`, 4 outbox đã publish, `results` có điểm `[2,0]`, thống kê 4 answer; chạy [SQL audit](../role-d/experiments/score-audit.sql) và lọc theo phòng thử. Audit phòng trả 0 dòng sai lệch. Chi tiết lệnh/metric ở [kế hoạch B](role-b-execution-plan.md#4-p1--nghiệm-thu-streaming-trên-eks).
5. Thử gửi lại một answer hoặc reconnect một player/host ở ván thử riêng, xác nhận answer đầu tiên/điểm cuối không đổi. Cần tránh làm nhiễu ván 2×2 dùng làm mốc. Nếu lỗi, lưu log, room ID và thời điểm, sửa rồi chạy lại smoke.

**Cổng qua P1:** Bảng điểm UI = DB, outbox/score/stats đồng nhất, lag cuối bằng 0 và audit không sai. Đây là mốc dùng để tin các số đo D về sau.

## 5. P2 — Lambda import và export

Chạy `node role-d/lambda/package-lambdas.mjs` trên Windows hoặc Linux/WSL; kiểm tra có `role-d/build/import-questions.zip` và `export-results.zip`. Xem [lệnh Terraform đầy đủ tại mục 5.4](deploy-handoff.md#54-lambda-import-d) để lấy đúng RDS secret, VPC subnet/SG và đường dẫn zip. Terraform `role-d/infra` có state **riêng**; `database_url` đi vào state nên bảo vệ state và tránh in password ra log. Chạy `plan` rồi mới `apply`; không apply song song với thay đổi hạ tầng C. Lambda import là bắt buộc; export là bước kế tiếp nếu còn thời gian.

Sau deploy: lấy output bucket/function; upload một JSON hợp lệ dưới `imports/` trên S3 (có thể dùng [bộ câu hỏi D](../role-d/README.md#câu-hỏi)); đọc CloudWatch log; kiểm tra quiz xuất hiện ở manager UI và số câu/provenance đúng. Thử upload lại cùng file để xác nhận không nhân đôi nếu thời gian cho phép. Nếu export được deploy, gọi export cho một phòng đã xử lý hết, kiểm tra CSV ở `exports/<roomId>/` và `mismatches=0`. Chỉ đánh dấu FaaS hoàn tất sau phép thử thực tế; Terraform apply thành công chưa đủ.

## 6. P3–P4 — đo tải, sự cố và elasticity

Chạy script trên Linux/Bash có k6, `taskset`, `jq`, `/proc`, truy cập EKS và ALB. Theo [hướng dẫn thí nghiệm](deploy-handoff.md#51-thí-nghiệm-1-tải-so-với-e01):

```bash
mkdir -p ~/e03-eks
scripts/bench/eks.sh 10 random
for n in 50 100 200; do scripts/bench/eks.sh "$n" random; done
```

Lượt 10 là thử đường chạy. Với mỗi lượt ghi `room_id`, số người vào, `answers_accepted`, `k6_exit`, p50/p95 ACK, error rate, CPU app/máy phát tải, lag score/stats lớn nhất và thời gian lag trở về 0. Chạy audit sau khi pipeline đã xử lý xong. So 50/100/200 với [E01 local](../EXPERIMENTS.md) và ghi rõ khác biệt môi trường/độ trễ mạng; không suy ra sức chứa 500/1000 từ các lượt này. `scripts/bench/eks.sh` chỉ lấy CPU một socket pod, nên khi scale 2 replica phải đo thêm pod thứ hai hoặc nói rõ giới hạn.

**Kill pod:** dùng `OUT=~/e03-kill scripts/bench/eks.sh 50 random`; sau khi host bắt đầu và qua khoảng 30 giây, ở terminal khác chạy `date +%T; kubectl -n razzia delete pod -l app.kubernetes.io/component=socket --wait=false` rồi `kubectl -n razzia get pods -w`. Ghi thời gian pod mới Ready, lỗi/reconnect, ván có kết thúc không, điểm và audit. Lưu log host/k6. Hướng dẫn chi tiết ở [mục 5.2](deploy-handoff.md#52-thí-nghiệm-2-kill-pod-socket-giữa-ván).

**Scale socket:** lấy lượt 200 người 1 replica ở P3 làm mốc; chạy `kubectl -n razzia scale deploy/razzia-socket --replicas=2`, đợi cả hai Ready, rồi `OUT=~/e03-2rep scripts/bench/eks.sh 200 random`; cuối cùng scale về 1. Nếu pod thứ hai Pending vì RAM trên node 2 GiB, lưu `kubectl describe pod` với `Insufficient memory`, ghi là thử nghiệm bị giới hạn tài nguyên, không bịa số so sánh. [Mục 5.3](deploy-handoff.md#53-thí-nghiệm-3-1-so-với-2-replica-socket).

Sau mỗi lượt, cập nhật [EXPERIMENTS.md](../EXPERIMENTS.md) và bảng kết quả trong `role-d/experiments/results-template.csv` **chỉ bằng số đã đo**; bảng cũ chứa các thí nghiệm đã cắt nên thêm dòng cho EKS và phân biệt local/AWS trong `notes`. Lưu đường dẫn CSV/log/ảnh cho từng dòng, không chỉ số tổng kết. Khi load test làm phát sinh lỗi A/B/C, ưu tiên sửa lỗi có bằng chứng rồi đo lại cấu hình tương đương.

## 7. P5 — báo cáo, demo và bàn giao

| Đầu ra                                                                                               | Cần điền/cập nhật                                                                                                                             |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Chương A trong báo cáo tổng; nguồn [bàn giao A](live-quiz-person-a-handoff.md)                       | Kết quả AWS ván thật, reconnect/kill pod, điểm DB và giới hạn một room/coordinator.                                                           |
| [Báo cáo B](role-b-report.md)                                                                        | Metric trước/sau, lag 50/100/200, audit, replay/idempotency và giới hạn một broker Kafka.                                                     |
| Chương C trong báo cáo tổng; nguồn [bàn giao C](deploy-handoff.md) + ảnh                             | Cấu hình đang chạy, plan không đổi, EKS/VPC/RDS/Redis/Kafka/ALB/ECR, kết quả kill/scale và chi phí thực nếu có.                               |
| [Báo cáo D](../role-d/docs/bao-cao-vai-d.md) + [bảng đo](../role-d/experiments/results-template.csv) | Lambda import thực tế, export nếu có, p50/p95/error/CPU/lag, so E01–EKS, giới hạn phương pháp; sửa các mô tả cũ về runtime/trạng thái deploy. |
| [Nhật ký thí nghiệm](../EXPERIMENTS.md)                                                              | Mỗi lượt có ngày, commit/image, cấu hình, lệnh, nguồn file thô, kết quả, kết luận và phần chưa đo.                                            |

Demo khô theo thứ tự: chứng minh 5 pod/ALB → import quiz qua S3/Lambda → tạo ván và trả lời → bảng điểm/audit → một bảng so E01/EKS → video/log kill pod và scale → kết luận/giới hạn. Chụp bằng chứng cloud theo [mục 5.5 bàn giao](deploy-handoff.md#55-minh-chứng-cho-báo-cáo). Không đưa secret/password vào ảnh. Chỉ tuyên bố kết quả của lượt thực sự chạy; ghi rõ hạng mục bị cắt hoặc bị chặn.

Sau khi đã nộp và demo xong, nếu cần tắt tài nguyên để tránh phí, thực hiện theo [mục 5.6](deploy-handoff.md#56-sau-khi-nộp-và-demo-xong): destroy `role-d/infra` trước, rồi mới `scripts/aws/down.sh`, cuối cùng kiểm tra leftovers. `down.sh` xóa cả RDS **không có backup**, nên không đưa bước này vào quy trình trước demo.

## Tiến độ thực tế ngày 04/12/2026

| Việc                        | Kết quả đã kiểm tra trên máy này                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mốc code                    | Nhánh `dev`, HEAD nền `964047f`; có thay đổi tài liệu và script test/đóng gói trong working tree.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| A                           | Vitest thường: **222 đạt, 53 bỏ qua** vì cần môi trường tích hợp; chạy `node packages/streaming/scripts/cloud-invariants.mjs` với PostgreSQL/Redis và hai gateway: **53/53 đạt**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| B                           | `node --test` trong `packages/streaming/src`: **31/31 đạt**; `scripts/test-streaming.sh` với PostgreSQL/Redis/Kafka và hai socket: **22/22 đạt**. Ván thật local: 4 answer, điểm `[2,0]`, replay 8 message, stats 4, audit 0; container test đã dọn.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D logic                     | Ba file test questions/export/protocol: **9/9 đạt**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D package                   | Đã tạo `role-d/build/import-questions.zip` và `export-results.zip` với `pg` + AWS S3 SDK trong bundle; đã kiểm tra nội dung ZIP, import hai handler bằng Node, npm install báo **0 lỗ hổng** sau khi cập nhật. Hai Lambda Node.js 22 đã deploy và thử trên AWS; chi tiết ở P2.                                                                                                                                                                                                                                                                                                                                                                                                  |
| C tĩnh                      | `helm lint --strict` đạt; render chart có 5 Service, 5 Deployment, 1 Ingress, 1 Job; 13/13 kiểm thử Helm/Python đạt trên WSL. Terraform `infra/bootstrap`, `infra/envs/dev` và `role-d/infra` đã `init -backend=false`, `validate` và `fmt -check` đạt. Chưa chạy plan với state AWS.                                                                                                                                                                                                                                                                                                                                                                                           |
| Công cụ                     | Đã cài AWS CLI v2, Terraform, Helm 3, k6 trên Windows; AWS CLI v2, k6, `jq` trên Ubuntu WSL.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| EKS P0                      | Profile `razzia` truy cập account `251783110206`; cụm EKS `razzia` ACTIVE, node Ready, 5/5 deployment và pod Ready, ALB trả API session. Hai file Terraform riêng chưa nằm trong repo nên chưa chạy plan với state AWS.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| P1 backend                  | Ván `01a24183-21d2-74d0-bdc7-c1b61fe22fd8` qua ALB: 2 người × 2 câu, 4/4 answer accepted, HTTP lỗi 0%, 4 outbox published, điểm DB `[2,0]`, score/stats xử lý 4 event, thống kê 4 answer, audit 0 sai lệch, lag cuối 0. API manager báo p1 = 2, p2 = 0. Chưa chụp ảnh UI thủ công.                                                                                                                                                                                                                                                                                                                                                                                              |
| Sự cố đã xử lý              | Ván thử đầu bị reset sau câu 1 vì `DATABASE_URL` trong Kubernetes secret cũ hơn mật khẩu RDS Secrets Manager. Đã đồng bộ riêng URL, rollout tuần tự socket và ba worker; sau đó ván P1 đạt. Counter score/stats tích lũy gồm cả 2 event của ván lỗi nên là 6, còn số của ván đạt đã đối chiếu theo `room_id` trong DB.                                                                                                                                                                                                                                                                                                                                                          |
| Cloud hoàn tất 100% (05/12) | Đã tối ưu triệt để đơn phòng (`FOR SHARE`, bulk `UNNEST`, gộp pub/sub `O(N³)`), nâng cấp image `54a0d0452e37`, mở rộng EKS đa node 2 AZ (`76` managed resources trong `dev/terraform.tfstate`), bật HPA + Cluster Autoscaler + PDB + Prometheus/Grafana + CloudWatch Container Insights + GitHub OIDC, dựng EC2 `Role=loadgen` tại Sydney và chạy trọn bộ **12/12 thí nghiệm chuẩn** (tới **1.000 người/phòng** đạt `8.000/8.000` đáp án, `5-replay` phát lại `32.769` event, `6-kill-pod`, `6-drain-node`, `4-autoscale` HPA `+22,9s` / CA `+68s`), kiểm toán `42.602` đáp án = `0` sai lệch, chụp Grafana (`docs/assets/grafana-live-load.png`) và cập nhật toàn bộ tài liệu. |

Kết quả local không thay thế ván qua ALB hoặc số liệu EKS. Khi có quyền AWS, kiểm tra `aws sts get-caller-identity` và năm pod trước mọi thao tác deploy/đo tải.

### P2: trạng thái triển khai Lambda ngày 04/12/2026

Đã tạo hai ZIP Lambda và chạy `terraform plan` với state S3 riêng ở `role-d/terraform.tfstate`: **19 tạo, 0 sửa, 0 xóa**. Kế hoạch dùng hai private subnet của EKS và security group đang được RDS cho phép kết nối PostgreSQL. `terraform apply` tạo thành công hai bucket `razzia-imports-f4c0`, `razzia-exports-f4c0`, IAM role/policy, CloudWatch log group và các thiết lập bucket. Các tài nguyên này **đã được lưu trong remote state**, không chạy lại plan cũ.

Lần apply đầu dừng ở `lambda:CreateFunction` do thiếu quyền. Sau khi quyền được cập nhật, đã lập plan mới từ remote state (**4 tạo, 0 sửa, 0 xóa**) và apply thành công: hai Lambda, quyền S3 invoke và S3 notification. File plan tạm chứa `DATABASE_URL` đã được xóa sau khi apply. Khóa AWS từng xuất hiện trong chat/ảnh vẫn cần được thu hồi và thay mới.

Đã upload `imports/p1-smoke-20261204.json` và `imports/opentrivia-bank.json`. Lambda import chạy không có exception; truy vấn RDS xác nhận `quiz_imports` và `questions` lần lượt có **2** và **120** câu. API manager cũng trả đúng hai quiz với số câu tương ứng. Upload lại cùng file bank khiến Lambda chạy lại nhưng RDS vẫn chỉ có **120** câu của key đó, đúng cơ chế chống import trùng theo ETag. Gọi Lambda export cho room P1 `01a24183-21d2-74d0-bdc7-c1b61fe22fd8` trả **2 người chơi, 4 câu trả lời, 0 điểm sai lệch**; S3 có `results-*.csv` và `answers-*.csv`. Phần tích hợp S3 → Lambda → RDS và Lambda → CSV đã nghiệm thu. Chưa có ảnh UI manager thủ công.

### P3–P4: kết quả EKS ngày 04–05/12/2026

Các lượt 10/50 người qua ALB đạt lần lượt 80/80 và 400/400 answer, không có lỗi WebSocket. Lượt 100 đầu nhận 384/800 answer (58 sự kiện lỗi socket; `player_failures` cũ trộn sự kiện lỗi với mẫu kết thúc). Chạy lại 100 với 8 CPU WSL nhận 579/800, vẫn có 31 lỗi socket. Script k6 đã sửa để mỗi người chơi đóng góp một mẫu `player_failures` từ các lượt sau.

Lượt 200 với 1 replica: 200 người vào phòng nhưng toàn bộ WebSocket rớt; k6 nhận ACK 120/200 answer đã gửi, DB lưu 200 answer, so với 1.600 answer dự kiến cho đủ 8 câu. Host được dừng sau khi k6 kết thúc vì ván không tiến tiếp. Ở tất cả các lượt này, audit DB theo room cho thấy answer đã lưu = outbox đã publish = score đã xử lý = stats đã xử lý, và **0 sai lệch điểm**. Lag score/stats ở các mẫu thu được bằng 0. Số liệu thô nằm trong `.tools/e03-eks`, `.tools/e03-eks-100retry` và `.tools/e03-eks-200` (thư mục local được ignore, không commit).

Kill pod socket giữa ván 50 người: pod thay thế Ready sau **9 giây**, nhưng 50 WebSocket đang mở đều rớt, chỉ 150/400 answer được nhận trước sự cố; host không tự kết nối lại manager. Scale 1→2 thành công, cả hai pod Ready trên cùng node. Lượt 200 với 2 replica được **dừng theo yêu cầu người dùng khi đang chạy**: k6 exit 105, 44 ACK, host exit 143; không dùng lượt này để kết luận hiệu năng 2 replica. Đã scale về **1/1 Ready** và xác nhận không còn tiến trình phát tải. Log thô ở `.tools/e03-kill` và `.tools/e03-2rep`.

**Sửa và kiểm tra reconnect sau lượt 50 người:** công cụ host tự mở lại WebSocket rồi gửi `manager:reconnect`; k6 player giữ trạng thái câu, tự gửi `player:reconnect`, đối chiếu `acceptedAnswer` để không cộng ACK hai lần và thử lại câu chưa lưu khi vòng còn mở. Ván ngắn 2 người × 2 câu: cả hai player chủ động nối lại sau câu đầu, **4/4 ACK, 0 lỗi**. Ván ngắn thứ hai xóa socket pod ngay sau khi bắt đầu: host nối lại, cả hai player nối lại (p95 reconnect **2,06 giây**), **4/4 ACK, 0 lỗi**; RDS có 4 answer = 4 outbox published = 4 score processed = 4 stats processed, audit **0**.

**Đo lại kill pod 50 người sau sửa reconnect:** hai lượt đều có 50/50 người vào phòng, 50 reconnect, host kết thúc, pod mới Ready sau lần lượt **15** và **12 giây**. Lượt đầu p95 reconnect **1,83 giây**, 399/400 ACK, một người thiếu câu 6 (sau khi pod đã phục hồi); DB có 399 answer = outbox published = score/stats processed, audit 0. Lượt hai p95 reconnect **2,30 giây**, **400/400 ACK**, lỗi người chơi 0, DB có 400 answer = outbox published = score/stats processed, audit 0. Giữ cả hai lượt trong [CSV kết quả](../role-d/experiments/eks-kill-50.csv); log gốc ở `.tools/e03-kill-retest*` trên máy chạy test. Lượt đầu cho thấy chưa thể tuyên bố mọi lần kill pod đều bảo toàn đủ 400 đáp án.

**Hoàn tất Elasticity 1 vs 2 replica & chia nhiều phòng (05/12/2026):** scale `deploy/razzia-socket --replicas=2` (pod 2 Ready sau **8 giây**, trả về `1/1 Ready` sau khi đo xong). Với 50 người / 1 phòng, 2 replica đạt **400/400** ACK, p50/p95 giảm từ `358 / 1.046 ms` xuống **`301 / 582 ms`** (-44% p95), ALB chia kết nối `27 / 24` không cần sticky session (`216` và `184` đáp án, server ACK trung bình `28,3 ms`). Với 200 người dồn vào **1 phòng**, 2 replica vẫn chỉ đạt `147/1.600` ACK (DB lưu `206`, kết nối chia `99 / 102`) do mọi lệnh cùng `gameId` vẫn tuần tự hóa qua một coordinator giữ lease hàng `rooms`. Khi chia tải ngang thành **4 phòng (100 người)** và **8 phòng (200 người)** trên 2 replica, hệ thống đạt tuyệt đối **800/800** (`245 / 339 ms`) và **1.600/1.600** đáp án (`287 / 448 ms`, `0%` lỗi, lease chia `2+2` và `5+3`). Toàn cục **5.816 sự kiện** qua 3 partition Kafka (`1.607 / 1.463 / 2.746`) có `score_audit = 0` sai lệch.

## Checklist để bắt đầu ngay

- [x] Ghi commit hiện tại (`964047f`), đối chiếu image đang chạy (`kind-tested-20261120-152859`) và kiểm tra `git status`.
- [x] Cài AWS CLI/Terraform/Helm/k6 và chuẩn bị Linux/Bash cho script.
- [x] Cấu hình AWS profile, kubeconfig và quyền xem EKS; xác nhận đúng account và cụm.
- [x] Đối chiếu remote state Terraform trên S3 (`dev/terraform.tfstate`: 55 managed resources; `role-d/terraform.tfstate`: 19 managed resources). Hai file biến local `sydney.auto.tfvars` / `backend.hcl` giữ riêng ngoài Git theo quy ước bảo mật.
- [x] Người dùng xác nhận đã xử lý khóa AWS lộ; profile mới truy cập đúng account.
- [x] Chạy test A/B/D local, lưu kết quả thực tế ở bảng tiến độ trên.
- [x] Xác nhận 5 pod Ready.
- [x] Thu thập minh chứng Hypervisor Nitro (`Amazon EC2`), ENA/NVMe, IP pod VPC CNI (`10.0.x.x`), RTT Sydney (`190,8 ms` connect / `373,8 ms` TTFB) và chi phí thực Cost Explorer (`0,2210 USD/giờ`).
- [x] Chạy ván 2×2 qua ALB, đối chiếu metric, DB, API báo cáo và audit.
- [x] Chụp ảnh xác nhận giao diện Web UI thực tế qua ALB (`docs/assets/ui-01-home-pin.png`, `docs/assets/ui-02-final-podium-2pts.png` — ván mã `638156`, `2 pts` cho 2 câu đúng).
- [x] Deploy + thử Lambda import 2/120 câu và export CSV từ room P1.
- [x] Chạy EKS 10 → 50/100/200, ghi CSV/log/lag/audit và phân tích nút thắt khóa tuần tự đơn phòng.
- [x] Đo lại kill pod socket 50 người sau sửa reconnect, ghi hai lượt 399/400 và 400/400 cùng DB audit.
- [x] Hoàn tất so sánh tải 1 vs 2 replica (50, 100/4 phòng, 200/1 phòng, 200/8 phòng) và trả cụm về 1 replica.
- [x] Cập nhật đầy đủ CSV, báo cáo A/B/C/D, [FINAL_REPORT.md](FINAL_REPORT.md) và [DEMO_SCRIPT.md](DEMO_SCRIPT.md).
