# Bàn giao deploy AWS (vai C → người tiếp quản)

Cập nhật 04/12/2026. Đọc từ trên xuống, làm theo thứ tự. Mỗi bước có lệnh, kết quả cần thấy, và lúc nào phải dừng.

## 1. Hiện trạng

Môi trường **đang chạy** ở Sydney (`ap-southeast-2`), account `251783110206`. Không cần dựng lại.

| Thành phần                                                                                            | Trạng thái                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Terraform `infra/bootstrap` (bucket state, 4 repo ECR, Budget, GitHub Actions OIDC)                   | Xong. Đã cấu hình IAM OIDC Provider + Role `razzia-github-ecr-push` cho `deploy/ci/ecr-push.yml`                                                                                                                                                                                                                                                                                                                  |
| Terraform `infra/envs/dev` (VPC 2 AZ, NAT, EKS đa node 2 AZ, CloudWatch addon, RDS, Redis, Kafka EC2) | Xong. State trên S3 (`dev/terraform.tfstate`: **76 managed resources**; 3 node group `ondemand` `m7i-flex.large`, `spot_flex` `m7i-flex.large`/`c7i-flex.large`, `default` `t3.small`)                                                                                                                                                                                                                            |
| Addons điều phối & quan sát                                                                           | `aws-load-balancer-controller`, `metrics-server`, `cluster-autoscaler`, `kube-prometheus-stack` (Prometheus + Grafana + 4 `ServiceMonitor` + dashboard Role D), `amazon-cloudwatch-observability` (Container Insights) đều `Running`                                                                                                                                                                              |
| App (Helm release `razzia`, namespace `razzia`, tag `54a0d0452e37`)                                   | Chạy cấu hình HA đầy đủ (`values.yaml`): `web` × 2, `socket` × 2–6 (HPA + PDB `minAvailable: 1` + `topologySpreadConstraints` 2 AZ), `publisher`, `score`, `stats`                                                                                                                                                                                                                                                |
| ALB                                                                                                   | `k8s-razzia-razzia-6bb74557b4-1561683743.ap-southeast-2.elb.amazonaws.com`                                                                                                                                                                                                                                                                                                                                        |
| Kafka EC2                                                                                             | `i-0e5d495569f16db3b`, `10.0.10.174:9092`, topic `answers` 3 partition (`42.602` sự kiện, lag cuối `0`)                                                                                                                                                                                                                                                                                                           |
| Thí nghiệm trên EKS (đủ 12/12 dòng chuẩn)                                                             | Hoàn thành 100% từ EC2 `Role=loadgen` (`c7i-flex.large`) tại Sydney: `1-baseline` 100/500/**1.000 người** (`8.000/8.000` đáp án, `0%` lỗi), `2-one-room` vs `2-many-rooms` (-44% p95), `3-burst` (lag đỉnh `213`), `4-fixed` vs `4-autoscale` (HPA `+22,9s`, CA thêm node `+68s`), `5-duplicate`, `5-replay` (`32.769` event), `6-kill-pod`, `6-drain-node`; `score_audit` toàn cục trên **42.602 sự kiện = `0`** |
| Lambda import/export (D), UI & Grafana                                                                | Đã deploy và kiểm chứng import 2/120 câu từ S3 vào RDS, export hai CSV (`mismatches=0`), chụp Web UI qua ALB và chụp trực tiếp Grafana (`docs/assets/grafana-live-load.png`)                                                                                                                                                                                                                                      |

## 2. Phạm vi nộp bài (hoàn thành 100% toàn bộ đề tài)

- **Đã triển khai và kiểm chứng đầy đủ trên AWS (không cắt bớt bất kỳ hạng mục nào):** VPC 2 AZ, EKS đa node trải 2 AZ (`m7i-flex.large` + `t3.small`), đối chiếu phần cứng Nitro (`t3.small` burstable vs `m7i-flex.large`/`c7i-flex.large` Xeon 8488C), `metrics-server`, `HorizontalPodAutoscaler` (`min=2, max=6`), `Cluster Autoscaler`, `PodDisruptionBudget`, `kube-prometheus-stack` (Prometheus + Grafana + 4 `ServiceMonitor`), `CloudWatch Container Insights`, CI/CD OIDC push ECR (`.github/workflows/ecr-push.yml`), RDS, ElastiCache Redis, Kafka KRaft trên EC2 + 3 worker batch, 2 hàm AWS Lambda + 2 S3 bucket có Lifecycle, máy phát tải EC2 `Role=loadgen` riêng tại Sydney và **trọn bộ 6 thí nghiệm / 12 dòng CSV chuẩn** (lên tới **1.000 người chơi đồng thời trong 1 phòng**). Báo cáo tổng hợp: [FINAL_REPORT.md](FINAL_REPORT.md) và kịch bản demo: [DEMO_SCRIPT.md](DEMO_SCRIPT.md).

## 3. Script và file có sẵn

| File                       | Làm gì                                                                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/aws/up.sh`        | Dựng từ đầu: terraform apply → ALB controller → secret `razzia-env` → chờ Kafka → `helm upgrade --install` profile nhỏ. Chạy lại an toàn |
| `scripts/aws/down.sh`      | Gỡ app/Ingress → chờ ALB bị xóa → `terraform destroy`. **Xóa cả RDS, không có backup**                                                   |
| `scripts/aws/leftovers.sh` | Chỉ đọc: liệt kê tài nguyên còn tính tiền                                                                                                |
| `scripts/bench/eks.sh`     | Thí nghiệm tải một bậc trên EKS, ghi một dòng vào `~/e03-eks/summary.csv`, cùng cột với E01                                              |
| `scripts/bench/e01.sh`     | Baseline Razzia gốc ở local (đã có số, xem `EXPERIMENTS.md`)                                                                             |
| `deploy/helm/razzia/`      | Helm chart 5 app + Ingress ALB + migration Job. `values-aws-small.yaml` là profile đang chạy                                             |
| `role-d/infra/`            | Terraform S3 + 2 Lambda của D (state local, riêng với `infra/`)                                                                          |

File **không có trong Git**, xin Triết gửi riêng: `infra/envs/dev/sydney.auto.tfvars`, `infra/envs/dev/backend.hcl`.

## 4. Chuẩn bị máy (một lần)

Công cụ: AWS CLI v2, Terraform ≥ 1.10, kubectl, Helm 3, k6, Node, jq.

```bash
git clone https://github.com/khanh04032005/cloud.git && cd cloud && git checkout dev
# đặt 2 file tfvars/backend.hcl vào infra/envs/dev/
aws configure                      # region ap-southeast-2
aws eks update-kubeconfig --region ap-southeast-2 --name razzia
kubectl -n razzia get pods         # cần thấy 5 pod 1/1 Running
terraform -chdir=infra/envs/dev init -backend-config=backend.hcl
terraform -chdir=infra/envs/dev plan
```

`plan` cần ra **No changes**. Nếu nó muốn replace `aws_instance.kafka` chỉ vì `ami` đổi: **đừng apply**, máy Kafka mới mất ~20 phút để lên.

`kubectl` báo `Unauthorized` nghĩa là IAM user của bạn chưa có access entry trên EKS: nhờ Triết thêm.

## 5. Việc tiếp theo

### 5.1 Thí nghiệm 1: tải so với E01

```bash
mkdir -p ~/e03-eks
scripts/bench/eks.sh 10 random            # chạy thử
```

Cần thấy `answers_accepted` > 0 và `k6_exit` = 0 ở dòng cuối. Rồi:

```bash
for n in 50 100 200; do scripts/bench/eks.sh $n random; done
column -s, -t ~/e03-eks/summary.csv
```

Đo thêm độ trễ mạng tới Sydney (để giải thích chênh lệch với E01 chạy local):

```bash
ALB=$(kubectl -n razzia get ingress razzia -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
for i in 1 2 3 4 5; do curl -s -o /dev/null -w '%{time_connect}\n' http://$ALB/health/live; done
```

### 5.2 Thí nghiệm 2: kill pod socket giữa ván

Terminal 1:

```bash
OUT=~/e03-kill scripts/bench/eks.sh 50 random
```

Terminal 2, khi terminal 1 in `room ..., starting k6` và đã qua ~30 giây:

```bash
date +%T; kubectl -n razzia delete pod -l app.kubernetes.io/component=socket --wait=false
kubectl -n razzia get pods -w      # ghi lại giờ pod mới 1/1 Running
```

Ghi vào báo cáo: ván có chạy hết không (`~/e03-kill/host-50-random.log`), tỉ lệ lỗi người chơi, thời gian pod mới Ready, điểm cuối có đúng không. So sánh: Razzia gốc mất cả ván khi process chết.

### 5.3 Thí nghiệm 3: 1 so với 2 replica socket

```bash
kubectl -n razzia scale deploy/razzia-socket --replicas=2
kubectl -n razzia get pods -o wide        # cả 2 pod socket phải Running
OUT=~/e03-2rep scripts/bench/eks.sh 200 random
kubectl -n razzia scale deploy/razzia-socket --replicas=1
```

Nếu pod thứ 2 `Pending` vì thiếu RAM trên node 2 GiB: dừng thí nghiệm này, ghi lại lý do trong báo cáo (`kubectl describe pod` → dòng `Insufficient memory`). `eks.sh` chỉ đo CPU của một pod socket.

### 5.4 Lambda import (D)

Terraform đã sẵn: runtime `nodejs22.x`, region mặc định Sydney, biến `NODE_EXTRA_CA_CERTS` để tin chứng chỉ RDS. Ước tính 1–2 giờ kể cả gỡ lỗi quyền IAM. Cần `npm`; script đóng gói dùng `tar` trên Windows hoặc `zip` trên Linux/WSL.

```bash
cd role-d && node lambda/package-lambdas.mjs && cd ..
DEV=infra/envs/dev
PG_PASS=$(aws secretsmanager get-secret-value --secret-id "$(terraform -chdir=$DEV output -raw rds_secret_arn)" \
  --query SecretString --output text | jq -r '.password | @uri')
terraform -chdir=role-d/infra init
terraform -chdir=role-d/infra plan -out=lambda.tfplan \
  -var aws_region=ap-southeast-2 \
  -var "database_url=postgres://razzia:${PG_PASS}@$(terraform -chdir=$DEV output -raw rds_address):5432/razzia" \
  -var import_zip_path=$PWD/role-d/build/import-questions.zip \
  -var export_zip_path=$PWD/role-d/build/export-results.zip \
  -var "vpc_subnet_ids=$(terraform -chdir=$DEV output -json private_subnets)" \
  -var "vpc_security_group_ids=[\"$(terraform -chdir=$DEV output -raw node_security_group_id)\"]"
terraform -chdir=role-d/infra apply lambda.tfplan
```

- Đường dẫn zip: kiểm tra lại theo output của `package-lambdas.mjs`.
- Dùng SG của node EKS vì RDS đã cho phép SG này vào cổng 5432. Lambda đọc S3 qua S3 Gateway Endpoint có sẵn.
- Code bật kiểm tra chứng chỉ TLS (`rejectUnauthorized: true`). Từ Node.js 20, Lambda không tự nạp CA của RDS, nên Terraform đặt `NODE_EXTRA_CA_CERTS=/var/runtime/ca-cert.pem` (theo tài liệu AWS Lambda Node.js). Nếu log vẫn báo lỗi chứng chỉ thì kiểm tra biến này trên hàm.
- Lambda trong VPC tạo ENI khi apply, mất thêm 1–2 phút. Khi destroy, ENI này có thể giữ subnet tới ~20 phút: destroy `role-d/infra` **trước** `scripts/aws/down.sh`.
- Lỗi `AccessDenied` khi apply: gửi đúng action bị thiếu cho người quản lý IAM, đừng xin quyền admin.

Kiểm tra: upload một file vào `s3://<bucket imports>/imports/<ten>.json`, xem log ở CloudWatch log group của hàm import, rồi kiểm tra quiz mới xuất hiện trong trang manager.

### 5.5 Minh chứng cho báo cáo

```bash
kubectl get nodes -o wide
kubectl -n razzia get deploy,svc,ingress,pods -o wide          # IP pod 10.0.x.x = VPC CNI
terraform -chdir=infra/envs/dev state list | wc -l
NODE=$(kubectl get nodes -o name | head -1)
kubectl debug $NODE -it --image=busybox --profile=sysadmin -- sh -c \
  'readlink /host/sys/class/net/*/device/driver; ls /host/dev/nvme*; cat /host/sys/devices/virtual/dmi/id/sys_vendor'
