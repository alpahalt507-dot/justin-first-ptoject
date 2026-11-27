import { Router } from 'express';
import { get, run, now } from '../db.js';
import {
  clearSessionCookie, colorFor, hashPassword, loadUser, publicUser, requireAuth,
  revokeCurrentToken, setSessionCookie, signToken, verifyPassword,
} from '../auth.js';
import { rateLimit } from '../ratelimit.js';

export const authRouter = Router();

// Slows down credential stuffing: 20 attempts per IP per 15 minutes.
const loginLimiter = rateLimit({ name: 'login', windowMs: 15 * 60_000, max: 20 });
const registerLimiter = rateLimit({ name: 'register', windowMs: 60 * 60_000, max: 10 });

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HANDLE_RE = /^[a-z0-9_]{3,24}$/;

function bad(res, message) {
  return res.status(400).json({ error: message });
}

authRouter.post('/register', registerLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const handle = String(req.body?.handle || '').trim().toLowerCase().replace(/^@/, '');
    const password = String(req.body?.password || '');
    const displayName = String(req.body?.displayName || '').trim() || handle;

    if (!EMAIL_RE.test(email)) return bad(res, 'Enter a valid email address');
    if (!HANDLE_RE.test(handle)) return bad(res, 'Handle must be 3-24 characters: letters, numbers or underscore');
    if (password.length < 8) return bad(res, 'Password must be at least 8 characters');
    if (get('SELECT 1 AS x FROM users WHERE email = ?', email)) return bad(res, 'That email is already registered');
    if (get('SELECT 1 AS x FROM users WHERE handle = ?', handle) || get('SELECT 1 AS x FROM channels WHERE handle = ?', handle)) {
      return bad(res, 'That handle is taken');
    }

    const passwordHash = await hashPassword(password);
    const createdAt = now();
    const info = run(
      'INSERT INTO users (email, handle, display_name, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      email, handle, displayName, passwordHash, colorFor(handle), createdAt,
    );
    run(
      'INSERT INTO channels (owner_id, name, handle, color, about, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      info.lastInsertRowid, displayName, handle, colorFor(handle), `Videos from ${displayName}.`, createdAt,
    );

    const user = publicUser(loadUser(info.lastInsertRowid));
    const token = signToken(user);
    setSessionCookie(res, token);
    res.status(201).json({ user, token, session: { cookie: true, expiresInDays: 7 } });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const identifier = String(req.body?.identifier || req.body?.email || '').trim().toLowerCase().replace(/^@/, '');
    const password = String(req.body?.password || '');
    if (!identifier || !password) return bad(res, 'Email/handle and password are required');

    const row = get('SELECT * FROM users WHERE email = ? OR handle = ?', identifier, identifier);
    if (!row || !(await verifyPassword(password, row.password_hash))) {
      return res.status(401).json({ error: 'Wrong email/handle or password' });
    }
    const user = publicUser(loadUser(row.id));
    const token = signToken(user);
    setSessionCookie(res, token);
    res.json({ user, token, session: { cookie: true, expiresInDays: 7 } });
  } catch (err) {
    next(err);
  }
});

/** Session probe: 200 with user:null when anonymous, so the client can ask
 *  "am I signed in?" without treating the answer as an error. */
authRouter.get('/me', (req, res) => {
  res.json({ user: req.user || null });
});

/** Clears the httpOnly session cookie. Tokens are stateless, so clients holding a
 *  bearer token should simply discard it. */
authRouter.post('/logout', (req, res) => {
  revokeCurrentToken(req);
  clearSessionCookie(res);
  res.json({ ok: true });
});
