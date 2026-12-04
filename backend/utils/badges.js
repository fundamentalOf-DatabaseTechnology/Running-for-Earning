const Badge = require('../models/Badge');

/** Badge awarded when an organizer scans a runner at an event. */
const EVENT_PARTICIPANT = {
  name: 'Event Participant',
  description: 'Checked in at a Running for Earning event.',
  iconUrl: null
};

/** The default badge, created on first use so scans never fail on a fresh DB. */
async function getOrCreateEventParticipantBadge() {
  return Badge.findOneAndUpdate(
    { name: EVENT_PARTICIPANT.name },
    { $setOnInsert: EVENT_PARTICIPANT },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );
}

module.exports = { EVENT_PARTICIPANT, getOrCreateEventParticipantBadge };
