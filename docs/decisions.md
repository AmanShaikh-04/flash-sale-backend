# Decisions

Last updated: 29 Nov 2026

## Status
- Phase 0: done (applied EC2 vCPU quota is 8).
- Phase 1: **done**. 50,000-request local run, zero overselling (see "Phase 1 results").
- Phase 2: **done**. (Dockerfiles, GitHub Actions, GHCR).
- Phase 3: **done**. Helm chart on kind, HPA 2 to 6 pods under load, Argo CD GitOps (see "Phase 3 results").
- Phase 4: **done**. Terraform, EKS, RDS, SQS, ECR and an ALB on AWS. 100,000 requests, exactly 10,000 confirmed orders, 0 failed requests, then everything destroyed (see "Phase 4 results" and "Phase 4 lessons").
- Phase 5: **in progress**. Done locally: waiting room (signed tickets), pooler decision (skipped, measured), simulated Razorpay webhook payments. Still to do (one AWS session): WAF, Secrets Manager, API Gateway, CloudFront / Route 53 / ACM, and the waiting room on AWS (see "Phase 5 results").

## Project
- **Goal:** prove the flash-sale backend handles 1M requests with no overselling.
- **Repo:** https://github.com/AmanShaikh-04/flash-sale-backend (public, MIT license)
- **Language:** Node.js (TypeScript)

## AWS account
- **Region:** ap-south-1 (Mumbai). Use it for everything, including quota requests.
- **Plan:** Free (credits cover usage). The Free plan only launches free-tier-eligible instance types (see Service quotas). Upgrade to Paid if needed (or if MSK is used). Do NOT upgrade by joining AWS Organizations, because credits would expire immediately.
- **Credits:** $200.00 USD, expiring **19 May 2027**. The Phase 4 stack was left running 24-27 Nov and cost **$43.04** that month, so about $157 should remain (confirm in Billing -> Credits).
- **Account IDs:** this project is account `474874559122` (the console shows it as 4748-7455-9122). The default CLI profile on the laptop belongs to a different account (`953483531506`), so always set the profile first (see Local environment).
- **Budget alert:** $50 monthly cost budget (set up).
- **Pricing note:** the cost estimates in the overview are US East rates. Mumbai may be slightly higher, so verify before the final run.

