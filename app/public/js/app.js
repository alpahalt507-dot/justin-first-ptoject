/* JustinTube frontend — talks to the Express API, no client-side fake data. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const api = window.api;

  const state = {
    user: null,
    categories: ['All'],
    category: 'All',
    q: '',
    gridOffset: 0,
    hasMore: false,
    route: '/',
    video: null,
    viewCounted: false,
    lastPositionSent: 0,
    pendingFile: null,
    posterBlob: null,
    posterUrl: null,
    duration: 0,
  };

  /* ------------------------------------------------------------------ utils */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  const fmtTime = (s) => {
    s = Math.max(0, Math.floor(Number(s) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const x = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
  };

  let toastTimer;
  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function requireLogin(action) {
    if (state.user) return true;
    openAuth('login');
    toast('Sign in to ' + (action || 'continue'));
    return false;
  }

  function dot(color, letter, size) {
    const style = size ? `width:${size}px;height:${size}px;` : '';
    return `<div class="dot" style="${style}background:${esc(color)}">${esc(letter)}</div>`;
  }

  /* ------------------------------------------------------------------- card */
  function card(v) {
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = `
      <div class="thumb">
        <img loading="lazy" src="${esc(v.poster)}" alt="${esc(v.title)}">
        <span class="dur">${esc(v.durationLabel)}</span>
      </div>
      <div class="meta">
        ${dot(v.channel.color, v.channel.letter)}
        <div>
          <h3>${esc(v.title)}</h3>
          <p>${esc(v.channel.name)}<br>${esc(v.viewsLabel)} views • ${esc(v.ago)}</p>
        </div>
      </div>`;
    el.onclick = () => navigate('/watch/' + v.id);
    return el;
  }

  function relCard(v) {
    const el = document.createElement('div');
    el.className = 'rel';
    el.innerHTML = `
      <div class="thumb"><img loading="lazy" src="${esc(v.poster)}" alt=""><span class="dur">${esc(v.durationLabel)}</span></div>
      <div>
        <h3>${esc(v.title)}</h3>
        <p>${esc(v.channel.name)}<br>${esc(v.viewsLabel)} views • ${esc(v.ago)}</p>
      </div>`;
    el.onclick = () => navigate('/watch/' + v.id);
    return el;
  }

  /* ----------------------------------------------------------------- router */
  function navigate(path, push = true) {
    if (push && location.pathname + location.search !== path) history.pushState({}, '', path);
    state.route = path;
    const [pathname, search] = path.split('?');
    const params = new URLSearchParams(search || '');

    document.querySelectorAll('aside .nav').forEach((b) => b.classList.toggle('on', b.dataset.route === pathname));
    $('acctMenu').hidden = true;
    closeFab();

    const watchMatch = pathname.match(/^\/watch\/(\d+)$/);
    const channelMatch = pathname.match(/^\/channel\/(\d+)$/);
    const ytMatch = pathname.match(/^\/yt\/([A-Za-z0-9_-]{11})$/);
    const ytListMatch = pathname.match(/^\/yt\/playlist\/([A-Za-z0-9_-]+)$/);

    if (watchMatch) {
      showWatch();
      loadVideo(Number(watchMatch[1]));
    } else if (ytMatch) {
      showWatch();
      loadYouTubeWatch({ videoId: ytMatch[1], listId: params.get('list') });
    } else if (ytListMatch) {
      showWatch();
      loadYouTubeWatch({ listId: ytListMatch[1] });
    } else if (channelMatch) {
      showHome();
      loadChannel(Number(channelMatch[1]));
    } else {
      showHome();
      state.q = params.get('q') || '';
      $('q').value = state.q;
      if (pathname === '/shorts') loadList('shorts');
      else if (pathname === '/subs') loadList('subs');
      else if (pathname === '/history') loadList('history');
      else if (pathname === '/liked') loadList('liked');
      else loadHome();
    }
    window.scrollTo(0, 0);
  }

  function showHome() {
    $('home').style.display = '';
    $('watch').classList.remove('on');
    $('fabSearch').hidden = false;
    pauseVideo();
    destroyYouTube();
    document.querySelectorAll('aside .nav').forEach((b) => {
      b.classList.toggle('on', b.dataset.route === location.pathname);
    });
  }

  function showWatch() {
    $('home').style.display = 'none';
    $('watch').classList.add('on');
    closeFab();
    $('fabSearch').hidden = true;
  }

  /* ------------------------------------------------------------------- home */
  async function loadHome() {
    $('personal').innerHTML = '';
    $('grid').innerHTML = '';
    $('ytResults').innerHTML = '';
    try {
      if (state.category !== 'All' || state.q) {
        $('gh').style.display = 'block';
        $('gh').textContent = state.q ? `Results for “${state.q}”` : `${state.category} videos`;
        await loadGrid(true);
        renderChips();
        if (state.q) renderYouTubeSearch(state.q);
        return;
      }

      const data = await api.home();
      state.categories = data.categories;
      renderChips();
      state.searches = data.searches || [];

      data.rows.forEach((row) => {
        if (!row.videos.length) return;
        $('personal').appendChild(section(row.title, row.subtitle, row.videos));
      });
      $('gh').style.display = data.rows.length ? 'block' : 'none';
      $('grid').innerHTML = '';
      data.grid.forEach((v) => $('grid').appendChild(card(v)));
      state.gridOffset = data.grid.length;
      state.hasMore = data.videos !== undefined ? false : true;
      renderGridFoot();
      renderSidebarSubs();
    } catch (err) {
      $('grid').innerHTML = `<div class="empty">Could not load the feed: ${esc(err.message)}</div>`;
    }
  }

  function section(title, subtitle, videos) {
    const sec = document.createElement('div');
    sec.className = 'sec';
    sec.innerHTML = `<h2>${esc(title)}${subtitle ? ` <small>${esc(subtitle)}</small>` : ''}</h2>`;
    const rowEl = document.createElement('div');
    rowEl.className = 'hrow';
    videos.forEach((v) => rowEl.appendChild(card(v)));
    sec.appendChild(rowEl);
    return sec;
  }

  async function loadGrid(reset) {
    if (reset) {
      state.gridOffset = 0;
      $('grid').innerHTML = '';
    }
    const params = { limit: 24, offset: state.gridOffset };
    if (state.q) params.q = state.q;
    if (state.category && state.category !== 'All') params.category = state.category;

    const data = await api.videos(params);
    data.videos.forEach((v) => $('grid').appendChild(card(v)));
    state.gridOffset += data.videos.length;
    state.hasMore = data.hasMore;
    if (!state.gridOffset) $('grid').innerHTML = '<div class="empty">No videos found. Try another search.</div>';
    renderGridFoot();
  }

  function renderGridFoot() {
    const foot = $('gridFoot');
    foot.innerHTML = '';
    if (!state.hasMore) return;
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.textContent = 'Load more';
    btn.onclick = async () => { btn.disabled = true; await loadGrid(false); };
    foot.appendChild(btn);
  }

  function renderChips() {
    const box = $('chips');
    box.innerHTML = '';
    state.categories.forEach((c) => {
      const b = document.createElement('button');
      b.className = 'chip' + (c === state.category ? ' on' : '');
      b.textContent = c;
      b.onclick = () => {
        state.category = c;
        state.q = '';
        $('q').value = '';
        navigate('/');
      };
      box.appendChild(b);
    });
  }

  /* ------------------------------------------------------------ list pages */
  async function loadList(kind) {
    $('personal').innerHTML = '';
    $('grid').innerHTML = '';
    $('gridFoot').innerHTML = '';
    $('ytResults').innerHTML = '';
    renderChips();

    if (kind !== 'shorts' && !state.user) {
      $('gh').style.display = 'none';
      $('grid').innerHTML = `<div class="notice">Sign in to see your ${kind === 'subs' ? 'subscriptions' : kind === 'history' ? 'watch history' : 'liked videos'}.<br><button id="inlineSignin">Sign in</button></div>`;
      $('inlineSignin').onclick = () => openAuth('login');
      return;
    }

    $('gh').style.display = 'block';
    try {
      if (kind === 'shorts') {
        $('gh').textContent = 'Shorts — under 65 seconds';
        const data = await api.videos({ limit: 24, maxDuration: 65 });
        data.videos.forEach((v) => $('grid').appendChild(card(v)));
        if (!data.videos.length) $('grid').innerHTML = '<div class="empty">No short videos yet.</div>';
        return;
      }
      if (kind === 'subs') {
        const data = await api.subscriptions();
        $('gh').textContent = 'Latest from your subscriptions';
        if (!data.channels.length) {
          $('grid').innerHTML = '<div class="empty">You are not subscribed to any channel yet.</div>';
        }
        data.videos.forEach((v) => $('grid').appendChild(card(v)));
        return;
      }
      const data = kind === 'history' ? await api.history() : await api.liked();
      $('gh').textContent = kind === 'history' ? 'Watch history' : 'Liked videos';
      data.videos.forEach((v) => $('grid').appendChild(card(v)));
      if (!data.videos.length) {
        $('grid').innerHTML = `<div class="empty">Nothing here yet — watch or like a video first.</div>`;
      }
    } catch (err) {
      $('grid').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    }
  }

  /* ---------------------------------------------------------------- channel */
  async function loadChannel(id) {
    try {
      const data = await api.channel(id);
      const head = document.createElement('div');
      head.className = 'chanHead';
      head.innerHTML = `
        ${dot(data.channel.color, data.channel.letter, 72)}
        <div>
          <h2>${esc(data.channel.name)}</h2>
          <p>@${esc(data.channel.handle)} • ${data.stats.videos} videos • ${esc(data.stats.viewsLabel)} views • ${data.channel.subscribers} subscribers</p>
          <p>${esc(data.channel.about)}</p>
        </div>
        <button class="subbtn${data.subscribed ? ' on' : ''}" id="chanSub">${data.subscribed ? 'Subscribed' : 'Subscribe'}</button>`;
      $('personal').innerHTML = '';
      $('personal').appendChild(head);
      $('gh').style.display = 'block';
      $('gh').textContent = 'Videos';
      $('grid').innerHTML = '';
      data.videos.forEach((v) => $('grid').appendChild(card(v)));
      if (!data.videos.length) $('grid').innerHTML = '<div class="empty">This channel has no uploads yet.</div>';
      $('gridFoot').innerHTML = '';

      $('chanSub').onclick = async (e) => {
        if (!requireLogin('subscribe')) return;
        const res = await api.subscribe(id);
        e.target.classList.toggle('on', res.subscribed);
        e.target.textContent = res.subscribed ? 'Subscribed' : 'Subscribe';
        toast(res.subscribed ? 'Subscribed' : 'Unsubscribed');
        renderSidebarSubs();
      };
    } catch (err) {
      $('grid').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    }
  }

  /* ------------------------------------------------------------------ watch */
  async function loadVideo(id) {
    pauseVideo();
    destroyYouTube();
    setWatchSource('upload');
    try {
      const data = await api.video(id);
      state.video = data.video;
      state.viewCounted = false;
      const v = data.video;

      $('wt').textContent = v.title;
      $('wv').textContent = `${v.viewsLabel} views • ${v.ago}`;
      $('wdsc').textContent = v.description || '';
      $('wd').style.background = v.channel.color;
      $('wd').textContent = v.channel.letter;
      $('wc').textContent = v.channel.name;
      $('wc').style.cursor = 'pointer';
      $('wc').onclick = () => navigate('/channel/' + v.channel.id);
      $('ws').textContent = `${v.channel.subscribers} subscribers`;
      $('lc').textContent = v.likes;
      $('like').classList.toggle('on', data.liked);
      $('subbtn').classList.toggle('on', data.subscribed);
      $('subbtn').textContent = data.subscribed ? 'Subscribed' : 'Subscribe';
      $('deleteBtn').style.display = state.user?.channel?.id === v.channel.id ? '' : 'none';

      const vid = $('vid');
      vid.poster = v.poster;
      vid.src = v.stream;
      vid.load();
      $('time').textContent = `0:00 / ${fmtTime(v.duration)}`;

      const rel = $('rel');
      rel.innerHTML = '<h3 style="font-size:16px;margin-bottom:12px">Up next</h3>';
      data.related.forEach((r) => rel.appendChild(relCard(r)));

      loadComments(id);
      renderAuthArea();
    } catch (err) {
      // Deleted, mistyped or private id: leave a coherent page, no half-wired buttons.
      state.video = null;
      $('wt').textContent = err.status === 404 ? 'This video is unavailable' : 'Video could not be loaded';
      $('wv').textContent = '';
      $('wdsc').textContent = err.status === 404
        ? 'It may have been deleted, or the link is wrong.'
        : err.message;
      $('wc').textContent = '';
      $('ws').textContent = '';
      $('wd').style.background = 'var(--chip)';
      $('wd').textContent = '?';
      $('like').style.display = 'none';
      $('subbtn').style.display = 'none';
      $('deleteBtn').style.display = 'none';
      $('rel').innerHTML = '';
      $('cl').innerHTML = '';
      $('cn').textContent = '';
      toast('Video unavailable');
    }
  }

  /* --------------------------------------------------------------- comments */
  async function loadComments(id) {
    const list = $('cl');
    list.innerHTML = '<div class="empty" style="padding:12px 0;text-align:left">Loading comments…</div>';
    try {
      const data = await api.comments(id);
      $('cn').textContent = `Comments (${data.comments.length})`;
      list.innerHTML = '';
      if (!data.comments.length) {
        list.innerHTML = '<div style="color:var(--sub);font-size:14px">No comments yet. Be the first.</div>';
      }
      data.comments.forEach((c) => {
        const el = document.createElement('div');
        el.className = 'c';
        el.innerHTML = `${dot(c.author.color, c.author.letter, 40)}
          <div><b>@${esc(c.author.handle)}</b><small>${esc(agoText(c.createdAt))}</small>
          <div style="margin-top:2px;white-space:pre-wrap">${esc(c.body)}</div></div>`;
        list.appendChild(el);
      });
      $('ciAv').textContent = state.user ? state.user.letter : '?';
    } catch {
      list.innerHTML = '<div class="empty">Could not load comments.</div>';
    }
  }

  function agoText(iso) {
    const diff = Math.max(1, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    const unit = (value, name) => `${value} ${name}${value > 1 ? 's' : ''} ago`;
    if (diff < 60) return unit(diff, 'second');
    if (diff < 3600) return unit(Math.floor(diff / 60), 'minute');
    if (diff < 86400) return unit(Math.floor(diff / 3600), 'hour');
    if (diff < 2592000) return unit(Math.floor(diff / 86400), 'day');
    if (diff < 31536000) return unit(Math.floor(diff / 2592000), 'month');
    return unit(Math.floor(diff / 31536000), 'year');
  }

  /* ----------------------------------------------------------------- player */
  const vid = () => $('vid');

  function pauseVideo() {
    const v = vid();
    if (v && !v.paused) v.pause();
    if (v) { v.removeAttribute('src'); v.load(); }
  }

  function togglePlay() {
    const v = vid();
    if (!v.src) return;
    if (v.paused) v.play().catch(() => toast('Tap the video to start playback'));
    else v.pause();
  }

  function countView() {
    if (state.viewCounted || !state.video) return;
    state.viewCounted = true;
    api.view(state.video.id, 0).then((res) => {
      if (state.video) $('wv').textContent = `${compact(res.views)} views • ${state.video.ago}`;
    }).catch(() => {});
  }

  const compact = (n) => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
    : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n);

  function bindPlayer() {
    const v = vid();
    const player = $('player');

    v.addEventListener('play', () => {
      player.classList.remove('paused');
      $('pp').innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="#fff"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';
      countView();
    });
    v.addEventListener('pause', () => {
      player.classList.add('paused');
      $('pp').innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg>';
      savePosition();
    });
    v.addEventListener('timeupdate', () => {
      const d = v.duration || state.video?.duration || 0;
      const pct = d ? (v.currentTime / d) * 100 : 0;
      $('fill').style.width = pct + '%';
      $('time').textContent = `${fmtTime(v.currentTime)} / ${fmtTime(d)}`;
      if (state.user && state.video && v.currentTime - state.lastPositionSent > 15) savePosition();
    });
    v.addEventListener('ended', () => player.classList.add('paused'));
    v.addEventListener('error', () => toast('This video could not be played'));

    $('pp').onclick = togglePlay;
    v.onclick = togglePlay;
    $('player').querySelector('.bigplay').onclick = togglePlay;

    $('bar').onclick = (e) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      if (v.duration) v.currentTime = ratio * v.duration;
    };

    $('mute').onclick = () => {
      v.muted = !v.muted;
      $('mute').style.opacity = v.muted ? '.5' : '1';
    };

    $('fs').onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else player.requestFullscreen?.().catch(() => {});
    };

    $('like').onclick = async () => {
      if (!state.video) return;
      if (!requireLogin('like videos')) return;
      const res = await api.like(state.video.id);
      $('like').classList.toggle('on', res.liked);
      $('lc').textContent = res.likes;
    };

    $('subbtn').onclick = async () => {
      if (!state.video) return;
      if (!requireLogin('subscribe')) return;
      const res = await api.subscribe(state.video.channel.id);
      $('subbtn').classList.toggle('on', res.subscribed);
      $('subbtn').textContent = res.subscribed ? 'Subscribed' : 'Subscribe';
      $('ws').textContent = `${res.subscribers} subscribers`;
      renderSidebarSubs();
    };

    $('share').onclick = async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        toast('Link copied');
      } catch {
        toast(location.href);
      }
    };

    $('deleteBtn').onclick = async () => {
      if (!state.video) return;
      if (!confirm('Delete this video permanently?')) return;
      await api.deleteVideo(state.video.id);
      toast('Video deleted');
      navigate('/');
    };

    $('cf').onsubmit = async (e) => {
      e.preventDefault();
      if (!requireLogin('comment')) return;
      const input = $('ci');
      const body = input.value.trim();
      if (!body) return;
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      try {
        const res = await api.comment(state.video.id, body);
        input.value = '';
        const list = $('cl');
        const el = document.createElement('div');
        el.className = 'c';
        el.innerHTML = `${dot(res.comment.author.color, res.comment.author.letter, 40)}
          <div><b>@${esc(res.comment.author.handle)}</b><small>just now</small>
          <div style="margin-top:2px;white-space:pre-wrap">${esc(res.comment.body)}</div></div>`;
        list.prepend(el);
        $('cn').textContent = `Comments (${list.querySelectorAll('.c').length})`;
      } catch (err) {
        toast(err.message);
      } finally {
        btn.disabled = false;
      }
    };
  }

  function savePosition() {
    if (!state.user || !state.video) return;
    const v = vid();
    state.lastPositionSent = v.currentTime || 0;
    fetch(`/api/videos/${state.video.id}/view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ position: Math.round(state.lastPositionSent) }),
      keepalive: true,
    }).catch(() => {});
  }

  /* ------------------------------------------------------------------- auth */
  function openAuth(tab) {
    $('authModal').classList.add('on');
    switchTab(tab || 'login');
    setTimeout(() => $('loginForm').querySelector('input')?.focus(), 60);
  }

  function switchTab(tab) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === tab));
    $('loginForm').hidden = tab !== 'login';
    $('registerForm').hidden = tab !== 'register';
  }

  function renderAuthArea() {
    const area = $('authArea');
    area.innerHTML = '';
    if (state.user) {
      const b = document.createElement('button');
      b.className = 'acct';
      b.style.background = state.user.avatarColor;
      b.textContent = state.user.letter;
      b.title = '@' + state.user.handle;
      b.onclick = () => { $('acctMenu').hidden = !$('acctMenu').hidden; };
      area.appendChild(b);
    } else {
      const b = document.createElement('button');
      b.className = 'signin';
      b.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg><span>Sign in</span>';
      b.onclick = () => openAuth('login');
      area.appendChild(b);
    }
    $('ciAv').textContent = state.user ? state.user.letter : '?';
  }

  async function refreshUser() {
    try {
      const data = await api.me();
      state.user = data.user;
    } catch {
      state.user = null;
    }
    renderAuthArea();
  }

  async function afterAuth(res) {
    state.user = res.user;
    $('authModal').classList.remove('on');
    renderAuthArea();
    renderSidebarSubs();
    toast(`Signed in as @${res.user.handle}`);
    if (state.route.startsWith('/watch/')) loadVideo(Number(state.route.split('/').pop()));
    else navigate(state.route, false);
  }

  async function renderSidebarSubs() {
    const box = $('subsList');
    if (!state.user) {
      box.innerHTML = '<div style="padding:0 12px;color:var(--sub);font-size:13px">Sign in to follow channels</div>';
      return;
    }
    try {
      const data = await api.subscriptions();
      box.innerHTML = '';
      if (!data.channels.length) {
        box.innerHTML = '<div style="padding:0 12px;color:var(--sub);font-size:13px">No subscriptions yet</div>';
        return;
      }
      data.channels.forEach((c) => {
        const el = document.createElement('div');
        el.className = 'sub';
        el.innerHTML = `${dot(c.color, c.letter)}<span>${esc(c.name)}</span>`;
        el.onclick = () => navigate('/channel/' + c.id);
        box.appendChild(el);
      });
    } catch { /* ignore */ }
  }

  /* ----------------------------------------------------------------- upload */
  function openUpload() {
    if (!requireLogin('upload videos')) return;
    $('uploadModal').classList.add('on');
    const select = $('upCat');
    select.innerHTML = state.categories.filter((c) => c !== 'All').map((c) => `<option>${esc(c)}</option>`).join('');
  }

  function resetUpload() {
    state.pendingFile = null;
    state.posterBlob = null;
    state.duration = 0;
    if (state.posterUrl) URL.revokeObjectURL(state.posterUrl);
    state.posterUrl = null;
    $('upForm').reset();
    $('upPreview').hidden = true;
    $('upProgress').hidden = true;
    $('upBar').style.width = '0';
    $('upErr').textContent = '';
    $('upSubmit').disabled = true;
    $('dropLabel').textContent = 'Choose an MP4 / WebM file — or drop it here';
  }

  async function probeFile(file) {
    const url = URL.createObjectURL(file);
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.muted = true;
    probe.src = url;

    await new Promise((resolve, reject) => {
      probe.onloadedmetadata = resolve;
      probe.onerror = () => reject(new Error('Could not read this video file'));
      setTimeout(() => reject(new Error('Timed out reading video metadata')), 8000);
    });

    const duration = probe.duration || 0;
    probe.currentTime = Math.min(1, duration / 3);
    await new Promise((resolve) => {
      probe.onseeked = resolve;
      setTimeout(resolve, 1500);
    });

    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = Math.round((640 * (probe.videoHeight || 360)) / (probe.videoWidth || 640)) || 360;
    canvas.getContext('2d').drawImage(probe, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    URL.revokeObjectURL(url);
    return { duration, blob };
  }

  async function handleFile(file) {
    if (!file) return;
    $('upErr').textContent = '';
    $('dropLabel').textContent = file.name;
    state.pendingFile = file;
    $('upSubmit').disabled = false;
    if (!$('upTitle').value) $('upTitle').value = file.name.replace(/\.[^.]+$/, '');
    try {
      const { duration, blob } = await probeFile(file);
      state.duration = duration;
      state.posterBlob = blob;
      if (state.posterUrl) URL.revokeObjectURL(state.posterUrl);
      state.posterUrl = URL.createObjectURL(blob);
      $('upPoster').src = state.posterUrl;
      $('upPreview').hidden = false;
      $('upMeta').textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB • ${fmtTime(duration)}`;
    } catch (err) {
      $('upErr').textContent = err.message;
    }
  }

  function submitUpload(e) {
    e.preventDefault();
    if (!state.pendingFile) return;
    const form = new FormData();
    form.append('video', state.pendingFile);
    if (state.posterBlob) form.append('poster', state.posterBlob, 'poster.jpg');
    form.append('title', $('upTitle').value.trim());
    form.append('description', $('upDesc').value.trim());
    form.append('category', $('upCat').value);
    form.append('duration', String(Math.round(state.duration)));

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/videos');
    xhr.withCredentials = true;
    $('upProgress').hidden = false;
    $('upSubmit').disabled = true;
    $('upErr').textContent = '';

    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable) return;
      const pct = Math.round((ev.loaded / ev.total) * 100);
      $('upBar').style.width = pct + '%';
      $('upSubmit').textContent = `Uploading… ${pct}%`;
    };

    xhr.onload = () => {
      $('upSubmit').textContent = 'Upload';
      $('upSubmit').disabled = false;
      if (xhr.status >= 200 && xhr.status < 300) {
        const data = JSON.parse(xhr.responseText);
        $('uploadModal').classList.remove('on');
        resetUpload();
        toast('Upload complete');
        navigate('/watch/' + data.video.id);
      } else {
        let message = 'Upload failed';
        try { message = JSON.parse(xhr.responseText).error || message; } catch { /* noop */ }
        $('upErr').textContent = message;
        $('upProgress').hidden = true;
      }
    };

    xhr.onerror = () => {
      $('upErr').textContent = 'Network error during upload';
      $('upSubmit').textContent = 'Upload';
      $('upSubmit').disabled = false;
    };

    xhr.send(form);
  }

  /* ----------------------------------------------------------------- search */
  function renderRecent() {
    const box = $('recent');
    const terms = state.searches || [];
    if (!terms.length) { box.classList.remove('on'); return; }
    box.innerHTML = '<small>RECENT SEARCHES</small>';
    terms.forEach((term) => {
      const row = document.createElement('div');
      row.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="#aaa"><path d="M13 3a9 9 0 00-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0013 21a9 9 0 000-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg>${esc(term)}`;
      row.onmousedown = (e) => { e.preventDefault(); $('q').value = term; doSearch(term); };
      box.appendChild(row);
    });
    box.classList.add('on');
  }

  async function doSearch(term) {
    $('recent').classList.remove('on');
    const pasted = parseYouTubeTerm(term);
    if (pasted) {
      state.q = '';
      $('q').value = '';
      if (pasted.videoId) navigate('/yt/' + pasted.videoId + (pasted.listId ? '?list=' + pasted.listId : ''));
      else navigate('/yt/playlist/' + pasted.listId);
      return;
    }
    state.q = term.trim();
    state.category = 'All';
    if (state.q && state.user) {
      try {
        const res = await api.saveSearch(state.q);
        state.searches = res.searches;
      } catch { /* ignore */ }
    }
    navigate('/search?q=' + encodeURIComponent(state.q));
  }

  /* ------------------------------------------------------- floating search */
  function openFab() {
    $('fabForm').hidden = false;
    $('fabBtn').setAttribute('aria-expanded', 'true');
    $('fabQ').value = state.q || '';
    requestAnimationFrame(() => $('fabQ').focus());
  }

  function closeFab() {
    if ($('fabForm').hidden) return;
    $('fabForm').hidden = true;
    $('fabBtn').setAttribute('aria-expanded', 'false');
    if (document.activeElement === $('fabQ')) $('fabQ').blur();
  }

  function toggleFab() {
    if ($('fabForm').hidden) openFab();
    else closeFab();
  }

  /* ------------------------------------------------------------- wire events */
  function bindChrome() {
    $('logo').onclick = () => navigate('/');
    $('sf').onsubmit = (e) => { e.preventDefault(); doSearch($('q').value); };
    $('fabBtn').onclick = (e) => { e.stopPropagation(); toggleFab(); };
    $('fabForm').onclick = (e) => e.stopPropagation();
    $('fabForm').onsubmit = (e) => {
      e.preventDefault();
      const term = $('fabQ').value.trim();
      if (!term) { $('fabQ').focus(); return; }
      closeFab();
      doSearch(term);
    };
    document.addEventListener('click', (e) => {
      if (!$('fabSearch').contains(e.target)) closeFab();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeFab();
    });
    $('q').onfocus = () => renderRecent();
    $('q').onblur = () => setTimeout(() => $('recent').classList.remove('on'), 120);
    $('burger').onclick = () => {
      $('side').classList.toggle('open');
      $('main').classList.toggle('full');
    };
    $('uploadBtn').onclick = openUpload;
    $('menuUpload').onclick = openUpload;
    $('menuChannel').onclick = () => {
      $('acctMenu').hidden = true;
      if (state.user?.channel) navigate('/channel/' + state.user.channel.id);
    };
    $('menuSignout').onclick = async () => {
      try { await api.logout(); } catch { /* cookie may already be gone */ }
      state.user = null;
      $('acctMenu').hidden = true;
      renderAuthArea();
      renderSidebarSubs();
      toast('Signed out');
      navigate('/');
    };

    document.querySelectorAll('aside .nav').forEach((b) => {
      b.onclick = () => navigate(b.dataset.route);
    });

    document.querySelectorAll('[data-close]').forEach((b) => {
      b.onclick = () => {
        b.closest('.modal').classList.remove('on');
        if (b.closest('#uploadModal')) resetUpload();
      };
    });

    document.querySelectorAll('.tab').forEach((t) => {
      t.onclick = () => switchTab(t.dataset.tab);
    });

    $('loginForm').onsubmit = async (e) => {
      e.preventDefault();
      const form = e.target;
      $('loginErr').textContent = '';
      try {
        await afterAuth(await api.login(form.identifier.value.trim(), form.password.value));
        form.reset();
      } catch (err) {
        $('loginErr').textContent = err.message;
      }
    };

    $('registerForm').onsubmit = async (e) => {
      e.preventDefault();
      const form = e.target;
      $('registerErr').textContent = '';
      try {
        await afterAuth(await api.register({
          displayName: form.displayName.value.trim(),
          handle: form.handle.value.trim().toLowerCase(),
          email: form.email.value.trim(),
          password: form.password.value,
        }));
        form.reset();
      } catch (err) {
        $('registerErr').textContent = err.message;
      }
    };

    $('upForm').onsubmit = submitUpload;
    $('upFile').onchange = (e) => handleFile(e.target.files[0]);
    const drop = $('drop');
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add('over');
    }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove('over');
    }));
    drop.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));

    window.addEventListener('popstate', () => navigate(location.pathname + location.search, false));
    window.addEventListener('jt:unauthorized', () => {
      state.user = null;
      renderAuthArea();
      toast('Session expired — sign in again');
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#acctMenu') && !e.target.closest('.acct')) $('acctMenu').hidden = true;
    });
  }


  /* ------------------------------------------------------------ YouTube embeds */
  const YT_ERRORS = {
    2: 'That video ID looks invalid.',
    5: 'The HTML5 player could not start this video.',
    100: 'This video is private or has been removed.',
    101: 'The owner does not allow this video to be played outside YouTube.',
    150: 'The owner does not allow this video to be played outside YouTube.',
  };

  let ytPlayer = null;
  let ytApiPromise = null;

  function setWatchSource(mode) {
    const isYt = mode === 'youtube';
    state.source = mode;
    $('watch').classList.toggle('yt', isYt);
    $('ytWrap').hidden = !isYt;
    $('ytFallback').hidden = true;
    $('vid').style.display = isYt ? 'none' : '';
    document.querySelectorAll('#watch .chan, #watch .cm, #like, #deleteBtn').forEach((el) => {
      el.style.display = isYt ? 'none' : '';
    });
    $('ytOpen').hidden = !isYt;
  }

  function ytWatchUrl(videoId, listId) {
    if (videoId) return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}${listId ? '&list=' + encodeURIComponent(listId) : ''}`;
    return `https://www.youtube.com/playlist?list=${encodeURIComponent(listId || '')}`;
  }

  function loadYouTubeApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (ytApiPromise) return ytApiPromise;
    ytApiPromise = new Promise((resolve, reject) => {
      const previous = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof previous === 'function') previous();
        resolve();
      };
      if (!document.querySelector('script[data-yt-api]')) {
        const tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        tag.async = true;
        tag.dataset.ytApi = '1';
        tag.onerror = () => reject(new Error('The YouTube player script could not be loaded'));
        document.head.appendChild(tag);
      }
      const tick = setInterval(() => {
        if (window.YT && window.YT.Player) {
          clearInterval(tick);
          resolve();
        }
      }, 200);
      setTimeout(() => {
        clearInterval(tick);
        if (!(window.YT && window.YT.Player)) reject(new Error('The YouTube player did not finish loading'));
      }, 15000);
    });
    return ytApiPromise;
  }

  function destroyYouTube() {
    if (ytPlayer) {
      try { ytPlayer.destroy(); } catch { /* player already gone */ }
      ytPlayer = null;
    }
    const host = $('ytHost');
    if (host) host.innerHTML = '';
  }

  function showYtFallback(title, text, url) {
    $('ytFallbackTitle').textContent = title;
    $('ytFallbackText').textContent = text;
    const link = $('ytFallbackLink');
    if (url) { link.href = url; link.style.display = ''; } else { link.removeAttribute('href'); link.style.display = 'none'; }
    $('ytFallback').hidden = false;
  }

  async function mountYouTube({ videoId, listId }, openUrl) {
    const host = $('ytHost');
    host.innerHTML = '';

    // Playlists use the documented embed URLs: /embed/<video>?list=… to start inside a
    // playlist, /embed/videoseries?list=… for a playlist with no known first video.
    // (The IFrame JS API rejects playlist playback with error 150 in several regions.)
    if (listId) {
      const path = videoId ? encodeURIComponent(videoId) : 'videoseries';
      const iframe = document.createElement('iframe');
      iframe.src = `https://www.youtube.com/embed/${path}?list=${encodeURIComponent(listId)}`
        + `&controls=1&rel=0&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`;
      iframe.title = 'YouTube playlist';
      iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      iframe.allowFullscreen = true;
      iframe.setAttribute('frameborder', '0');
      host.appendChild(iframe);
      return;
    }

    host.innerHTML = '<div id="ytPlayer"></div>';
    try {
      await loadYouTubeApi();
    } catch (err) {
      showYtFallback('YouTube player unavailable', `${err.message}. This is usually a network or ad-blocker issue.`, openUrl);
      return;
    }
    const playerVars = {
      controls: 1,
      rel: 0,
      playsinline: 1,
      enablejsapi: 1,
      modestbranding: 1,
      origin: location.origin,
    };
    if (listId) {
      playerVars.listType = 'playlist';
      playerVars.list = listId;
    }

    const playerOptions = {
      host: 'https://www.youtube.com',
      playerVars,
      events: {
        onReady: (event) => {
          try { event.target.playVideo(); } catch { /* autoplay may be blocked */ }
        },
        onError: (event) => {
          const detail = YT_ERRORS[event.data] || `YouTube player error ${event.data}.`;
          showYtFallback('This video can’t be played here', `${detail} You can still watch it directly on YouTube.`, openUrl);
        },
      },
    };
    // Playlist-only embeds must omit videoId entirely; passing an empty value makes the
    // player reject the mount with "Invalid video id".
    if (videoId) playerOptions.videoId = videoId;

    try {
      ytPlayer = new window.YT.Player('ytPlayer', playerOptions);
    } catch (err) {
      showYtFallback('YouTube player could not start', err.message || 'Unknown player error.', openUrl);
    }
  }

  async function loadYouTubeWatch({ videoId, listId }) {
    pauseVideo();
    destroyYouTube();
    setWatchSource('youtube');
    state.video = null;

    const openUrl = ytWatchUrl(videoId, listId);
    $('wt').textContent = 'Loading from YouTube…';
    $('wv').textContent = '';
    $('wdsc').textContent = '';
    $('cl').innerHTML = '';
    $('cn').textContent = '';
    $('wc').textContent = 'YouTube';
    $('ws').textContent = '';
    $('wd').style.background = '#ff0033';
    $('wd').textContent = 'Y';
    $('wSource').innerHTML = `<span class="tag yt">YOUTUBE</span> Playback provided by the YouTube IFrame player`;
    $('ytOpen').href = openUrl;
    $('rel').innerHTML = '';

    let meta = null;
    let playlistMeta = null;
    try {
      if (videoId) meta = (await api.ytVideo(videoId)).video;
      else if (listId) {
        playlistMeta = (await api.ytPlaylist(listId)).playlist;
        $('wt').textContent = playlistMeta.title;
        $('wc').textContent = playlistMeta.channel || 'YouTube playlist';
        $('wv').textContent = playlistMeta.count != null ? `${playlistMeta.count} videos` : '';
      }
    } catch (err) {
      if (!listId) {
        $('wt').textContent = 'Video unavailable';
        showYtFallback('This video can’t be loaded', err.message || 'YouTube did not return that video.', openUrl);
        return;
      }
    }

    if (meta) {
      $('wt').textContent = meta.title;
      $('wc').textContent = meta.channel || 'YouTube';
      $('wc').style.cursor = 'default';
      $('wc').onclick = null;
      $('wv').textContent = meta.views != null ? `${compact(meta.views)} views` : 'YouTube';
      $('wdsc').textContent = meta.description
        || 'Description, chapters and captions are shown inside the YouTube player.';
      $('wSource').innerHTML = `<span class="tag yt">YOUTUBE</span> ${listId ? 'Playing from a YouTube playlist — if it does not start, open it on YouTube' : 'Playback provided by YouTube'}${meta.live ? ' • <b style="color:#ff5c7a">LIVE</b>' : ''}`;
      if (meta.embeddable === false) {
        showYtFallback(
          'This video can’t be embedded',
          'The owner only allows playback on youtube.com, so the embedded player refuses it. Open it on YouTube to watch.',
          openUrl,
        );
        fillRelatedLocal();
        return;
      }
    }

    fillRelatedLocal();
    const startVideo = videoId || playlistMeta?.firstVideoId || null;
    await mountYouTube({ videoId: startVideo, listId }, openUrl);
  }

  async function fillRelatedLocal() {
    const rel = $('rel');
    rel.innerHTML = '<h3 style="font-size:16px;margin-bottom:12px">More on JustinTube</h3>';
    try {
      const data = await api.videos({ limit: 6 });
      data.videos.forEach((v) => rel.appendChild(relCard(v)));
    } catch { /* related is optional */ }
  }

  function ytCard(item) {
    const el = document.createElement('div');
    el.className = 'card';
    const duration = item.duration ? `<span class="dur">${esc(fmtTime(item.duration))}</span>` : '';
    const sub = item.views != null
      ? `${compact(item.views)} views`
      : (item.embeddable === false ? 'Not embeddable' : 'YouTube');
    el.innerHTML = `
      <div class="thumb">
        <img loading="lazy" src="${esc(item.thumbnail)}" alt="${esc(item.title)}">
        ${duration}
        <span class="badge yt">YouTube</span>
      </div>
      <div class="meta">
        ${dot('#ff0033', 'Y')}
        <div>
          <h3>${esc(item.title)}</h3>
          <p>${esc(item.channel || 'YouTube')}<br>${esc(sub)}${item.live ? ' • LIVE' : ''}</p>
        </div>
      </div>`;
    el.onclick = () => navigate('/yt/' + item.videoId);
    return el;
  }

  async function renderYouTubeSearch(term) {
    const box = $('ytResults');
    box.innerHTML = '';
    if (!term) return;

    const section = document.createElement('div');
    section.className = 'ytSection';
    section.innerHTML = `<h2>From YouTube <span class="tag">EMBED</span></h2>
      <div class="hintLine">Streamed by YouTube’s own player — full videos, official music videos and playlists keep their native controls, quality menu and fullscreen.</div>`;
    const grid = document.createElement('div');
    grid.className = 'grid';
    grid.style.padding = '0 24px 24px';
    grid.innerHTML = '<div class="empty" style="padding:12px 0">Searching YouTube…</div>';
    section.appendChild(grid);
    box.appendChild(section);

    try {
      const data = await api.ytSearch(term, { limit: 12 });
      grid.innerHTML = '';
      if (!data.items.length) {
        grid.innerHTML = '<div class="empty" style="padding:12px 0">No YouTube results for that search.</div>';
        return;
      }
      data.items.forEach((item) => grid.appendChild(ytCard(item)));
    } catch (err) {
      grid.innerHTML = '';
      const note = document.createElement('div');
      note.className = 'noticeCard';
      if (err.data?.code === 'NO_API_KEY') {
        note.innerHTML = '<b>YouTube search isn’t enabled on this server.</b> Add a YouTube Data API v3 key as <code>YOUTUBE_API_KEY</code> to search from here. Meanwhile you can paste a YouTube link or video ID into the search box — it plays in the official embed.';
      } else if (err.data?.code === 'QUOTA') {
        note.innerHTML = '<b>YouTube quota reached.</b> The Data API daily quota for this key is used up; pasting a link still works.';
      } else {
        note.textContent = 'YouTube search failed: ' + (err.message || 'unknown error');
      }
      grid.appendChild(note);
    }
  }

  /** Light client-side detection so a pasted link goes straight to the embed. */
  function parseYouTubeTerm(term) {
    const raw = String(term || '').trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return { videoId: raw, listId: null };
    const listMatch = raw.match(/[?&]list=([A-Za-z0-9_-]+)/);
    const idMatch = raw.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([A-Za-z0-9_-]{11})/);
    if (idMatch) return { videoId: idMatch[1], listId: listMatch ? listMatch[1] : null };
    if (listMatch) return { videoId: null, listId: listMatch[1] };
    return null;
  }

  /* ------------------------------------------------------------------ intro */
  function intro() {
    const el = $('intro');
    if (sessionStorage.getItem('jt_intro_seen') === '1') {
      el.remove();
      return;
    }
    const word = $('word');
    'JUSTINTUBE'.split('').forEach((ch, i) => {
      const span = document.createElement('span');
      span.textContent = ch;
      if (i >= 6) span.className = 'r';
      span.style.animationDelay = 0.35 + i * 0.06 + 's';
      word.appendChild(span);
    });

    $('tap').onclick = () => {
      sessionStorage.setItem('jt_intro_seen', '1');
      $('tap').style.display = 'none';
      el.classList.add('go');
      playTaDum();
      setTimeout(() => el.classList.add('zoom'), 2600);
      setTimeout(() => el.remove(), 3900);
    };
    setTimeout(() => el.classList.add('go'), 600);
    setTimeout(() => el.remove(), 4200);
  }

  function playTaDum() {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const t0 = ac.currentTime + 0.05;
      const master = ac.createGain();
      master.gain.value = 0.5;
      master.connect(ac.destination);
      [[130, 48, 0.35, 0.9], [95, 34, 0.95, 2.2]].forEach(([f1, f2, delay, decay]) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f1, t0 + delay);
        osc.frequency.exponentialRampToValueAtTime(f2, t0 + delay + decay);
        gain.gain.setValueAtTime(0.0001, t0 + delay);
        gain.gain.linearRampToValueAtTime(0.7, t0 + delay + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + delay + decay);
        osc.connect(gain);
        gain.connect(master);
        osc.start(t0 + delay);
        osc.stop(t0 + delay + decay + 0.1);
      });
    } catch { /* audio is a nicety, not a requirement */ }
  }

  /* ------------------------------------------------------------------- boot */
  async function boot() {
    intro();
    bindChrome();
    bindPlayer();
    await refreshUser();
    renderSidebarSubs();
    renderAuthArea();
    navigate(location.pathname + location.search, false);

    try {
      const health = await api.health();
      if (!health.videos) toast('Library is empty — run `npm run seed`');
    } catch { /* offline banner handled per-view */ }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
