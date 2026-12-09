# Ticket: KAN-12 - Phase 2: Bronze landing - MinIO + Kafka Connect S3 sink
- **Type:** Requirement
- **Branch:** feat/KAN-12-bronze-minio-s3-sink
- **Current Stage:** BA
- **QA Retry Count:** 0 / 2

## BA Specification
- **Status:** PENDING
- **Summary / Expected vs. Actual:**
- **Acceptance Criteria:**
  - [ ] AC-1: Given ..., When ..., Then ...
- **Edge Cases & Non-Regression Scope:**
- **Open Questions:** None

## Design Inputs (from ticket + plan)
- Ticket scope: MinIO in compose (9000 S3 API / 9001 console) with mc init job creating buckets: lake-bronze, lake-silver, lake-gold, spark-checkpoints. Kafka Connect S3 sink: JSON format, topics rewards.public.*, time-based partitioning dt=YYYY-MM-DD, small flush interval for demo latency.
- Ticket ACs: (1) a DB change lands as a readable JSON object under lake-bronze/rewards.public.point_ledger/dt=YYYY-MM-DD/ within ~1 min; (2) all 4 CDC topics are sunk to bronze; (3) bucket structure and credentials come from .env (no hardcoded secrets).
- Plan doc: project-docs/big-data-pipeline-plan.md, section 5 Phase 2 (lines 98-101).
- Stack context: Phase 1 (KAN-11, merged via PR #21) provides kafka + kafka-connect (debezium/connect:2.7.3.Final) with the running rewards-cdc source connector publishing topics rewards.public.{users,point_ledger,redemptions,reward_items}. MinIO and minio-init service stubs already exist in analytics/docker-compose.yml (Phase 0 skeleton). analytics/.env.example already has MINIO_* entries.

## Dev Implementation
- **Design Approach:**
- **Files Changed:**
- **Tests Added & Executed:**
- **GitHub PR:**

## QA Verification
- **Verdict:** PENDING
- **AC Verification Notes:**
- **Regression Suite Status:**
- **Failure Details (if FAIL):**