## Technical decisions
| Decision | Choice | Why |
|---|---|---|
| Queue | **SQS** | Managed, built-in dead-letter queue, nothing to run or patch |
| Local queue | ElasticMQ (SQS-compatible) in Docker Compose | Same code works locally and on AWS |
| Queue code | Behind a small `Queue` interface (`publish`, `consume`) in `packages/shared` | Makes the later RabbitMQ swap easy |
| RabbitMQ | **Later**, as an optional experiment after the 1M proof | Explore it without risking the main goal |
| IaC | Terraform CLI | Core requirement |
| Terraform state | **S3 backend** (no HCP Terraform) | Free apart from pennies, and HCP's free tier is being discontinued |
| State bucket | Created once, kept across `terraform destroy`, deleted at the very end | Keeps `destroy` reliable |
| Redis | In-cluster | Free hosted tiers are too small |
| Waiting room | Own build on Redis | Paid options cost $190-200/month |
| SES | Removed | No real users, no emails needed |
| Web framework | **Fastify 5** | Low overhead for a Redis-heavy `/buy` endpoint |
| Redis client | **ioredis 6**, Lua scripts registered with `defineCommand` | Atomic multi-step operations in one round trip |
| Stock reservation | **Lua script, not a bare `DECR`** | A bare `DECR` briefly drives stock to -1, which breaks "never below 0". The script decrements only if stock > 0 |
| Release and confirm | Also Lua, both guarded by `ZREM` on the reservation | Stock is returned exactly once, even if a payment failure and the reaper race |
| Reservation expiry | 60 s TTL, tracked in a sorted set `reservations` scored by expiry time. A reaper loop in the API (every 1 s) releases expired ones | Redis key expiry alone does not return stock |
| Idempotency | Redis key `idem:<key>` (1 h TTL) as the fast path, plus `UNIQUE(idempotency_key)` in Postgres as the last line of defence. The worker inserts with `ON CONFLICT DO NOTHING` | Duplicates are harmless at every layer |
| Payment (for now) | Fake service: 50-150 ms delay, about 80% success | Fallback from the overview. Razorpay test mode comes in Phase 5 |
| DLQ | `orders-dlq`, `maxReceiveCount` 3, visibility timeout 30 s | Failed messages are retried, then parked |
| Worker ack | Message is deleted only after the Postgres insert succeeds | A crash or error means a retry, never a lost order |
| Repo layout | npm workspaces: `apps/api`, `apps/worker`, `packages/shared`, `scripts/` | One install, shared code |
| TypeScript | `module: nodenext`, `strict`, `types: ["node"]`, `verbatimModuleSyntax` off. Run with `tsx`, no build step yet | The default `tsc --init` file caused import and type errors |
| Local Compose scope | Runs **infra only** (Redis, Postgres, ElasticMQ). API and worker run on the host with `tsx` | Containerising the app is Phase 2 |
| k6 script | `shared-iterations`. Every 10th iteration retries with the same key. 402, 409 and 410 count as expected responses | Tests idempotency and avoids false failures |
| Test scaling rule | Payments fail about 20%, so stock sells out only with enough requests. Smaller runs use smaller stock. The final run uses N = 10,000 | Keeps every run meaningful |
| Local cluster | **kind**, one node, host port 8080 mapped to the api NodePort (30080) | Upstream Kubernetes (what EKS runs), simplest on Windows with Docker Desktop |
| Packaging | One Helm chart in `deploy/helm/flash-sale`, with `values-kind.yaml` for local overrides | The same chart is reused on EKS in Phase 4 with different values |
| Backing services in the chart | Redis, Postgres and ElasticMQ in-cluster, each behind an `enabled` switch | Phase 4 turns off Postgres and ElasticMQ (RDS and SQS replace them) and keeps Redis in-cluster |
| HPA | CPU, target 60%, min 2, max 6 on kind (chart default max 10), scale-down window 60 s | CPU needs only metrics-server. The cap fits a laptop that also runs k6 |
| api replicas | Not set in the Deployment when the HPA is on | A sync must not reset the autoscaler's pod count |
| Probes and shutdown | `/healthz` (liveness), `/readyz` (Redis ping), 5 s preStop sleep, SIGTERM drain with `app.close()` | Scale-down and rollouts do not drop in-flight `/buy` calls |
| Image tags | Pinned `sha-xxxxxxx`, never `latest` | A git commit decides what runs, which GitOps needs |
| Secrets (local) | Kubernetes Secret `flash-sale-db` | The Secrets Manager fallback |
| GitOps | Argo CD watches `main`, automated sync with prune and selfHeal | Git is the source of truth, and manual drift is undone |
| metrics-server on kind | `--kubelet-insecure-tls` | kind kubelets use self-signed certificates. Local only, never on EKS |
| Line endings | `.gitattributes`: `* text=auto eol=lf` | Linux containers and Windows checkouts agree |
| Node type | `c7i-flex.large` (2 vCPU, 4 GB), free-tier eligible | `c5.large` was rejected by the Free plan (`InvalidParameterCombination`). Burstable `t3` was avoided on purpose, because CPU credits would distort a load test |
| Node groups | `app` (2 nodes, label `role=app`) and `loadgen` (1 node, label and taint `role=loadgen`) | k6 runs on its own node and never competes with the app. 6 of the 8 allowed vCPUs |
| Node scaling | Fixed sizes through variables `app_node_count`, `loadgen_node_count`, `node_instance_type` | The Karpenter fallback. After a quota increase only one number changes |
| Kubernetes version | EKS 1.36 (EKS offered 1.34 to 1.37 in standard support on 28 Nov 2026) | kind used 1.37. The chart only uses basic APIs |
| Terraform versions | AWS provider 6.73.0, VPC module 6.8.0, EKS module 21.30.2. `.terraform.lock.hcl` is committed | EKS module v21 renamed arguments (`name`, `kubernetes_version`, `endpoint_public_access`) |
| State locking | S3-native (`use_lockfile = true`), no DynamoDB table | Terraform 1.10 or newer |
| Account guard | `allowed_account_ids = ["474874559122"]` in the AWS provider | Stops a run against the wrong account |
| AWS login | `aws login --profile flashsale` (root user of the project account, no access keys), then `$env:AWS_PROFILE = "flashsale"` in every terminal | Short-lived credentials and nothing to leak. Never create access keys for root |
| Pod permissions | EKS Pod Identity (`eks-pod-identity-agent` add-on, role trusted by `pods.eks.amazonaws.com`), bound to ServiceAccount `flash-sale` in `default` | No OIDC setup. The role allows only the two queues: SendMessage, ReceiveMessage, DeleteMessage, ChangeMessageVisibility, GetQueueUrl, GetQueueAttributes, PurgeQueue |
| Load balancer | AWS Load Balancer Controller chart 3.6.3 (app v3.6.3), official IAM policy from tag `v3.6.3` (`infra/alb_iam_policy.json`), its own Pod Identity role | The ALB comes from an Ingress (`ingressClassName: alb`, `target-type: ip`, health check `/healthz`). Pass `region` and `vpcId` explicitly, because the node metadata hop limit is 1 |
| RDS | `db.t4g.micro`, PostgreSQL 16, 20 GB gp3, single AZ, private, no backups, no final snapshot, reachable only from the EKS node security group, random 24-character password | Throwaway database with a clean destroy. `DATABASE_URL` ends in `?sslmode=no-verify` because RDS requires SSL. The Terraform output `database_url` is sensitive |
| Schema on RDS | `scripts/migrate.ts` (runs `db/schema.sql`, safe to repeat), run with `kubectl exec deploy/worker -- node --import tsx /app/scripts/migrate.ts` | `scripts/` and `db/` are copied into the `base` image stage |
| SQS on AWS | `SQS_ENDPOINT=""` means real SQS with the default credential chain, unset means ElasticMQ. `SQS_QUEUE_URL` skips `CreateQueue` | Terraform owns the queues: `orders` (visibility 30 s, redrive to `orders-dlq` after 3 receives) and `orders-dlq` (14-day retention) |
| ECR | `flash-sale-api` and `flash-sale-worker`, mutable tags, scan on push, keep the last 10, `force_delete = true` | Tags are `sha-<7 characters of the commit>`, built by CI and copied from GHCR. Never re-tag a different build under an old tag. A `terraform destroy` deletes the repos |
| Helm on AWS | `values-aws.yaml` (ECR images, `nodeSelector role=app`, Ingress on, Postgres and ElasticMQ off, `hpa.maxReplicas` 8). The image tag and database URL are passed with `--set image.tag` and `--set-string config.databaseUrl` | Secrets stay out of git. The chart gained a ServiceAccount, a `nodeSelector` option and an Ingress template |
| Scripts on AWS | `seed.ts` and `verify.ts` run inside the cluster with `kubectl exec deploy/worker -- env REDIS_URL=redis://redis:6379 SQS_BASE=https://sqs.ap-south-1.amazonaws.com/474874559122 STOCK=<n> node --import tsx /app/scripts/<name>.ts` | Redis and RDS are private. The worker pod already has the database URL and the SQS permissions |
| k6 on AWS | `deploy/k6/k6-job.yaml` with placeholders (`__BASE_URL__`, `__TOTAL__`, `__VUS__`, `__RUN__`), the script in ConfigMap `k6-script`, running on the `loadgen` node against the ALB | Traffic leaves through the NAT gateway and comes back in at the ALB, which is the real public path (the data cost is a fraction of a cent) |
| Waiting room (design) | Own build on Redis: `wr:tail` (last ticket), `wr:head` (highest admitted ticket), `wr:last` (time of the last advance). A ticket may call `/buy` only if ticket <= head | Free, and a better design showcase than a paid product |
| Waiting room (head advance) | Lazy, in one Lua script (`advance`): head moves by `elapsed x ADMIT_RATE`, never past tail. Time comes from Redis `TIME` inside the script | No background loop or leader election, and pods with different clocks agree |
| Waiting room (idle time) | The `join` Lua script resets `wr:last` when the line is empty (head >= tail) | Without it idle time is banked and a burst of users is admitted all at once. Tested in Redis 29 Nov |
| Waiting room (tickets) | Token `ticket.signature`: HMAC-SHA256 of the ticket with `WR_SECRET`, first 32 hex characters, checked with `timingSafeEqual`. One ticket serves one idempotency key (`SET wr:used:<ticket> <key> NX`, 1 h). A retry with the same key is fine | A bare number could be forged (`ticket: 1`), and one admitted ticket could otherwise buy many times with new keys |
| Waiting room (policy) | After a failed payment the user must rejoin the line | Follows from one ticket per key. It is the fair choice for a flash sale |
| Waiting room (switch) | `/buy` checks the ticket only when `WAITING_ROOM=on`. `ADMIT_RATE` is users per second (default 500). Helm: `waitingRoom.enabled` (default false), `waitingRoom.admitRate` | CI and the old k6 script stay valid when it is off |
| Request counting | Only `/buy` calls count toward the "requests" headline. `join` and `status` calls are reported separately (k6 tags `name:join`, `name:status`, `name:buy`) | Polling traffic would otherwise inflate the number |
| Connection pooler | **Skipped** (no PgBouncer, no RDS Proxy). The app-side pool (`max: 10` in the worker) is the fallback and is already in place | Measured 29 Nov: the worker used 1 connection of 100. Only the worker touches Postgres and it handles one message at a time. A pooler matters only if pods x 10 approaches `max_connections`. RDS Proxy price was never checked |
| Payment mode | `PAYMENT_MODE=fake` (default, the old synchronous fake payment) or `webhook`. In webhook mode `/buy` reserves stock and returns 202 `payment_pending` with an `orderId`. Order creation is simulated (a real integration would call Razorpay Orders with `receipt` = idempotency key) | Real payments need a human at Checkout, so Razorpay can never be part of the 1M run |
| Webhook handling | `POST /webhooks/razorpay` verifies `X-Razorpay-Signature` (HMAC-SHA256 of the **raw** body, secret `RAZORPAY_WEBHOOK_SECRET`). Only `payment.captured` confirms an order. `payment.failed` is ignored | Razorpay docs: `payment.failed` can be followed by `payment.captured` (for example a UPI retry), so stock is freed by the reaper when the reservation expires, never on a failure event |
| Webhook idempotency | Duplicate events are harmless because `confirm()` can succeed only once. If `confirm()` fails and the key is not `CONFIRMED`, the handler logs "PAID BUT RESERVATION LOST, refund needed" and returns 200 | Razorpay can deliver the same event more than once. A 2xx stops endless retries |
| Reservation TTL | `RESERVATION_TTL_MS` (default 60000) | A person paying needs longer than 60 s. Webhook mode tests used 600000 |
| Raw body for webhooks | The webhook route is its own Fastify plugin with its own `application/json` parser (`parseAs: 'string'`) | The signature covers the exact bytes sent. The parser applies only inside that plugin |
| Lint scope | k6 scripts are excluded from Biome in `biome.json` (`!scripts/k6-buy.js`, `!scripts/k6-waitingroom.js`) | Biome lints `.js` as a script and rejects the `import` lines. Add each new k6 script to the list |

