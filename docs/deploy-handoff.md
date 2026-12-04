# Bàn giao deploy AWS (vai C → người tiếp quản)

Cập nhật 04/12/2026. Đọc từ trên xuống, làm theo thứ tự. Mỗi bước có lệnh, kết quả cần thấy, và lúc nào phải dừng.

## 1. Hiện trạng

Môi trường **đang chạy** ở Sydney (`ap-southeast-2`), account `251783110206`. Không cần dựng lại.

| Thành phần | Trạng thái |
|---|---|
| Terraform `infra/bootstrap` (bucket state, 4 repo ECR, Budget) | Xong. State nằm **local trên máy Triết** (`infra/bootstrap/terraform.tfstate`), không cần cho deploy |
| Terraform `infra/envs/dev` (VPC 2 AZ, NAT, EKS 1 node t3.small Spot, RDS, Redis, Kafka EC2, IRSA) | Xong. State trên S3 (`dev/terraform.tfstate`) |
| AWS Load Balancer Controller | Đã cài |
| App (Helm release `razzia`, namespace `razzia`, tag `kind-tested-20261120-152859`) | 5 pod chạy ổn định: web, socket, publisher, score, stats |
| ALB | `k8s-razzia-razzia-6bb74557b4-1561683743.ap-southeast-2.elb.amazonaws.com` |
| Kafka EC2 | `i-0e5d495569f16db3b`, `10.0.10.174:9092`, topic `answers` 3 partition |
| Thí nghiệm trên EKS | **Chưa chạy** |
| Lambda import/export (D) | **Chưa deploy**. Terraform đã sửa runtime, region, CA của RDS |

## 2. Phạm vi nộp bài (đã chốt)

- **Giữ:** VPC, EKS, ALB, RDS, Redis, Kafka EC2 + 3 worker, ECR, Terraform, Helm, Lambda import (bắt buộc cho chương FaaS), Lambda export nếu kịp.
- **Cắt, chỉ ghi trong báo cáo:** HPA, Cluster Autoscaler, trải pod 2 node, Prometheus/Grafana, CI/CD lên ECR, so sánh t3/c6i, E02, media S3.
- **Thí nghiệm còn lại:** (1) tải 50/100/200 người so với E01, (2) kill pod socket giữa ván, (3) 1 so với 2 replica socket bằng `kubectl scale`. Thí nghiệm 3 là phần làm thật duy nhất của chương Elasticity, đừng bỏ.

## 3. Script và file có sẵn

| File | Làm gì |
|---|---|
| `scripts/aws/up.sh` | Dựng từ đầu: terraform apply → ALB controller → secret `razzia-env` → chờ Kafka → `helm upgrade --install` profile nhỏ. Chạy lại an toàn |
| `scripts/aws/down.sh` | Gỡ app/Ingress → chờ ALB bị xóa → `terraform destroy`. **Xóa cả RDS, không có backup** |
| `scripts/aws/leftovers.sh` | Chỉ đọc: liệt kê tài nguyên còn tính tiền |
| `scripts/bench/eks.sh` | Thí nghiệm tải một bậc trên EKS, ghi một dòng vào `~/e03-eks/summary.csv`, cùng cột với E01 |
| `scripts/bench/e01.sh` | Baseline Razzia gốc ở local (đã có số, xem `EXPERIMENTS.md`) |
| `deploy/helm/razzia/` | Helm chart 5 app + Ingress ALB + migration Job. `values-aws-small.yaml` là profile đang chạy |
| `role-d/infra/` | Terraform S3 + 2 Lambda của D (state local, riêng với `infra/`) |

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

Terraform đã sẵn: runtime `nodejs22.x`, region mặc định Sydney, biến `NODE_EXTRA_CA_CERTS` để tin chứng chỉ RDS. Ước tính 1–2 giờ kể cả gỡ lỗi quyền IAM. Cần thêm `npm` và `zip` trên máy.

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
TAG=kind-tested-20261120-152859 scripts/aws/up.sh
```

Mất ~45–60 phút: EKS ~15 phút, RDS ~10 phút, Kafka ~20 phút (tải từ archive.apache.org rất chậm). Script tự chờ Kafka rồi mới deploy app, in `MANAGER_PASSWORD` ở cuối.

## 7. Lỗi đã gặp

| Triệu chứng | Nguyên nhân | Xử lý |
|---|---|---|
| publisher/score/stats CrashLoop, `ECONNREFUSED <ip>:9092` | Kafka chưa chạy (đang tải, hoặc user_data lỗi) | Chờ. Xem log: `aws ec2 get-console-output --instance-id <id> --latest --output text`. Kafka lên rồi: `kubectl -n razzia rollout restart deploy/razzia-publisher deploy/razzia-score deploy/razzia-stats` |
| Thay máy Kafka xong worker vẫn lỗi | IP Kafka đổi, secret còn IP cũ | `kubectl -n razzia patch secret razzia-env --type merge -p '{"stringData":{"KAFKA_BROKERS":"<ip>:9092"}}'` rồi restart 3 worker |
| `--dry-run` in `[ERROR] ... Request would have succeeded` | Đây là **thành công**, CLI luôn in ERROR với dry-run | Làm tiếp |
| `UnauthorizedOperation ... no identity-based policy allows ...` | User IAM thiếu đúng action đó | Thêm đúng action, giới hạn theo tag `Project=razzia`/region |
| `Saved plan is stale` | State đổi sau khi tạo plan | Tạo plan mới, không ép apply |

Mật khẩu manager của game: `kubectl -n razzia get secret razzia-env -o jsonpath='{.data.MANAGER_PASSWORD}' | base64 -d`
