# Flash-Sale Ticket / Sneaker Drop: Final Service List

Last updated: 29 Nov 2026

**Language:** Node.js (TypeScript) | **Region:** ap-south-1 (Mumbai) | **Starting stock:** N = 10,000

## Build status (28 Nov 2026)

**Built and verified locally (Phase 1):** Redis (atomic Lua stock, reservations, idempotency), PostgreSQL (orders), SQS API via ElasticMQ, dead-letter queue, idempotency keys, fake payment service, worker, k6 load test, verification script. Docker Compose runs Redis, Postgres and ElasticMQ.

**Built and verified (Phase 2):** Docker images for the api and worker, GitHub Actions (check, smoke, publish), images on GHCR.

**Built and verified (Phase 3):** Kubernetes on kind, a Helm chart (api, worker, Redis, Postgres, ElasticMQ, HPA, Secret), metrics-server, Argo CD deploying from `main`.

**Built and verified (Phase 4, on AWS):** Terraform (S3 state, VPC, IAM with Pod Identity, EKS 1.36 with `app` and `loadgen` node groups, ECR, RDS PostgreSQL 16, SQS + DLQ), ALB through the AWS Load Balancer Controller, the same Helm chart on EKS (`values-aws.yaml`), k6 running on its own node inside AWS. 100,000 requests: exactly 10,000 confirmed orders, 0 failed requests, no duplicates. Everything was destroyed afterwards.

**Built and verified (Phase 5, locally, not yet on AWS):** waiting room on Redis (join, status, signed tickets, one ticket per idempotency key, gate on `/buy`, off by default, Helm switch), a k6 script for the waiting room, and a simulated Razorpay webhook payment mode (signed webhooks, `PAYMENT_MODE=webhook`). PgBouncer / RDS Proxy was measured and skipped (the worker used 1 of 100 connections).

**Next (Phase 5, one AWS session):** WAF, Secrets Manager, API Gateway, CloudFront / Route 53 / ACM, the waiting room on AWS, and Kafka / MSK only if time and credits allow. `WR_SECRET` must reach the chart from a Secret first.

**Not started:** WAF, API Gateway, CloudFront, Route 53, ACM, Secrets Manager, MSK, observability dashboards, final 1M run.

## Foundation
- Terraform CLI with an S3 backend (IaC, no HCP Terraform) *(built on AWS)*
- Docker (packaging)
- Kubernetes with HPA (pod autoscaling) *(built on kind and EKS; on EKS the HPA reacted only after short bursts)*
- Karpenter / Cluster Autoscaler (node autoscaling) *(not used: fixed node groups)*
- VPC (private networking) *(built on AWS)*
- IAM (least-privilege access) *(built on AWS: Pod Identity roles for the app and the load balancer controller)*
- Secrets Manager (credentials) *(not used: Kubernetes Secret, database URL passed from Terraform output)*

## Edge & Traffic
- Route 53 (DNS)
- CloudFront (CDN)
- WAF (bot and attack protection)
- ALB (load balancer) *(built on AWS, created by the AWS Load Balancer Controller from an Ingress)*
- API Gateway (rate limiting)
- ACM (HTTPS certificates)
- Waiting room / virtual queue (fair entry, built on Redis) *(built and tested locally; signed tickets; not yet on AWS)*

## Data
- Redis (atomic stock counter + reservation TTL, runs in-cluster) *(built locally and on AWS)*
- PostgreSQL / RDS (confirmed orders) *(built locally and on AWS: db.t4g.micro, PostgreSQL 16)*
- PgBouncer / RDS Proxy (connection pooling) *(skipped: measured 1 connection in use. The app-side pool is the fallback)*
- OpenSearch (typo-tolerant catalog search)
- S3 (product images, and the Terraform state bucket) *(state bucket built)*

## Async Processing
- **SQS** (task queue, chosen first; ElasticMQ locally) *(built locally and on AWS)*
- Dead-letter queue (failed messages) *(built locally and on AWS)*
- Kafka / MSK (events, analytics, optional)
- RabbitMQ (later experiment after the 1M proof, behind the same queue interface)

## Payments
- Razorpay or Stripe (with webhooks) *(simulated webhook flow built locally with self-signed events. No real Razorpay account used)*
- Fake payment service (80% success), the fallback, currently in use *(built locally)*
- Idempotency keys on `/buy` (no duplicate orders) *(built locally)*

## Delivery
- CI/CD (GitHub Actions, public repo)
- ECR (image registry) *(built on AWS; deleted by every `terraform destroy`)*
- Helm (K8s packaging) *(built; AWS overrides in `values-aws.yaml`)*
- Argo CD (GitOps deploys) *(built on kind; not yet on EKS)*

## Observability
- OpenTelemetry (instrumentation)
- Prometheus (metrics)
- Grafana (dashboards)
- Jaeger (tracing)
- Loki (logs)
- Alertmanager (alerts)

## Testing
- k6 (load test) *(built locally; on AWS it runs as a Job on a dedicated tainted node)*
- `seed.ts` and `verify.ts` (reset and check the success metric) *(built locally; on AWS they run inside the cluster with `kubectl exec`)*
- `migrate.ts` (applies `db/schema.sql` to RDS) *(built)*

> SES (emails) was removed. There are no real users, so no emails are needed.

---

## Core Flow
1. User -> Route 53 -> CloudFront/WAF -> ALB -> backend pods. With the waiting room on, the user first takes a signed ticket (`/queue/join`) and polls `/queue/status` until admitted, then calls `/buy` with the token
2. Backend runs one atomic Redis Lua script: checks the idempotency key, decrements stock **only if stock > 0** (never a bare `DECR`), and creates a reservation with a TTL
3. Fake payment runs. If it fails, or the reservation expires, stock is returned to Redis exactly once
4. On success the order is pushed to SQS (and Kafka, if kept)
5. Workers write the confirmed order to PostgreSQL (`ON CONFLICT DO NOTHING`), then handle invoice and analytics (no email step)

## Build Order
1. Core locally with Docker Compose (app, Redis, Postgres, SQS emulator) **(done)**
2. Docker images and CI/CD **(done)**
3. Kubernetes + Helm + Argo CD **(done)**
4. Terraform + cloud services **(done)**
5. Edge, security and payments **(in progress: waiting room, simulated payment webhooks done locally)**
6. Observability
7. k6 load test to prove no overselling
8. Optional: RabbitMQ experiment and write-up