## `/buy` behaviour
| Response | HTTP | Meaning |
|---|---|---|
| `confirmed` | 200 | Reserved, paid, order published to the queue |
| `already` | 200 | Same idempotency key seen before (no extra stock taken) |
| `sold_out` | 409 | Stock is 0 |
| `payment_failed` | 402 | Stock returned to Redis |
| `reservation_expired` | 410 | Reservation lapsed before payment finished |
| (bad input) | 400 | `userId` or `idempotencyKey` missing |
| `not_admitted` | 403 | Waiting room is on and the token is missing, forged, not yet admitted, or already used with another key |
| `payment_pending` | 202 | Webhook mode only: stock reserved, `orderId` returned, a signed webhook confirms later |

Note: only keys that reserved stock are remembered. A `sold_out` key is not, so its retry also gets `sold_out`. This is correct and cannot cause overselling.

## Other endpoints
| Endpoint | Purpose |
|---|---|
| `POST /queue/join` | Waiting room: returns `{ token }` (a signed ticket) |
| `GET /queue/status?token=...` | Waiting room: returns `{ admitted: true/false }` |
| `POST /webhooks/razorpay` | Payment webhook (signed). Replies 400 on a bad signature, 200 otherwise |
| `GET /stock`, `/healthz`, `/readyz` | Stock level and Kubernetes probes |

