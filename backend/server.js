const express = require('express');
const http = require('http');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const activityRoutes = require('./routes/activities');
const productRoutes = require('./routes/products');
const redemptionRoutes = require('./routes/redemptions');
const organizationRoutes = require('./routes/organizations');
const eventRoutes = require('./routes/events');
const feedRoutes = require('./routes/feed');
const commentRoutes = require('./routes/comments');
const ledgerRoutes = require('./routes/ledger');
const organizerRoutes = require('./routes/organizer');
const adminRoutes = require('./routes/admin');
const chatRoutes = require('./routes/chats');
const notificationRoutes = require('./routes/notifications');
const uploadRoutes = require('./routes/uploads');
const heatmapRoutes = require('./routes/heatmap');
const { initSockets } = require('./socket');
const { initKafkaProducer, disconnectProducer, isKafkaEnabled } = require('./utils/kafka');
const { startRunProcessedConsumer, stopRunProcessedConsumer } = require('./utils/runConsumer');
const { UPLOAD_ROOT, storageMode } = require('./utils/storage');

const app = express();
app.use(cors());
app.use(express.json());

// Local-fallback uploads are served straight from disk; R2 mode serves them
// from the bucket's public URL instead.
app.use('/uploads', express.static(UPLOAD_ROOT, { maxAge: '1h' }));

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/activities', activityRoutes);
app.use('/api/products', productRoutes);
app.use('/api/redemptions', redemptionRoutes);
app.use('/api/organizations', organizationRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/feed', feedRoutes);
app.use('/api/comments', commentRoutes);
app.use('/api/ledger', ledgerRoutes);
app.use('/api/organizer', organizerRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/chats', chatRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/uploads', uploadRoutes);
app.use('/api/heatmap', heatmapRoutes);

const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI;

mongoose.connect(MONGO_URI)
  .then(() => console.log('MongoDB connected'))
  .catch(err => {
    console.error('MongoDB connection error:', err.message);
    if (err.name === 'MongooseServerSelectionError') {
      console.error(
        'Could not reach any MongoDB server. Check that outbound TCP 27017 is allowed ' +
        'on this network and that your current public IP is in Atlas > Network Access.'
      );
    }
  });

app.get('/', (req, res) => res.send('Backend is running'));

const DB_STATES = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    db: DB_STATES[mongoose.connection.readyState] || 'unknown'
  });
});


const PORT = process.env.PORT || 5000;

// Socket.io needs the raw HTTP server, not the Express app.
const server = http.createServer(app);
initSockets(server);

// Kafka is optional: the API serves requests regardless, and a broker that is
// not up yet only means runs wait in `pending` until it is. The producer is
// connected *before* listening so the first POST already sees a real state, but
// a failed connection only degrades the run pipeline — it never stops the API.
//
// The wait is bounded. kafkajs retries with exponential backoff, so a broker that
// is simply not running costs ~64s before it gives up, and `npm start` would look
// hung for a minute. Past the deadline the port opens anyway and the connection
// keeps retrying in the background; `sendRunEvent` calls `initKafkaProducer()`
// again on every publish, so the first successful connection is picked up.
const KAFKA_STARTUP_DEADLINE_MS = 8000;

const startKafka = async () => {
  if (!isKafkaEnabled()) return;

  console.log('Connecting Kafka producer…');

  const connecting = initKafkaProducer();

  const connected = await Promise.race([
    connecting,
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve('deadline'), KAFKA_STARTUP_DEADLINE_MS);
      // Never hold the process open just for this timer.
      if (typeof timer.unref === 'function') timer.unref();
    })
  ]);

  const startConsumer = async () => {
    try {
      await startRunProcessedConsumer();
    } catch (err) {
      console.error('Kafka consumer startup failed:', err.message);
    }
  };

  if (connected === 'deadline') {
    console.warn(
      `Kafka not reachable within ${KAFKA_STARTUP_DEADLINE_MS}ms — listening anyway. ` +
        'POST /api/activities will answer 503 until the broker is reachable.'
    );

    // Pick the pipeline up whenever the broker does come back.
    connecting
      .then((ok) => (ok ? startConsumer() : undefined))
      .catch(() => undefined);

    return;
  }

  if (!connected) {
    console.warn('Kafka unavailable — POST /api/activities will answer 503 until it is reachable');
    return;
  }

  await startConsumer();
};

/** Let `docker compose down` / Ctrl+C drain the consumer before exiting. */
const shutdown = async (signal) => {
  console.log(`\n${signal} received, shutting down…`);

  await stopRunProcessedConsumer();
  await disconnectProducer();
  server.close(() => process.exit(0));

  // Do not hang forever on a stuck socket.
  setTimeout(() => process.exit(0), 5000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Producer first, then listen: a broker that is down delays startup by at most
// the kafkajs timeouts and still boots the API, it never throws out of here.
const start = async () => {
  await startKafka();

  server.listen(PORT, () => {
    console.log(`Server on port ${PORT}`);
    console.log(`Image storage: ${storageMode() === 'r2' ? 'Cloudflare R2' : 'local disk (backend/uploads)'}`);
  });
};

start();