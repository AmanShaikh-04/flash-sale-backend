# AWS session runbook

Last updated: 28 Nov 2026. Tested in Phase 4. Reuse it for the Phase 7 rehearsal and the Phase 8 final run.

**Rules**
1. Destroy the same day. The idle stack costs about $0.48/hour (about $11.60/day).
2. Set a hard stop before you start (a phone alarm, 2 to 3 hours).
3. Account `474874559122` only. Set the profile in every terminal and check the account ID.
4. Never paste `database_url`, passwords or tokens anywhere.
5. Save the evidence (k6 output, `verify.ts` output) before you destroy.

All commands are PowerShell, run from `C:\Users\as333\Desktop\flash-sale-backend` unless stated.

## 0. Before you start (free)
```powershell
aws login --profile flashsale
$env:AWS_PROFILE = "flashsale"
aws sts get-caller-identity --query Account --output text    # must print 474874559122
terraform -chdir=infra plan -no-color | Select-String "Plan:"   # expect about 74 to add on a clean account
```
- `infra/variable.tf` defaults: `node_instance_type = "c7i-flex.large"`, `app_node_count = 2`, `loadgen_node_count = 1`.
- Check the quota if you change node counts: `aws service-quotas get-service-quota --service-code ec2 --quota-code L-1216C47A --query "Quota.[QuotaName,Value]"` (8 on 28 Nov).

## 1. Apply (about 15-20 minutes, the meter starts here)
```powershell
terraform -chdir=infra apply
```
Check the plan, type `yes`. If something fails partway, re-run `apply`. Do not destroy.

## 2. Connect and install the add-ons (once per new cluster)
```powershell
aws eks update-kubeconfig --name flash-sale --region ap-south-1
kubectl get nodes        # 3 nodes Ready (2 role=app, 1 role=loadgen)

helm repo add metrics-server https://kubernetes-sigs.github.io/metrics-server/
helm repo add eks https://aws.github.io/eks-charts
helm repo update
helm upgrade --install metrics-server metrics-server/metrics-server -n kube-system

$VPC = terraform -chdir=infra output -raw vpc_id
helm upgrade --install aws-load-balancer-controller eks/aws-load-balancer-controller -n kube-system --version 3.6.3 --set clusterName=flash-sale --set region=ap-south-1 --set vpcId=$VPC --set serviceAccount.create=true --set serviceAccount.name=aws-load-balancer-controller

kubectl get pods -n kube-system | Select-String "metrics|load-balancer"   # all 1/1 Running
kubectl top nodes
```
**Install the controller only once.** If you run `helm upgrade` on it again, restart it: `kubectl rollout restart deployment/aws-load-balancer-controller -n kube-system`.
Wait until the controller pods are `1/1 Running` before installing the app.

## 3. Images (ECR is empty after every destroy)
Use the CI-built tag from `main` (`sha-` plus `git rev-parse --short=7 HEAD`). Check that CI published it (GitHub -> Actions).
```powershell
$TAG = "sha-f5ada65"      # change to the current tag
$ECR = "474874559122.dkr.ecr.ap-south-1.amazonaws.com"
docker pull --platform linux/amd64 ghcr.io/amanshaikh-04/flash-sale-api:$TAG
docker pull --platform linux/amd64 ghcr.io/amanshaikh-04/flash-sale-worker:$TAG
$pw = aws ecr get-login-password --region ap-south-1
docker login --username AWS --password $pw $ECR
docker tag ghcr.io/amanshaikh-04/flash-sale-api:$TAG $ECR/flash-sale-api:$TAG
docker tag ghcr.io/amanshaikh-04/flash-sale-worker:$TAG $ECR/flash-sale-worker:$TAG
docker push $ECR/flash-sale-api:$TAG
docker push $ECR/flash-sale-worker:$TAG
docker logout $ECR
```
Do not rebuild locally and re-tag an existing tag.

## 4. Deploy the app
```powershell
$DB = terraform -chdir=infra output -raw database_url
helm upgrade --install flash-sale deploy/helm/flash-sale -f deploy/helm/flash-sale/values-aws.yaml --set image.tag=$TAG --set-string config.databaseUrl=$DB
kubectl get pods -o wide      # 2 api, worker, redis Running, only on the role=app nodes
kubectl get ingress           # the ALB address appears after 2-3 minutes
kubectl exec deploy/worker -- node --import tsx /app/scripts/migrate.ts    # prints "schema applied"
```

## 5. Test through the ALB
```powershell
$ALB = kubectl get ingress api -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'
curl.exe -i --max-time 10 http://$ALB/stock
'{"userId":"smoke1","idempotencyKey":"smoke-1"}' | Set-Content -NoNewline buy.json
curl.exe -i --max-time 10 -X POST http://$ALB/buy -H "Content-Type: application/json" -d "@buy.json"
Remove-Item buy.json
```
A new ALB can take 2-3 minutes to become active. `503` or a timeout early on is normal.

