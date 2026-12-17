const { Kafka, logLevel } = require('kafkajs');
const { classifyActivityType } = require('./antiCheat');

// Every Kafka interaction in the API lives in this file. Routes only ever call
// `sendRunEvent` / `publishProcessedRun`, so kafkajs stays swappable and a broker
// outage cannot leak into request handlers as anything other than a rejected
// promise the caller handles.
//
// Topics (created by docker-compose.yml):
//   run-events          this API -> processor   (one message per accepted run)
//   run-processed       processor -> this API   (authoritative points/status)
//   heatmap-events      this API -> heatmap stream (accepted runs to fold into H3 cells)

const TOPICS = {
  RUN_EVENTS: 'run-events',
  RUN_PROCESSED: 'run-processed',
  HEATMAP_EVENTS: 'heatmap-events'
};

const CLIENT_ID = 'running-for-earning-backend';
const DEFAULT_BROKERS = 'localhost:9092';

let kafka = null;
let producer = null;
let producerReady = false;

/** Kafka is opt-out so a dev box without Docker still boots the API. */
function isKafkaEnabled() {
  return String(process.env.KAFKA_ENABLED ?? 'true').toLowerCase() !== 'false';
}

function brokers() {
  return (process.env.KAFKA_BROKERS || DEFAULT_BROKERS)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Lazily built client: one per process, retries handled by kafkajs. */
function getKafka() {
  if (!kafka) {
    kafka = new Kafka({
      clientId: CLIENT_ID,
      brokers: brokers(),
      logLevel: logLevel.NOTHING,
      retry: { initialRetryTime: 300, retries: 8 },
      connectionTimeout: 5000,
      // A broker that is not up yet must not stall a request for 30s.
      requestTimeout: 10000
    });
  }

  return kafka;
}

function getProducer() {
  if (!producer) {
    producer = getKafka().producer({
      // Runs are keyed by userId, so ordering per runner is preserved without
      // paying for idempotent-producer overhead on a single node.
      allowAutoTopicCreation: true,
      maxInFlightRequests: 1
    });
  }

  return producer;
}

/**
 * Connects the producer once. Safe to call repeatedly and safe to race.
 * Returns true when the producer is usable.
 */
async function initKafkaProducer() {
  if (!isKafkaEnabled()) {
    console.warn('Kafka disabled (KAFKA_ENABLED=false) — runs will be processed inline');
    return false;
  }

  if (producerReady) return true;

  try {
    await getProducer().connect();
    producerReady = true;
    console.log(`Kafka producer connected (${brokers().join(',')})`);
    return true;
  } catch (err) {
    producerReady = false;
    console.error('Kafka producer connection failed:', err.message);
    return false;
  }
}

async function disconnectProducer() {
  if (!producer || !producerReady) return;

  try {
    await producer.disconnect();
  } catch (err) {
    console.error('Kafka producer disconnect failed:', err.message);
  } finally {
    producerReady = false;
  }
}

/**
 * Publishes one accepted run for asynchronous processing.
 *
 * `value` shape is part of the pipeline contract — the PySpark job and the
 * Node processor both read it:
 *   { activityId, userId, distanceKm, durationMinutes, activityType, timestamp }
 *
 * `activityType` is informational only: both processors re-derive it from
 * `distanceKm` (and the API settles from the stored row), so a forged value
 * cannot relax validation or bypass the sprint cap.
 *
 * Throws when the broker is unreachable so POST /api/activities can answer 503
 * instead of silently queueing a run that will never be processed.
 */
async function sendRunEvent(runData) {
  const { activityId, userId, distanceKm, durationMinutes, timestamp } = runData;

  if (!activityId || !userId) {
    throw new Error('sendRunEvent requires activityId and userId');
  }

  if (!(await initKafkaProducer())) {
    const error = new Error('Kafka producer is not connected');
    error.code = 'KAFKA_UNAVAILABLE';
    throw error;
  }

  const event = {
    activityId: String(activityId),
    userId: String(userId),
    distanceKm: Number(distanceKm),
    durationMinutes: Number(durationMinutes),
    activityType: classifyActivityType(distanceKm),
    timestamp: (timestamp instanceof Date ? timestamp : new Date(timestamp ?? Date.now())).toISOString()
  };

  await getProducer().send({
    topic: TOPICS.RUN_EVENTS,
    messages: [
      {
        // Keying by user keeps a runner's runs on one partition, in order.
        key: event.userId,
        value: JSON.stringify(event),
        headers: { 'content-type': 'application/json', source: CLIENT_ID }
      }
    ]
  });

  return event;
}

/**
 * Publishes one accepted run for the streaming heatmap.
 *
 * `value` shape — read by spark/heatmap_stream.py:
 *   { activityId, userId, distanceKm, durationMinutes, timestamp }
 *
 * Deliberately small: the GPS track stays in MongoDB (`activities.routeGeoJSON`)
 * and the stream job loads it by activityId, so the log never carries thousands
 * of coordinates per run. Keyed by userId, like run-events, so one runner's runs
 * stay on a single partition while different runners spread across the topic's
 * partitions. The stream re-applies the anti-cheat verdict, so a run whose pace
 * is impossible is never folded into the map even if the message was forged.
 */
async function sendHeatmapEvent(runData) {
  const { activityId, userId, distanceKm, durationMinutes, timestamp } = runData;

  if (!activityId || !userId) {
    throw new Error('sendHeatmapEvent requires activityId and userId');
  }

  if (!(await initKafkaProducer())) {
    const error = new Error('Kafka producer is not connected');
    error.code = 'KAFKA_UNAVAILABLE';
    throw error;
  }

  const event = {
    activityId: String(activityId),
    userId: String(userId),
    distanceKm: Number(distanceKm),
    durationMinutes: Number(durationMinutes),
    timestamp: (timestamp instanceof Date ? timestamp : new Date(timestamp ?? Date.now())).toISOString()
  };

  await getProducer().send({
    topic: TOPICS.HEATMAP_EVENTS,
    messages: [
      {
        key: event.userId,
        value: JSON.stringify(event),
        headers: { 'content-type': 'application/json', source: CLIENT_ID }
      }
    ]
  });

  return event;
}

/**
 * Publishes the processor's verdict. The in-process consumer reads this to move
 * the activity to its final state and ping the user.
 */
async function publishProcessedRun(result) {
  if (!(await initKafkaProducer())) {
    throw new Error('Kafka producer is not connected');
  }

  await getProducer().send({
    topic: TOPICS.RUN_PROCESSED,
    messages: [
      {
        key: String(result.activityId),
        value: JSON.stringify({
          activityId: String(result.activityId),
          userId: String(result.userId),
          status: result.status,
          earnedPoints: Number(result.earnedPoints ?? 0),
          rejectionReason: result.rejectionReason ?? null,
          processedAt: new Date().toISOString()
        })
      }
    ]
  });
}

/**
 * Builds a consumer subscribed to one topic.
 * `eachMessage` is awaited, so a failing handler does not advance the offset.
 */
function createConsumer(groupId, topic, eachMessage) {
  const consumer = getKafka().consumer({
    groupId,
    // Small local batch so a single submitted run is not held back.
    sessionTimeout: 30000,
    heartbeatInterval: 3000
  });

  return {
    async start() {
      await consumer.connect();
      await consumer.subscribe({ topic, fromBeginning: false });
      await consumer.run({ eachMessage });
      return true;
    },
    async stop() {
      try {
        await consumer.disconnect();
      } catch (err) {
        console.error('Kafka consumer disconnect failed:', err.message);
      }
    }
  };
}

module.exports = {
  CLIENT_ID,
  TOPICS,
  createConsumer,
  disconnectProducer,
  initKafkaProducer,
  isKafkaEnabled,
  publishProcessedRun,
  sendHeatmapEvent,
  sendRunEvent
};