## Success metric
- Starting stock **N = 10,000**.
- Confirmed orders must equal exactly **10,000**.
- Stock must never go below 0.
- No duplicate orders (idempotency keys hold).
- DLQ empty or fully explained.

`scripts/verify.ts` checks seven things: orders == N, stock >= 0, orders + stock == N, no duplicate keys, no pending reservations, queue drained, DLQ empty.

## Phase 1 results (local, one laptop)
| Run | Requests | Stock | Confirmed | Result |
|---|---|---|---|---|
| 1 | 1,000 | 100 | 100 | All checks passed |
| 2 | 10,000 | 2,000 | 2,000 | All checks passed |
| 3 | 50,000 (55,000 HTTP calls with retries) | 10,000 | 10,000 | All checks passed |

Run 3 detail: 0% failed requests, about 4,170 requests/s, p95 about 161 ms. Of 55,000 calls: 10,000 confirmed, 2,556 payment failures (all stock returned), 41,463 sold out, 981 `already` (idempotent retries). Final stock 0, no duplicates, queue and DLQ empty.

## Service quotas
- EC2 "Running On-Demand Standard (A, C, D, H, I, M, R, T, Z)" in ap-south-1: default 5 vCPUs, **applied quota 8** on 28 Nov. Check with `aws service-quotas get-service-quota --service-code ec2 --quota-code L-1216C47A`.
- The request for 32 vCPUs was denied twice (19 to 24 Nov). AWS asked to use 90% of the current quota first and to ask again after the next billing cycle. Phase 4 used 6 vCPUs.
- The Free plan also limits instance types. Only free-tier-eligible types launch (`aws ec2 describe-instance-types --filters Name=free-tier-eligible,Values=true`). On 28 Nov that list was: c7i-flex.large, m7i-flex.large, t3.micro, t3.small, t4g.micro, t4g.small, t8i.micro, t8i.small.
- Still to check later: API Gateway throttling limits, and whether the 1M run needs more nodes than 8 vCPUs allow.

