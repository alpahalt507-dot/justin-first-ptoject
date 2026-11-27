import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'justintube-test-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'test-secret';

const { createApp } = await import('../src/app.js');

const app = createApp();
const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(pathname, { method = 'GET', token, body, form, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (form) init.body = form;
  else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(base + pathname, init);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { res, data };
}

const credentials = { email: 'test@example.com', handle: 'tester', password: 'supersecret', displayName: 'Test User' };
let token;
let videoId;

test('health endpoint reports an empty library', async () => {
  const { res, data } = await call('/api/health');
  assert.equal(res.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.videos, 0);
});

test('register creates a user with a channel', async () => {
  const { res, data } = await call('/api/auth/register', { method: 'POST', body: credentials });
  assert.equal(res.status, 201);
  assert.ok(data.token);
  assert.equal(data.user.handle, 'tester');
  assert.ok(data.user.channel.id);
  token = data.token;
});

test('duplicate email and taken handle are rejected', async () => {
  const dupEmail = await call('/api/auth/register', { method: 'POST', body: { ...credentials, handle: 'other' } });
  assert.equal(dupEmail.res.status, 400);
  const dupHandle = await call('/api/auth/register', { method: 'POST', body: { ...credentials, email: 'x@y.dev' } });
  assert.equal(dupHandle.res.status, 400);
});

test('login rejects a bad password and accepts the good one', async () => {
  const bad = await call('/api/auth/login', { method: 'POST', body: { identifier: 'test@example.com', password: 'nope-nope' } });
  assert.equal(bad.res.status, 401);
  const good = await call('/api/auth/login', { method: 'POST', body: { identifier: 'tester', password: credentials.password } });
  assert.equal(good.res.status, 200);
  assert.ok(good.data.token);
});

// Minimal but structurally valid MP4/JPEG headers so the signature check passes.
const MP4_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'latin1'),
  Buffer.from([0x00, 0x00, 0x02, 0x00]),
  Buffer.from('isomiso2avc1mp41', 'latin1'),
  Buffer.alloc(4096, 0x21),
]);
const JPEG_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(512, 0x11),
]);

const mp4 = () => new Blob([MP4_BYTES], { type: 'video/mp4' });
const jpeg = () => new Blob([JPEG_BYTES], { type: 'image/jpeg' });

test('upload requires authentication', async () => {
  const form = new FormData();
  form.append('video', new Blob(['fake'], { type: 'video/mp4' }), 'clip.mp4');
  form.append('title', 'No auth');
  const { res } = await call('/api/videos', { method: 'POST', form });
  assert.equal(res.status, 401);
});

test('authenticated upload stores a video with metadata', async () => {
  const form = new FormData();
  form.append('video', mp4(), 'clip.mp4');
  form.append('poster', jpeg(), 'poster.jpg');
  form.append('title', 'My first upload');
  form.append('description', 'Recorded on a laptop');
  form.append('category', 'Coding');
  form.append('duration', '42');

  const { res, data } = await call('/api/videos', { method: 'POST', form, token });
  assert.equal(res.status, 201);
  assert.equal(data.video.title, 'My first upload');
  assert.equal(data.video.durationLabel, '0:42');
  assert.equal(data.video.channel.handle, 'tester');
  videoId = data.video.id;
});

test('upload rejects a bad title', async () => {
  const form = new FormData();
  form.append('video', mp4(), 'clip.mp4');
  form.append('title', 'no');
  const { res } = await call('/api/videos', { method: 'POST', form, token });
  assert.equal(res.status, 400);
});

test('listing and search return the uploaded video', async () => {
  const all = await call('/api/videos?limit=10');
  assert.equal(all.data.total, 1);
  assert.equal(all.data.videos[0].id, videoId);

  const hit = await call('/api/videos?q=first');
  assert.equal(hit.data.videos.length, 1);

  const miss = await call('/api/videos?q=zzzz');
  assert.equal(miss.data.videos.length, 0);

  const byCategory = await call('/api/videos?category=Coding');
  assert.equal(byCategory.data.videos.length, 1);
  const otherCategory = await call('/api/videos?category=Music');
  assert.equal(otherCategory.data.videos.length, 0);
});