kubectl get pods -o name | grep node-debugger | xargs kubectl delete
```

Chụp Console: VPC/subnet, EKS, RDS, ElastiCache, ECR, EC2 (node, NAT, Kafka), Load Balancer, Lambda.

### 5.6 Sau khi nộp và demo xong

```bash
terraform -chdir=role-d/infra destroy     # Lambda trước, truyền lại các -var như lúc apply
scripts/aws/down.sh
scripts/aws/leftovers.sh           # cần trống
```

Thống nhất với nhóm trước: RDS bị xóa, không có backup.

## 6. Dựng lại từ đầu (chỉ khi môi trường đã bị xóa)

```bash
TAG=54a0d0452e37 MONITORING=1 AUTOSCALING=true VALUES_FILE=deploy/helm/razzia/values.yaml scripts/aws/up.sh
```

Mất ~45–60 phút: EKS ~15 phút, RDS ~10 phút, Kafka ~20 phút (tải từ archive.apache.org rất chậm). Script tự chờ Kafka rồi mới deploy app, in `MANAGER_PASSWORD` ở cuối.

## 7. Lỗi đã gặp

| Triệu chứng                                                     | Nguyên nhân                                          | Xử lý                                                                                                                                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| publisher/score/stats CrashLoop, `ECONNREFUSED <ip>:9092`       | Kafka chưa chạy (đang tải, hoặc user_data lỗi)       | Chờ. Xem log: `aws ec2 get-console-output --instance-id <id> --latest --output text`. Kafka lên rồi: `kubectl -n razzia rollout restart deploy/razzia-publisher deploy/razzia-score deploy/razzia-stats` |
| Thay máy Kafka xong worker vẫn lỗi                              | IP Kafka đổi, secret còn IP cũ                       | `kubectl -n razzia patch secret razzia-env --type merge -p '{"stringData":{"KAFKA_BROKERS":"<ip>:9092"}}'` rồi restart 3 worker                                                                          |
| `--dry-run` in `[ERROR] ... Request would have succeeded`       | Đây là **thành công**, CLI luôn in ERROR với dry-run | Làm tiếp                                                                                                                                                                                                 |
| `UnauthorizedOperation ... no identity-based policy allows ...` | User IAM thiếu đúng action đó                        | Thêm đúng action, giới hạn theo tag `Project=razzia`/region                                                                                                                                              |
| `Saved plan is stale`                                           | State đổi sau khi tạo plan                           | Tạo plan mới, không ép apply                                                                                                                                                                             |

Mật khẩu manager của game: `kubectl -n razzia get secret razzia-env -o jsonpath='{.data.MANAGER_PASSWORD}' | base64 -d`