## Local environment
- Windows, PowerShell. Repo at `C:\Users\as333\Desktop\flash-sale-backend`.
- Node v24.18.0, TypeScript 7.0.2, Docker 29.9.1, Compose v5.6.0, k6 v2.4.0.
- Dependencies: fastify 5, ioredis 6, pg 8, @aws-sdk/client-sqs 3, tsx.
- Ports: API 3000, Redis 6379, Postgres 5432 (user/password `flash`, db `flashsale`), ElasticMQ SQS 9324. The ElasticMQ web UI on 9325 does not respond and is not needed.
- Another project's container uses port 5433. It does not clash.
- Git pushes must be signed in as `AmanShaikh-04`. Windows Credential Manager once held a different account, which caused a 403.
- AWS tooling: AWS CLI 2.36, Terraform 1.17.2, kubectl 1.36.1, Helm 4.3.2. Sign in with `aws login --profile flashsale` and set `$env:AWS_PROFILE = "flashsale"` in **every** terminal. Then check `aws sts get-caller-identity --query Account --output text` prints `474874559122`.

## Local run commands
Docker containers (Redis, Postgres, ElasticMQ) keep running when terminals close. The API and worker do not.

```powershell
cd C:\Users\as333\Desktop\flash-sale-backend
docker compose up -d
# only after a "docker compose down" (data is wiped) re-apply the schema:
Get-Content db\schema.sql | docker compose exec -T postgres psql -U flash -d flashsale
```

Terminal A (leave open): `npm run dev --workspace apps/api`  (prints `API on :3000`)
Terminal B (leave open): `npm run dev --workspace apps/worker`  (prints `worker started`)
Terminal C (test):

```powershell
$env:STOCK = "10000"
npx tsx scripts/seed.ts
k6 run -e TOTAL=50000 -e VUS=200 scripts/k6-buy.js
Start-Sleep -Seconds 30
npx tsx scripts/verify.ts
Remove-Item Env:STOCK
```

## Lessons learned so far
- With npm workspaces, create the new package's `package.json` **before** running `npm install --workspace`. Otherwise npm skips the install, and you get "Cannot find module" errors.
- A closed terminal stops the API and worker. "Connection refused" from k6 means the API is not running.
- `docker compose down` wipes Redis and Postgres data (there are no volumes). Re-apply `db/schema.sql` after the next `up`.
- The reaper runs inside each API process. With several pods, several reapers run, which is safe because release is atomic. Revisit at scale if it costs too much.
- Helm templates contain `{{ }}`, so they are not valid YAML until rendered. Biome tried to parse them and failed CI, so `deploy/` is excluded in `biome.json`. Helm checks the chart with `helm lint`.
- A very short smoke burst can end while a failed payment has just returned the last unit, leaving `orders == N - 1`. The invariant `sold + remaining == N` still holds. CI now sends paced buyers until stock stays at 0 before verifying.
- `kubectl port-forward` jobs die when their pod restarts. If `seed.ts` or `verify.ts` gets `ECONNREFUSED`, restart the jobs.
- After a laptop or Docker restart, pods come back with restarts for a minute or two (they start before ElasticMQ and Redis). Wait before testing, and check `kubectl get pods`.
- Load-testing through Docker Desktop's port mapping gives about 0.02-0.03% "connection refused" in the first instant of a 300-VU burst. Those requests never reach the api. Expect it to disappear on AWS.

## Phase 2 results
- **Image:** one multi-target Dockerfile (`api`, `worker`) on `node:24-slim`. Production dependencies only (`npm ci --omit=dev`). It runs with `node --import tsx` (no build step yet), so `tsx` was moved to `dependencies`.
- **Compose:** `docker compose up -d` is still infra only. `--profile app` adds api and worker. Postgres applies `db/schema.sql` automatically on first start. Redis and Postgres have healthchecks. The app and worker use `restart: on-failure`, because they exit if ElasticMQ is not ready at startup.
- **Lint and types:** Biome for lint (typescript-eslint does not support TypeScript 7 yet), `tsc --noEmit` for types. `scripts/k6-buy.js` and `docs/` are excluded from lint. 10 warnings remain (`any`, non-null assertions, one unused variable). They do not block CI.
- **CI** (`.github/workflows/ci.yml`): check -> smoke -> publish. The smoke test starts compose, seeds stock 100, runs 1,000 requests through k6 (in Docker), then runs `verify.ts`. Publish runs on `main` only.
- **Registry:** GHCR, public. Tags: `latest` and `sha-<commit>`. Images are amd64 only. Switch to ECR in Phase 4.
- **Known gap:** `seed.ts` and `verify.ts` still hardcode `http://localhost:9324` for SQS. They need env vars before the Phase 4 AWS run.