test('streaming supports byte ranges and rejects invalid ranges', async () => {
  const partial = await fetch(`${base}/api/videos/${videoId}/stream`, { headers: { Range: 'bytes=0-1023' } });
  assert.equal(partial.status, 206);
  const size = MP4_BYTES.length;
  assert.equal(partial.headers.get('content-range'), `bytes 0-1023/${size}`);
  assert.equal(partial.headers.get('accept-ranges'), 'bytes');
  const buf = Buffer.from(await partial.arrayBuffer());
  assert.equal(buf.length, 1024);

  const suffix = await fetch(`${base}/api/videos/${videoId}/stream`, { headers: { Range: 'bytes=-512' } });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), `bytes ${size - 512}-${size - 1}/${size}`);

  const invalid = await fetch(`${base}/api/videos/${videoId}/stream`, { headers: { Range: `bytes=${size + 500}-${size + 900}` } });
  assert.equal(invalid.status, 416);

  const whole = await fetch(`${base}/api/videos/${videoId}/stream`);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-length'), String(size));
});

test('poster falls back to a generated SVG when no image was uploaded', async () => {
  const form = new FormData();
  form.append('video', mp4(), 'clip.mp4');
  form.append('title', 'Poster fallback test');
  const created = await call('/api/videos', { method: 'POST', form, token });
  const res = await fetch(`${base}${created.data.video.poster}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(await res.text(), /^<svg/);
});

test('likes toggle and are reflected in the video payload', async () => {
  const first = await call(`/api/videos/${videoId}/like`, { method: 'POST', token });
  assert.equal(first.data.liked, true);
  assert.equal(first.data.likes, 1);

  const detail = await call(`/api/videos/${videoId}`, { token });
  assert.equal(detail.data.liked, true);
  assert.equal(detail.data.video.likes, 1);

  const second = await call(`/api/videos/${videoId}/like`, { method: 'POST', token });
  assert.equal(second.data.liked, false);
  assert.equal(second.data.likes, 0);
});

test('comments can be posted and listed', async () => {
  const empty = await call('/api/videos');
  assert.equal(empty.res.status, 200);
  const post = await call(`/api/videos/${videoId}/comments`, { method: 'POST', token, body: { body: 'First!' } });
  assert.equal(post.res.status, 201);

  const list = await call(`/api/videos/${videoId}/comments`);
  assert.equal(list.data.comments.length, 1);
  assert.equal(list.data.comments[0].body, 'First!');
  assert.equal(list.data.comments[0].author.handle, 'tester');
});

test('subscriptions toggle and expose the channel feed', async () => {
  const channelId = (await call('/api/auth/me', { token })).data.user.channel.id;
  const sub = await call(`/api/channels/${channelId}/subscribe`, { method: 'POST', token });
  assert.equal(sub.data.subscribed, true);
  assert.equal(sub.data.subscribers, 1);

  const me = await call('/api/me/subscriptions', { token });
  assert.equal(me.data.channels.length, 1);
  assert.equal(me.data.videos.length, 2);

  const unsub = await call(`/api/channels/${channelId}/subscribe`, { method: 'POST', token });
  assert.equal(unsub.data.subscribed, false);
});

test('views and watch history are recorded per user', async () => {
  const view = await call(`/api/videos/${videoId}/view`, { method: 'POST', token, body: { position: 12 } });
  assert.equal(view.data.views, 1);

  const history = await call('/api/me/history', { token });
  assert.equal(history.data.videos.length, 1);
  assert.equal(history.data.videos[0].id, videoId);
  assert.equal(history.data.videos[0].position, 12);

  const anonymous = await call(`/api/videos/${videoId}/view`, { method: 'POST' });
  assert.equal(anonymous.data.views, 2);
});

test('home builds personalised rows for a signed-in user', async () => {
  const guest = await call('/api/home');
  assert.equal(guest.res.status, 200);
  assert.equal(guest.data.rows[0].id, 'trending');

  const mine = await call('/api/home', { token });
  assert.equal(mine.data.rows[0].id, 'recent');
  assert.ok(mine.data.grid.length >= 2);
});

test('only the owner can delete a video', async () => {
  const other = await call('/api/auth/register', {
    method: 'POST',
    body: { email: 'other@example.com', handle: 'otheruser', password: 'anothersecret', displayName: 'Other' },
  });
  const forbidden = await call(`/api/videos/${videoId}`, { method: 'DELETE', token: other.data.token });
  assert.equal(forbidden.res.status, 403);

  const ok = await call(`/api/videos/${videoId}`, { method: 'DELETE', token });
  assert.equal(ok.res.status, 200);
  const gone = await call(`/api/videos/${videoId}`);
  assert.equal(gone.res.status, 404);
});
