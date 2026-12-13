const { createConsumer } = require('./kafka');
const { applyRunVerdict } = require('./runProcessing');

/**
 * Consumes `run-processed` inside the API process so a settled run is written to
 * MongoDB and pushed to the runner (Socket.io when online, FCM when not) without
 * the processor needing database access.
 *
 * Started from server.js and never fatal: if Kafka is down the API still serves
 * requests, and the consumer group resumes from its committed offset when the
 * broker returns.
 */

const GROUP_ID = process.env.KAFKA_CONSUMER_GROUP || 'running-for-earning-api';
const TOPIC = 'run-processed';

let running = null;

/** @returns {Promise<boolean>} true when the consumer is live. */
async function startRunProcessedConsumer() {
  if (running) return true;

  const consumer = createConsumer(GROUP_ID, TOPIC, async ({ message }) => {
    const raw = message.value?.toString() ?? '';
    let verdict;

    try {
      verdict = JSON.parse(raw);
    } catch {
      // Nothing downstream can use it; log and let the offset advance.
      console.error('Skipping unparseable run-processed message:', raw.slice(0, 120));
      return;
    }

    const result = await applyRunVerdict(verdict);

    // applyRunVerdict is the idempotency guard: a redelivery lands here as a
    // duplicate and awards nothing.
    if (result.duplicate) {
      console.log(`run ${verdict.activityId} already ${result.status} — skipped`);
      return;
    }

    console.log(
      `run ${verdict.activityId} -> ${result.status}` +
        (result.ok ? ` (+${result.earnedPoints} points)` : '')
    );
  });

  try {
    await consumer.start();
    running = consumer;
    console.log(`Kafka consumer listening on ${TOPIC} (group ${GROUP_ID})`);
    return true;
  } catch (err) {
    console.error('Kafka consumer failed to start:', err.message);
    return false;
  }
}

async function stopRunProcessedConsumer() {
  if (!running) return;
  await running.stop();
  running = null;
}

module.exports = { GROUP_ID, TOPIC, startRunProcessedConsumer, stopRunProcessedConsumer };
