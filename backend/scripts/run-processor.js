#!/usr/bin/env node
/**
 * Dev stand-in for the PySpark streaming job.
 *
 *   node scripts/run-processor.js
 *
 * Consumes `run-events`, computes points through the shared processor
 * (utils/runProcessing.js), then publishes the verdict to `run-processed` — which
 * the API consumes to finalise the row and notify the runner.
 *
 * This exists so the async pipeline is complete before the Spark job is written.
 * When PySpark takes over `run-events`, stop this worker; the API side
 * (`run-processed` consumer) stays exactly the same. The two must not run at once:
 * both would claim the same `pending` rows and the faster one wins.
 *
 * Ctrl+C disconnects cleanly so a restarted worker does not leave a zombie
 * consumer group member behind.
 *
 * Note the deliberate absence of a database connection: this worker only reads
 * Kafka and writes Kafka. That is precisely the shape the Spark job will have.
 */
require('dotenv').config();

const { createConsumer, publishProcessedRun } = require('../utils/kafka');
const { computeRunVerdict } = require('../utils/runProcessing');

const GROUP_ID = process.env.KAFKA_PROCESSOR_GROUP || 'running-for-earning-run-processor';

async function main() {
  const consumer = createConsumer(GROUP_ID, 'run-events', async ({ message }) => {
    const raw = message.value?.toString() ?? '';
    let event;

    try {
      event = JSON.parse(raw);
    } catch {
      // A malformed payload can never be processed by anyone: log and move on
      // instead of blocking the partition forever.
      console.error('Skipping unparseable run event:', raw.slice(0, 120));
      return;
    }

    if (!event.activityId || !event.userId) {
      console.error('Skipping run event without ids:', raw.slice(0, 120));
      return;
    }

    // Pure compute — no database access here, which is what lets the Spark job
    // take this over without changing the rest of the pipeline.
    const verdict = computeRunVerdict(event);

    console.log(
      `run ${event.activityId} -> ${verdict.status}` +
        (verdict.ok ? ` (+${verdict.earnedPoints} points)` : ` (${verdict.rejectionReason})`)
    );

    // The API consumes this and does the database work + notification.
    await publishProcessedRun({
      activityId: event.activityId,
      userId: event.userId,
      status: verdict.status,
      earnedPoints: verdict.earnedPoints,
      rejectionReason: verdict.rejectionReason
    });
  });

  await consumer.start();
  console.log(`Processor listening on run-events (group ${GROUP_ID})`);

  const shutdown = async (signal) => {
    console.log(`\n${signal} received, shutting down…`);
    await consumer.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Run processor failed:', err.message);
  process.exit(1);
});
