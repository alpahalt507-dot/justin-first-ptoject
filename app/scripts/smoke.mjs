#!/usr/bin/env node
/**
 * End-to-end smoke test against any deployment.
 *
 *   npm run smoke                      # http://localhost:4000
 *   npm run smoke -- https://example.com
 *
 * Exits non-zero on the first hard failure. Prints a one-line result per check.
 */
const BASE = (process.argv[2] || process.env.BASE || 'http://localhost:4000').replace(/\/$/, '');

let pass = 0;
let fail = 0;
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  ok ? pass++ : fail++;
}

async function req(path, options = {}) {
  const init = { ...options, redirect: 'manual' };
  if (init.body && typeof init.body !== 'string' && !(init.body instanceof FormData)) {
    init.headers = { 'Content-Type': 'application/json', ...(init.headers || {}) };
    init.body = JSON.stringify(init.body);
  }
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { res, data, text };
}

const jar = new Map();
function rememberCookies(res) {
  for (const c of res.headers.getSetCookie?.() || []) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}
const cookieHeader = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

async function authed(path, options = {}) {
  // Mirror a browser: same-origin writes carry an Origin header past the CSRF guard.
  return req(path, {
    ...options,
    headers: { Cookie: cookieHeader(), Origin: BASE, ...(options.headers || {}) },
  });
}

const CREDS = { identifier: process.env.SMOKE_USER || 'demo@justintube.dev', password: process.env.SMOKE_PASS || 'demo1234' };

// 1. static + shell
{
  const home = await fetch(BASE + '/');
  const html = await home.text();
  record('home returns 200 and the SPA shell', home.status === 200 && /JustinTube/.test(html), `status ${home.status}, ${html.length} bytes`);
  record('no FUNCTION_INVOCATION_FAILED', !/FUNCTION_INVOCATION_FAILED/.test(html), 'error signature absent');
  const css = await fetch(BASE + '/css/style.css');
  record('css asset served', css.status === 200 && /text\/css/.test(css.headers.get('content-type') || ''), `status ${css.status}`);
  const secure = home.headers.get('x-content-type-options') === 'nosniff' && Boolean(home.headers.get('content-security-policy'));
  record('security headers present', secure, 'nosniff + CSP');
}

// 2. health / DB read
let videoId = null;
{
  const { res, data } = await req('/api/health');
  record('api health', res.status === 200 && data?.ok === true, `videos=${data?.videos} users=${data?.users}`);
  const list = await req('/api/videos?limit=3');
  videoId = list.data?.videos?.[0]?.id ?? null;
  record('video library readable', list.res.status === 200, `${list.data?.total ?? 0} videos`);
}

// 3. auth (cookie session)
{
  const login = await req('/api/auth/login', { method: 'POST', body: CREDS });
  rememberCookies(login.res);
  const cookieSet = (login.res.headers.getSetCookie?.() || []).some((c) => /jt_session=/.test(c) && /HttpOnly/i.test(c));
  record('login issues an httpOnly cookie', login.res.status === 200 && cookieSet, `status ${login.res.status}`);

  const me = await authed('/api/auth/me');
  record('session authenticates', me.res.status === 200 && Boolean(me.data?.user), me.data?.user ? `@${me.data.user.handle}` : 'no user');
}

// 4. engagement
if (videoId) {
  const before = await req(`/api/videos/${videoId}`);
  const like = await authed(`/api/videos/${videoId}/like`, { method: 'POST' });
  const after = await authed(`/api/videos/${videoId}`);
  record('like toggles', like.res.status === 200 && typeof like.data?.liked === 'boolean', `liked=${like.data?.liked}`);
  if (like.data?.liked) await authed(`/api/videos/${videoId}/like`, { method: 'POST' });

  const body = `smoke ${new Date().toISOString()}`;
  const post = await authed(`/api/videos/${videoId}/comments`, { method: 'POST', body: { body } });
  const listed = await req(`/api/videos/${videoId}/comments`);
  record('comment persists', post.res.status === 201 && (listed.data?.comments || []).some((c) => c.body === body), `status ${post.res.status}`);

  const range = await fetch(`${BASE}/api/videos/${videoId}/stream`, { headers: { Range: 'bytes=0-255' } });
  record('range streaming', range.status === 206 && (range.headers.get('content-range') || '').startsWith('bytes 0-255/'), range.headers.get('content-range') || `status ${range.status}`);

  const poster = await fetch(`${BASE}/api/videos/${videoId}/poster`);
  record('poster served', poster.status === 200, poster.headers.get('content-type') || '');

  const sub = await authed(`/api/channels/${before.data.video.channel.id}/subscribe`, { method: 'POST' });
  record('subscribe toggles', sub.res.status === 200 && typeof sub.data?.subscribed === 'boolean', `subscribed=${sub.data?.subscribed}`);
  if (sub.data?.subscribed) await authed(`/api/channels/${before.data.video.channel.id}/subscribe`, { method: 'POST' });
}

// 5. search
{
  const search = await req('/api/videos?q=blender&limit=5');
  record('search responds', search.res.status === 200, `${search.data?.total ?? 0} matches`);
  const yt = await req('/api/youtube/config');
  record('youtube config', yt.res.status === 200, `searchConfigured=${yt.data?.searchConfigured}`);
}

// 6. upload (real multipart write path)
if (videoId) {
  const mp4 = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom', 'latin1'),
    Buffer.from([0x00, 0x00, 0x02, 0x00]),
    Buffer.from('isomiso2avc1mp41', 'latin1'),
    Buffer.alloc(2048, 0x30),
  ]);
  const form = new FormData();
  form.append('video', new Blob([mp4], { type: 'video/mp4' }), 'smoke.mp4');
  form.append('title', `Smoke test ${Date.now()}`);
  form.append('duration', '5');
  const up = await authed('/api/videos', { method: 'POST', body: form });
  const createdId = up.data?.video?.id;
  record('upload accepted', up.res.status === 201 && Boolean(createdId), up.res.status === 201 ? `id ${createdId}` : JSON.stringify(up.data).slice(0, 120));

  if (createdId) {
    const del = await authed(`/api/videos/${createdId}`, { method: 'DELETE' });
    record('owner delete', del.res.status === 200, `status ${del.res.status}`);
  }

  const bad = new FormData();
  bad.append('video', new Blob([Buffer.from('not a video')], { type: 'video/mp4' }), 'fake.mp4');
  bad.append('title', 'Fake container');
  const reject = await authed('/api/videos', { method: 'POST', body: bad });
  record('fake container rejected', reject.res.status === 415, `status ${reject.res.status}`);
}

// 7. logout
{
  const out = await authed('/api/auth/logout', { method: 'POST' });
  const me = await authed('/api/auth/me');
  record('logout clears session', out.res.status === 200 && me.data?.user === null, `me=${JSON.stringify(me.data?.user)}`);
}

console.log(`\n${pass}/${pass + fail} checks passed against ${BASE}`);
process.exit(fail === 0 ? 0 : 1);