## 6. Load test (k6 on the loadgen node)
Put the script in the cluster once:
```powershell
kubectl create configmap k6-script --from-file=scripts/k6-buy.js --dry-run=client -o yaml | kubectl apply -f -
```
Run (change `$TOTAL`, `$VUS`, `$STOCK`). Wait at least a minute between seeds (SQS allows one purge per 60 seconds):
```powershell
$TOTAL = "50000"; $VUS = "200"; $STOCK = "10000"
$SQS = "https://sqs.ap-south-1.amazonaws.com/474874559122"

kubectl exec deploy/worker -- env REDIS_URL=redis://redis:6379 SQS_BASE=$SQS STOCK=$STOCK node --import tsx /app/scripts/seed.ts

kubectl delete job k6 --ignore-not-found
$ALB = kubectl get ingress api -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'
$RUN = Get-Date -Format "HHmmss"
(Get-Content deploy\k6\k6-job.yaml -Raw) -replace '__BASE_URL__',"http://$ALB" -replace '__TOTAL__',$TOTAL -replace '__VUS__',$VUS -replace '__RUN__',$RUN | kubectl apply -f -

kubectl wait --for=condition=complete job/k6 --timeout=600s
kubectl logs job/k6 | Select-String "r_|http_req_failed|http_req_duration|http_reqs|iterations"
kubectl logs job/k6 | Out-File -Encoding utf8 "k6-$TOTAL.txt"      # save the evidence NOW (the next run deletes the Job)
kubectl get hpa
Start-Sleep -Seconds 60
kubectl exec deploy/worker -- env REDIS_URL=redis://redis:6379 SQS_BASE=$SQS STOCK=$STOCK node --import tsx /app/scripts/verify.ts
```
`ALL CHECKS PASSED` is the goal. If only "queue drained" fails, wait 30 seconds and run `verify.ts` again (it only reads). SQS counters are approximate.

## 7. Teardown (this order matters)
```powershell
helm uninstall flash-sale
# repeat until this prints nothing (1-3 minutes):
aws elbv2 describe-load-balancers --query "LoadBalancers[?contains(DNSName,'k8s-default-api')].LoadBalancerArn" --output text
terraform -chdir=infra destroy        # about 15-20 minutes, type yes
```
The ALB is created by the controller, not by Terraform. If the app is still installed, the ALB blocks the VPC from being deleted.
If the login expired during the session, run `aws login --profile flashsale` again before the destroy.

## 8. Check nothing is left
```powershell
aws eks list-clusters
aws ec2 describe-instances --filters Name=instance-state-name,Values=running,pending --query "Reservations[].Instances[].InstanceId"
aws ec2 describe-nat-gateways --filter Name=state,Values=available,pending --query "NatGateways[].NatGatewayId"
aws elbv2 describe-load-balancers --query "LoadBalancers[].LoadBalancerArn"
aws rds describe-db-instances --query "DBInstances[].DBInstanceIdentifier"
aws ec2 describe-addresses --query "Addresses[].PublicIp"
aws ec2 describe-volumes --query "Volumes[].VolumeId"
terraform -chdir=infra state list
```
All of them must be empty. `aws resourcegroupstaggingapi get-resources` can keep listing deleted items for a while, so do not use it as proof. Check the billing page the next day: the daily cost should be close to $0. Keep the S3 state bucket until the very end of the project.

## Quick fixes

| Symptom | Cause and fix |
|---|---|
| `ExpiredToken` or "session has expired" | Run `aws login --profile flashsale` and set `$env:AWS_PROFILE` again |
| `AccessDenied` on the state bucket | The terminal is on the wrong profile or account. Set `AWS_PROFILE` and check the account ID |
| Node group `CREATE_FAILED`, "not eligible for Free Tier" | Free plan. Use a free-tier-eligible type (`c7i-flex.large`) and apply again |
| `terraform plan` shows "No changes" or too few resources | An empty `.tf` file. Check the file sizes |
| `Too many command line arguments` with `-target` | PowerShell splits at the dot. Quote it: `"-target=aws_sqs_queue.orders"` |
| Helm install: x509 error from `mservice.elbv2.k8s.aws` | The controller was upgraded. Restart it (see step 2), then `helm uninstall flash-sale` and install again |
| `docker login` to ECR fails with 400 | Use `$pw = aws ecr get-login-password ...` and `docker login --username AWS --password $pw $ECR` |
| `ImagePullBackOff` | The tag is not in ECR (destroy deleted it). Do step 3 |
| api pods `0/1` and Services missing | The Helm install was blocked (see the x509 row). Uninstall, fix, reinstall |
| `verify.ts` "queue drained" fails right after a burst | SQS counters lag. Wait and run it again |
| `helm list -a` or `--all` fails | Helm 4 has no such flag. Use `helm status flash-sale` |
| `curl` behaves oddly in PowerShell | Use `curl.exe` and put JSON in a file (`-d "@file.json"`) |
