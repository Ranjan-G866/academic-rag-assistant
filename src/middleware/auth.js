import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export const AUTH_COOKIE_NAME = 'academic_rag_session';
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

// Generated once per process if JWT_SECRET is not configured yet (avoids crashing deploys
// while never using a hardcoded weak secret). Set JWT_SECRET in .env / Render for persistence.
let ephemeralSecret = null;

function getJwtSecret() {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(32).toString('hex');
    console.warn(
      '[Auth] JWT_SECRET is missing or shorter than 16 chars; using an ephemeral session secret for this process. Set JWT_SECRET in your environment so logins persist across restarts.'
    );
  }
  return ephemeralSecret;
}

function isHttpsRequest(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

export function signSessionToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      name: user.name,
      email: user.email,
      isGuest: Boolean(user.isGuest),
    },
    getJwtSecret(),
    { expiresIn: TOKEN_TTL_SECONDS }
  );
}

export function issueAuthCookie(req, res, user) {
  const token = signSessionToken(user);
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(req),
    maxAge: TOKEN_TTL_SECONDS * 1000,
    path: '/',
  });
  return token;
}

export function clearAuthCookie(req, res) {
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(req),
    path: '/',
  });
}

function extractToken(req) {
  const cookieToken = req.cookies?.[AUTH_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return cookieToken.trim();
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }

  return null;
}

/**
 * Protects API and file routes so every user can only access their own PDFs & chunks.
 */
export function requireAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }

  try {
    const payload = jwt.verify(token, getJwtSecret());
    req.user = {
      id: String(payload.sub),
      name: payload.name || 'Student',
      email: payload.email || '',
      isGuest: Boolean(payload.isGuest),
    };
    return next();
  } catch {
    return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
  }
}