## Phase 3 results (kind, one laptop)
- **Environment:** kind v0.33.0 (Kubernetes v1.37.0), Helm v4.3.2, Argo CD v3.6.2, Docker Desktop with about 7.6 GB of RAM. Images `ghcr.io/amanshaikh-04/flash-sale-api` and `-worker`, tag `sha-0ec4c76`.
- **Chart:** `helm lint` clean. 6 pods (api x2, worker, redis, postgres, elasticmq) plus an HPA, a Secret and a ConfigMap.
- **Correctness on the cluster:** all 7 `verify.ts` checks passed at 5,000 requests / stock 1,000 (Helm install and again on the Argo-deployed stack), at 400,000 requests / stock 10,000, and at 600,000 requests / stock 10,000 with an api pod deleted mid-run. No overselling and no duplicates, and the queue and DLQ ended empty every time.
- **HPA:** under 400,000 requests (44.5 s, about 9,900 requests/s through Docker Desktop) api CPU reached 470% of its request (941m). The HPA scaled from 2 to 6 pods (the cap) in one step, then back to 2 after the 60 s scale-down window. The cap was binding (`TooManyReplicas`), so Phase 4 needs a measured cap.
- **Argo CD:** app Synced and Healthy. A merged change to `values-kind.yaml` (`maxReplicas` 6 to 4) was applied with no deploy command. Deleting the HPA by hand was recreated within 20 s (self-heal).
- **Failed requests:** 0.02-0.03% "connection refused" at the very start of the 300-VU runs (see lessons). They never reached the api.
- **Known gap (not fixed):** in `/buy`, a hard crash between `confirm()` and `queue.publish()` consumes the stock and marks the key confirmed but queues no order. It cannot oversell, but `orders == N` would fail. Decide on a fix (retry the publish, or record unpublished keys for a repair loop) before the Phase 7 rehearsal.
- **Carried to Phase 4 (all done in Phase 4):**
  - `seed.ts` and `verify.ts` need env vars for the SQS endpoint, and for the SQS base URL they hardcode.
  - `packages/shared/src/sqs.ts` hardcodes `x`/`x` credentials. Use the AWS credential chain (IRSA on EKS) against real SQS.
  - `deploy/helm/flash-sale/files/schema.sql` is a copy of `db/schema.sql`. On RDS the schema must be applied by a migration Job or a one-off command.
  - Add ECR images, a `values-aws.yaml` that turns off Postgres and ElasticMQ and sets `config.databaseUrl` and `config.sqsEndpoint`, and re-measure api requests, Redis size and the HPA cap on real nodes.

## Phase 4 results (AWS, 27-28 Nov 2026)
- **Environment:** region ap-south-1. EKS 1.36 with 2 `app` nodes and 1 `loadgen` node (all `c7i-flex.large`). api: 2 pods (HPA 2 to 8, target 60% CPU), 1 worker, Redis in-cluster. RDS PostgreSQL 16, SQS (`orders` + `orders-dlq`), ALB. Images `sha-f5ada65` from ECR. k6 ran on the `loadgen` node against the ALB.
- **Apply and destroy:** the first apply planned 74 resources. The node groups failed once (Free plan instance type), were replaced, and everything came up. `terraform destroy` removed 80 resources.

| Run | k6 iterations | HTTP calls | Stock | VUs | Duration | Failed | Requests/s | p95 |
|---|---|---|---|---|---|---|---|---|
| 1 | 1,000 | 1,100 | 100 | 50 | 0.7 s | 0 | about 1,646 | 145.8 ms |
| 2 | 50,000 | 55,000 | 10,000 | 200 | 10.5 s | 0 | about 5,263 | 142.9 ms |
| 3 | 100,000 | 110,000 | 10,000 | 300 | 13.5 s | 0 | about 8,167 | 144.0 ms |

| Run | confirmed | payment_failed | sold_out | already (retries) |
|---|---|---|---|---|
| 1 | 100 | 24 | 966 | 10 |
| 2 | 10,000 | 2,537 | 41,492 | 971 |
| 3 | 10,000 | 2,578 | 96,442 | 980 |

- **Correctness:** all 7 `verify.ts` checks passed after every run, with exactly N confirmed orders, stock 0, no duplicates and an empty DLQ. After run 3 the first read showed "queue drained" failing (depth 532) while orders were already exactly 10,000. A re-run a little later passed all 7 (depth 0). The AWS counters match the local run 3 closely (payment failures 2,537 and 2,578 against 2,556, idempotent retries 971 and 980 against 981).
- **Latency (runs 2 and 3):** average 36-38 ms, median 15-19 ms, p90 90-121 ms, max 328-577 ms.
- **HPA:** CPU read 120% (run 2) and 133% (run 3) of request, but the HPA only scaled to 4 pods after the 10-13 second bursts had ended. Two api pods handled all the traffic. The cap of 8 was never reached.
- **Cost, measured from the bill:**

| Item | Per hour | Per day |
|---|---|---|
| 3 nodes (`c7i-flex.large`) | $0.254 | $6.10 |
| EKS control plane | $0.100 | $2.40 |
| NAT gateway, disks, data (EC2-Other) | $0.064 | $1.53 |
| RDS `db.t4g.micro` | $0.025 | $0.59 |
| ALB | $0.024 | $0.57 |
| Public IPv4 addresses, KMS | $0.016 | $0.39 |
| **Total** | **$0.48** | **$11.60** |

  The stack ran from 24 Nov (about 12:15 IST) until it was destroyed on 28 Nov, and cost $43.04 for November. The estimate of about $0.5/hour was right. The problem was leaving it up.
