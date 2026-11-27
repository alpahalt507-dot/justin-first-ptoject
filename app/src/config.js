import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');

export const NODE_ENV = process.env.NODE_ENV || 'development';
export const IS_PROD = NODE_ENV === 'production';
export const PORT = Number(process.env.PORT || 4000);

/* Session cookie: httpOnly + SameSite=Lax, Secure automatically in production. */
export const SESSION_COOKIE = 'jt_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const COOKIE_SECURE = process.env.COOKIE_SECURE
  ? process.env.COOKIE_SECURE === 'true'
  : IS_PROD;
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const SEED_DIR = path.join(DATA_DIR, 'seed');
export const DB_FILE = process.env.DB_FILE ? path.resolve(process.env.DB_FILE) : path.join(DATA_DIR, 'justintube.db');
export const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 512 * 1024 * 1024);

// Storage must be writable before anything else loads; fail with a message that
// names the path instead of a bare stack (serverless platforms boot read-only).
for (const dir of [DATA_DIR, UPLOAD_DIR, SEED_DIR]) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (err) {
    const hint = /read-only|EROFS|EACCES|ENOTDIR/.test(`${err.code} ${err.message}`)
      ? 'This filesystem is read-only. Serverless platforms (Vercel, Netlify Functions, Lambda) cannot host SQLite or uploads — set DATA_DIR to a persistent volume, or run on a host with a disk (Docker/Render/Fly).'
      : 'Check that DATA_DIR exists and is writable by the process user.';
    throw new Error(`Storage not writable: ${dir} (${err.code || err.message}). ${hint}`);
  }
}

/** JWT secret: env wins, otherwise a secret persisted next to the database so restarts keep sessions valid. */
export function jwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = path.join(DATA_DIR, '.jwt-secret');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

export const CATEGORIES = ['All', 'Trending', 'Music', 'Coding', 'Travel', 'Cooking', 'Tech', 'Film', 'Nature', 'Live'];

/* YouTube: the Data API key stays server-side; playback uses the public IFrame API. */
export const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY || '';
export const YOUTUBE_REGION = process.env.YOUTUBE_REGION || 'US';

export const PALETTE = ['#e50914', '#3ea6ff', '#2ba640', '#ff9a3c', '#b44cff', '#00b8a9', '#ff5c8a', '#f4c20d'];
