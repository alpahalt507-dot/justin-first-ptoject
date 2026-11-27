import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'justintube-sec-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'test-secret';
delete process.env.YOUTUBE_API_KEY;

const { createApp } = await import('../src/app.js');
const { rateLimit } = await import('../src/ratelimit.js');

const app = createApp();
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const ORIGIN = BASE;

test.after(() => server.close());

const json = (body, headers = {}) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers },
  body: JSON.stringify(body),
});

async function register(handle, email = `${handle}@example.com`) {
  const res = await fetch(`${BASE}/api/auth/register`, json({
    email, handle, password: 'correct-horse-1',
  }));
  return res;
}

// Minimal MP4 header: enough for the container signature check the upload route performs.
const TINY_MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'latin1'),
  Buffer.from([0x00, 0x00, 0x02, 0x00]),
  Buffer.from('isomiso2avc1mp41', 'latin1'),
  Buffer.alloc(8),
]);

let videoId = null;

async function uploadValid(token, title = 'Security test clip') {
  const form = new FormData();
  form.append('video', new Blob([TINY_MP4], { type: 'video/mp4' }), 'clip.mp4');
  form.append('title', title);
  form.append('duration', '12');
  const res = await fetch(`${BASE}/api/videos`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return res;
}

function sessionCookie(res) {
  const cookies = res.headers.getSetCookie?.() || [];
  const raw = cookies.find((c) => c.startsWith('jt_session='));
  return raw ? raw.split(';')[0] : null;
}

test('security headers are set on every response', async () => {
  const res = await fetch(`${BASE}/api/health`);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /frame-src https:\/\/www\.youtube\.com/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(res.headers.get('permissions-policy') || '', /camera=\(\)/);
  assert.match(res.headers.get('referrer-policy') || '', /strict-origin/);
});

test('login issues an httpOnly, SameSite=Lax session cookie', async () => {
  const reg = await register('cookieuser');
  assert.equal(reg.status, 201);
  const setCookie = reg.headers.getSetCookie().find((c) => c.startsWith('jt_session='));
  assert.ok(setCookie, 'session cookie missing');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, /Path=\//i);
  assert.match(setCookie, /Max-Age=\d+/i);

  // No token is required in JS space: the cookie alone authenticates.
  const me = await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: sessionCookie(reg) } });
  assert.equal(me.status, 200);
  const body = await me.json();
  assert.equal(body.user.handle, 'cookieuser');
});

test('logout clears the session cookie', async () => {
  const reg = await register('logoutuser', 'logout@example.com');
  const res = await fetch(`${BASE}/api/auth/logout`, json({}, { Cookie: sessionCookie(reg) }));
  assert.equal(res.status, 200);
  const cleared = res.headers.getSetCookie().find((c) => c.startsWith('jt_session='));
  assert.ok(/Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(cleared), `unexpected clear cookie: ${cleared}`);
});

test('a file with a real container header is accepted', async () => {
  const reg = await register('mediauser', 'media@example.com');
  const { token } = await reg.json();
  const res = await uploadValid(token);
  assert.equal(res.status, 201);
  const body = await res.json();
  videoId = body.video.id;
  assert.ok(videoId);
});

test('cookie-authenticated writes from another origin are blocked', async () => {
  const reg = await register('csrfuser', 'csrf@example.com');
  const cookie = sessionCookie(reg);
  const anyId = videoId;
  assert.ok(anyId, 'needs a video');

  const evil = await fetch(`${BASE}/api/videos/${anyId}/like`, json({}, {
    Cookie: cookie, Origin: 'https://evil.example',
  }));
  assert.equal(evil.status, 403);
  assert.equal((await evil.json()).code, 'CSRF');

  const sameOrigin = await fetch(`${BASE}/api/videos/${anyId}/like`, json({}, { Cookie: cookie }));
  assert.equal(sameOrigin.status, 200);

  const noOrigin = await fetch(`${BASE}/api/videos/${anyId}/like`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(noOrigin.status, 403);
});

test('bearer-token writes are not affected by the CSRF guard', async () => {
  const reg = await register('beareruser', 'bearer@example.com');
  const { token } = await reg.json();
  const id = videoId;
  const res = await fetch(`${BASE}/api/videos/${id}/like`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 200);
});

test('upload rejects bytes that are not a real video container', async () => {
  const reg = await register('uploaduser', 'upload@example.com');
  const { token } = await reg.json();
  const form = new FormData();
  form.append('video', new Blob([Buffer.from('this is definitely not a video file')], { type: 'video/mp4' }), 'fake.mp4');
  form.append('title', 'Not a real video');
  const res = await fetch(`${BASE}/api/videos`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  assert.equal(res.status, 415);
  assert.equal((await res.json()).code, 'BAD_MEDIA');
});

test('rate limiter returns 429 with Retry-After once the window is full', async () => {
  const scratch = express();
  scratch.get('/limited', rateLimit({ name: 'test', windowMs: 60_000, max: 2 }), (_req, res) => res.json({ ok: true }));
  const srv = scratch.listen(0);
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${srv.address().port}/limited`;
  try {
    assert.equal((await fetch(url)).status, 200);
    assert.equal((await fetch(url)).status, 200);
    const third = await fetch(url);
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) > 0);
    assert.equal((await third.json()).code, 'RATE_LIMITED');
  } finally {
    srv.close();
  }
});

test('unknown API routes answer with JSON 404', async () => {
  const res = await fetch(`${BASE}/api/does-not-exist`);
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('content-type').includes('application/json'), true);
});