- **Teardown check (28 Nov):** `list-clusters`, running instances, NAT gateways, load balancers, RDS instances, Elastic IPs and volumes all returned empty in ap-south-1. The resource tagging API still listed old items for a while after the destroy, so it is not a reliable check. The state bucket was kept.

## Phase 4 lessons
**Cost**
- The idle stack costs about $0.48/hour (about $11.60/day) whether or not it is used. **Destroy it the same day.** Stopping nodes does not help, because the control plane, NAT gateway, RDS and ALB keep billing.
- Cost Explorer lags by a day or more. Check what is really running with the list commands in `docs/aws-runbook.md`, not with the bill.
- Add a daily budget alert ($5/day) next to the $50 monthly one.

**AWS account and quotas**
- A quota request can be denied and the applied quota can still be enough. Check `get-service-quota` before assuming.
- The Free plan only launches free-tier-eligible instance types. List them before choosing a node type. `c7i-flex.large` (2 vCPU, 4 GB) works.
- The default CLI profile points at another account. Set `AWS_PROFILE` in every terminal and check the account ID before any Terraform command.
- `aws login` credentials are short-lived. Run `aws login --profile flashsale` at the start of every session. An `ExpiredToken` right after a fresh login happened once; logging in again fixed it and the cause was not confirmed (the Windows clock was reported as unsynchronised at the time).

**Terraform**
- An empty `.tf` file passes `terraform validate` and gives "No changes". Check file sizes when a plan shows fewer resources than expected.
- In PowerShell, quote each target: `terraform plan "-target=aws_ecr_repository.app"`. Unquoted, it is split at the dot.
- A failed node group is marked tainted and replaced on the next apply. A failed apply can simply be re-run.
- `terraform destroy` does not know about the ALB created by the load balancer controller, and it also deletes the ECR repos and the queues.

**Kubernetes and Helm**
- **Teardown order:** `helm uninstall flash-sale`, wait until the ALB is gone, then `terraform destroy`.
- Install the AWS Load Balancer Controller **once**. Running `helm upgrade` again regenerates the webhook certificate, the running pods keep the old one, and creating any Service or Ingress then fails with an x509 error. Fix: `kubectl rollout restart deployment/aws-load-balancer-controller -n kube-system`.
- The controller needs `--set region=ap-south-1 --set vpcId=<id>`, because the node metadata hop limit is 1.
- The controller chart version must match the IAM policy version (both 3.6.3 / v3.6.3).
- Metrics-server needs no special flags on EKS (unlike kind). The HPA shows `<unknown>` until pods are ready.
- Helm 4 has no `-a` or `--all` for `helm list`. Use `helm status <release>`.
- RDS PostgreSQL 16 requires SSL. `?sslmode=no-verify` in the URL makes the `pg` client use it.
- Never paste `database_url` anywhere. It contains the password and sits in the Terraform state (private, encrypted bucket).

**Images**
- ECR is empty after every destroy. Copy the CI-built `sha-...` images from GHCR into ECR at the start of a session.
- Do not rebuild locally and re-tag an existing tag. Tags are mutable, and the tag must always match the commit.
- PowerShell `docker login` with a pipe failed with 400. Use `$pw = aws ecr get-login-password ...` and `docker login --username AWS --password $pw <registry>`.

**Testing**
- Run `seed.ts` and `verify.ts` inside the cluster (`kubectl exec deploy/worker ...`). SQS `PurgeQueue` is allowed once per 60 seconds, so wait between seeds.
- SQS counters are approximate. A read right after a burst can show a non-zero depth. Wait and read again, and fix `verify.ts` to poll.
- The HPA reacts in 15 to 30 seconds. Bursts of 10 to 13 seconds finish first. Set a higher `minReplicas` before the final run.
- In PowerShell use `curl.exe` (not `curl`) and put JSON bodies in a file.
- Local and AWS numbers matched closely, so the local suite is a good predictor of correctness (not of throughput).

## Carried forward after Phase 4
- Crash between `confirm()` and `queue.publish()` (still open from Phase 3).
- `verify.ts` should poll until the queue is drained.
- HPA: higher `minReplicas` for the final run, and measure the real cap (it never went past 4 pods).
- Worker: one pod deleting messages one by one. Measure and consider more replicas.
- Automate the two Helm add-ons (metrics-server and the load balancer controller), or manage them from Terraform.
- CI should push to ECR (GitHub OIDC), or ECR should live outside the destroy cycle.
- Argo CD on EKS is not set up.
- Set a daily budget alert. Delete the state bucket at the very end (Phase 8).

## Phase 5 results (local, one laptop, 28-29 Nov 2026, $0)

