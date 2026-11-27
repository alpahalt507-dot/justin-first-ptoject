import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { get, run } from './db.js';
import { COOKIE_SECURE, SESSION_COOKIE, SESSION_TTL_MS, jwtSecret, PALETTE } from './config.js';

const TOKEN_TTL = '7d';

export const hashPassword = (plain) => bcrypt.hash(plain, 10);
export const verifyPassword = (plain, hash) => bcrypt.compare(plain, hash);

export function signToken(user) {
  return jwt.sign({ sub: user.id, handle: user.handle, jti: crypto.randomUUID() }, jwtSecret(), { expiresIn: TOKEN_TTL });
}

/** Server-side logout: the token id is blacklisted until its natural expiry, so a
 *  copied cookie stops working the moment the user signs out. */
export function revokeCurrentToken(req) {
  const token = tokenFrom(req);
  if (!token) return false;
  try {
    const payload = jwt.verify(token, jwtSecret());
    if (!payload.jti) return false;
    run('INSERT OR IGNORE INTO revoked_tokens (jti, expires_at) VALUES (?, ?)',
      payload.jti, new Date(payload.exp * 1000).toISOString());
    return true;
  } catch {
    return false;
  }
}

export function colorFor(seed) {
  let sum = 0;
  for (const ch of String(seed)) sum = (sum * 31 + ch.charCodeAt(0)) % 100000;
  return PALETTE[sum % PALETTE.length];
}

export function loadUser(id) {
  return get(
    `SELECT u.id, u.email, u.handle, u.display_name, u.avatar_color, u.created_at,
            c.id AS channel_id, c.name AS channel_name, c.handle AS channel_handle, c.color AS channel_color
       FROM users u
       LEFT JOIN channels c ON c.owner_id = u.id
      WHERE u.id = ?`,
    id,
  );
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    handle: row.handle,
    displayName: row.display_name,
    avatarColor: row.avatar_color,
    letter: (row.display_name || row.handle || '?').trim().charAt(0).toUpperCase(),
    createdAt: row.created_at,
    channel: row.channel_id
      ? { id: row.channel_id, name: row.channel_name, handle: row.channel_handle, color: row.channel_color }
      : null,
  };
}

function cookieValue(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}

/** Bearer for API clients/tests, httpOnly cookie for browsers. */
function tokenFrom(req) {
  const header = req.get('authorization') || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return cookieValue(req, SESSION_COOKIE);
}

const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: COOKIE_SECURE,
  path: '/',
});

export function setSessionCookie(res, token) {
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), maxAge: SESSION_TTL_MS });
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

/** Attaches req.user (or null) and never throws. */
export function attachUser(req, _res, next) {
  req.user = null;
  const token = tokenFrom(req);
  if (!token) return next();
  try {
    const payload = jwt.verify(token, jwtSecret());
    if (payload.jti && get('SELECT 1 AS x FROM revoked_tokens WHERE jti = ?', payload.jti)) return next();
    const row = loadUser(payload.sub);
    if (row) req.user = publicUser(row);
  } catch {
    /* invalid or expired token -> anonymous */
  }
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  next();
}
