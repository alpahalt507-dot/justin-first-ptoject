import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'justintube-yt-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'test.db');
process.env.JWT_SECRET = 'test-secret';
delete process.env.YOUTUBE_API_KEY; // exercise the keyless paths

const {
  parseYouTubeInput, parseIsoDuration, describePlayerError, hasApiKey,
} = await import('../src/youtube.js');
const { createApp } = await import('../src/app.js');

const app = createApp();
const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const call = async (pathname) => {
  const res = await fetch(base + pathname);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { res, data };
};

test('parses every common YouTube link shape', () => {
  const cases = [
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ', null],
    ['https://youtu.be/dQw4w9WgXcQ?t=42', 'dQw4w9WgXcQ', null],
    ['https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ', 'dQw4w9WgXcQ', null],
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVMdQw4w9WgXcQ', 'dQw4w9WgXcQ', 'RDAMVMdQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ', null],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ', null],
    ['https://www.youtube.com/live/dQw4w9WgXcQ', 'dQw4w9WgXcQ', null],
    ['dQw4w9WgXcQ', 'dQw4w9WgXcQ', null],
  ];
  for (const [input, videoId, listId] of cases) {
    const parsed = parseYouTubeInput(input);
    assert.ok(parsed, `expected a match for ${input}`);
    assert.equal(parsed.videoId, videoId, input);
    assert.equal(parsed.listId, listId, input);
  }
});

test('parses playlist-only links and rejects noise', () => {
  const list = parseYouTubeInput('https://www.youtube.com/playlist?list=PLwclSMR0kf70FNpMHLh5aB7ctSX0azz-J');
  assert.equal(list.videoId, null);
  assert.equal(list.listId, 'PLwclSMR0kf70FNpMHLh5aB7ctSX0azz-J');

  assert.equal(parseYouTubeInput('just some words'), null);
  assert.equal(parseYouTubeInput('https://vimeo.com/12345'), null);
  assert.equal(parseYouTubeInput(''), null);
});

test('parses ISO-8601 video durations', () => {
  assert.equal(parseIsoDuration('PT10S'), 10);
  assert.equal(parseIsoDuration('PT1M30S'), 90);
  assert.equal(parseIsoDuration('PT1H2M3S'), 3723);
  assert.equal(parseIsoDuration('P1DT1H'), 90000);
  assert.equal(parseIsoDuration('nonsense'), 0);
  assert.equal(parseIsoDuration(undefined), 0);
});

test('maps player error codes to actionable copy', () => {
  assert.match(describePlayerError(101), /does not allow/i);
  assert.match(describePlayerError(150), /does not allow/i);
  assert.match(describePlayerError(100), /private or has been removed/i);
  assert.match(describePlayerError(2), /invalid/i);
  assert.match(describePlayerError(5), /HTML5/i);
  assert.match(describePlayerError(999), /could not play/i);
});

test('config reports that search is not configured without a key', async () => {
  assert.equal(hasApiKey(), false);
  const { res, data } = await call('/api/youtube/config');
  assert.equal(res.status, 200);
  assert.equal(data.searchConfigured, false);
  assert.equal(data.player, 'iframe-api');
});

test('search returns a clear 503 instead of a broken UI', async () => {
  const { res, data } = await call('/api/youtube/search?q=lofi');
  assert.equal(res.status, 503);
  assert.equal(data.code, 'NO_API_KEY');
  assert.match(data.error, /YOUTUBE_API_KEY/);
});

test('invalid ids are rejected before any upstream call', async () => {
  const badVideo = await call('/api/youtube/video/too-short');
  assert.equal(badVideo.res.status, 400);
  assert.equal(badVideo.data.code, 'BAD_ID');

  const badList = await call('/api/youtube/playlist/%21%21%21');
  assert.equal(badList.res.status, 400);
  assert.equal(badList.data.code, 'BAD_LIST');

  const badResolve = await call('/api/youtube/resolve?input=not-a-video-link');
  assert.equal(badResolve.res.status, 400);
  assert.equal(badResolve.data.code, 'BAD_INPUT');
});