### Item 1: waiting room
- **Design and decisions:** see the "Waiting room" rows in the table above.
- **Correctness (stock 1,000, 5,000 users, 200 VUs, `ADMIT_RATE` 500, after signed tickets):** 0% failed requests. Calls: 5,000 `join`, 9,750 `status`, 5,500 `buy`. 1,000 confirmed, all 7 `verify.ts` checks passed. Wait about 0.5 s (one poll interval), because users arrived more slowly than 500/s, so the gate did not hold anyone back in this run.
- **Attacks (all refused):** a bare `ticket: 1` gave 403. A made-up token gave 403. The same ticket used with a second idempotency key gave 403 (the first key got 402, a normal fake payment failure).
- **Not yet run:** a load test where the gate actually throttles (for example `ADMIT_RATE` 100 with 200 VUs should take about 30 s for 3,000 users and show waits of about 2 s), and any run on AWS.

### Item 2: connection pooler (measured, then skipped)
- 25 one-second samples of `pg_stat_activity` during a run: the worker held 1 connection (idle between inserts, occasionally active). The constant `active 1` is the watcher query itself. `max_connections` was 100 (local Postgres).
- On RDS run `show max_connections;` during the AWS session if you want to double-check (not done).

### Item 4: Razorpay (simulated webhooks)
- **Facts from Razorpay docs (read 29 Nov 2026):** test mode needs no KYC and uses `rzp_test_` keys. Webhooks carry `X-Razorpay-Signature`, an HMAC-SHA256 of the raw body. The same event can arrive more than once (the docs suggest the `x-razorpay-event-id` header for de-duplication, which we do not need because the handler is idempotent). Reply 2xx within 5 seconds. `payment.failed` can be followed by `payment.captured`. Retries run for 24 hours in live mode. The event shape is `event` plus `payload.payment.entity.{id, order_id, status}`.
- **Test (stock 10, `PAYMENT_MODE=webhook`, `RESERVATION_TTL_MS` 600000):** `/buy` gave 202 `payment_pending` and stock went 10 to 9. A good signed webhook gave `confirmed:true`. The same webhook again gave `confirmed:false` (harmless). A wrong signature gave 400. A tampered body with the old signature gave 400. The database held exactly 1 order.
- **Not run:** `payment.failed` ignored, unknown order id, and a payment arriving after the reservation expired (should log "refund needed").
- **Known limits:** a repeated `/buy` with the same key while payment is pending returns `already` without the `orderId`. A crash between `confirm()` and the queue publish still loses the order (the Phase 3 gap, same in this path).

### Phase 5 lessons
- **Time:** read the time inside Redis (`TIME`) in Lua, not in the app. Pods have slightly different clocks.
- **Idle time:** a rate-based gate must reset its clock when the line is empty, in the same script that hands out tickets.
- **Public repo:** default secrets in code are public. `WR_SECRET` and `RAZORPAY_WEBHOOK_SECRET` must come from a Secret on AWS, never the defaults.
- **Load generator limits:** 500 VUs opening connections at once to the Windows host gave 12.38% "connection refused" (2,032 of 16,406 requests). Iterations whose `join` failed were dropped, yet `verify.ts` still passed. 200 VUs gave 0%. Re-check on AWS, where k6 runs inside the cluster.
- **CI lint:** Biome parses k6 `.js` files as scripts and fails on `import`. Add each k6 script to the exclusions in `biome.json`. `npm run typecheck` and `npm run lint` before every push.
- **Helm values:** a block pasted with leading spaces becomes a child of the block above it. Symptom: `nil pointer evaluating interface {}.enabled`. Check with `helm lint` and with `helm template ... | Select-String`, both with and without `--set`.
- **Signed requests from PowerShell:** use `curl.exe --data-binary "@file"` (not `-d`, which strips newlines) and write the body with `Set-Content -NoNewline -Encoding ascii`, so the signed text and the sent text are identical.
- **Counting connections:** a `pg_stat_activity` query counts its own session.
- **Branch hygiene:** one branch per step, merge, delete the branch, then `git fetch -p`. Squash merges need `git branch -D`.

### Carried forward after Phase 5 (local part)
- Helm chart does not pass `WR_SECRET` yet. Do this before the AWS waiting-room test.
- Waiting room on AWS and a throttling load test are still to run.
- Each `/buy` with the gate on makes an extra Redis call (`advance`). Measure it at scale in Phase 7.
- Items 3, 5, 6, 7 and 8 need one short AWS session. Plan it (steps, cost per item, hard stop) before applying.
- The Phase 4 list above still stands (publish gap, `verify.ts` polling, HPA minimum replicas, worker throughput, add-on scripting, ECR cycle).

## Documentation rules
Record: decisions with the reason, measured numbers with the date and environment, gotchas as symptom plus fix, and open items.
Do not record: secrets (database URL, passwords, tokens, access keys), estimates written as facts (label them as estimates), one-off typing mistakes, and raw terminal output (keep the numbers and keep the evidence files separately).
