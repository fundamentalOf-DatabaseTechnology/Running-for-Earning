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
const { initSockets } = require('./socket');

const app = express();
app.use(cors());
app.use(express.json());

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

server.listen(PORT, () => console.log(`Server on port ${PORT}`));