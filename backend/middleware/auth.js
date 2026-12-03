const jwt = require('jsonwebtoken');
const User = require('../models/User');

/**
 * Verifies the Bearer token issued by POST /api/auth/login and attaches the
 * matching user to the request. Needed by endpoints that depend on the caller's
 * identity or role (the mock middleware always resolves the first user).
 */
async function requireAuth(req, res, next) {
  const [scheme, token] = (req.headers.authorization || '').split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ message: 'Authentication token missing' });
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    console.error('JWT_SECRET is not configured');
    return res.status(500).json({ message: 'Authentication is not configured' });
  }

  let payload;
  try {
    payload = jwt.verify(token, secret);
  } catch (err) {
    if (err.name === 'TokenExpiredError' || err.name === 'JsonWebTokenError') {
      return res.status(401).json({ message: 'Invalid or expired token' });
    }
    console.error('Token verification error:', err);
    return res.status(500).json({ message: 'Authentication failed' });
  }

  try {
    const user = await User.findById(payload.id);

    if (!user) {
      return res.status(401).json({ message: 'User no longer exists' });
    }

    if (user.isBanned) {
      return res.status(403).json({ message: 'Account is banned' });
    }

    req.user = user;
    req.userId = user._id;
    return next();
  } catch (err) {
    console.error('Auth lookup error:', err.message);
    return res.status(503).json({ message: 'Database unavailable. Please try again later.' });
  }
}

/** Must run after requireAuth. Allows only the given roles. */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    if (!roles.includes(req.user.role)) {
      return res
        .status(403)
        .json({ message: `Only ${roles.join(' or ')} users can access this resource` });
    }

    return next();
  };
}

module.exports = { requireAuth, requireRole };
