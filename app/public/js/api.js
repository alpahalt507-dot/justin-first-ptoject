/* Thin API client for the JustinTube backend. */
(function () {
  // Sessions live in an httpOnly cookie; nothing sensitive is kept in JS or localStorage.
  try { localStorage.removeItem('jt_token'); } catch { /* storage unavailable */ }

  const api = {
    headers(extra) {
      return Object.assign({}, extra);
    },

    async request(path, options = {}) {
      const init = {
        method: options.method || 'GET',
        headers: this.headers(options.headers),
        credentials: 'same-origin',
      };
      if (options.form) {
        init.body = options.form;
      } else if (options.body !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(options.body);
      }

      const res = await fetch('/api' + path, init);
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }

      if (res.status === 401) window.dispatchEvent(new CustomEvent('jt:unauthorized'));
      if (!res.ok) {
        const err = new Error((data && data.error) || `Request failed (${res.status})`);
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    },

    get(path) { return this.request(path); },
    post(path, body) { return this.request(path, { method: 'POST', body }); },
    del(path) { return this.request(path, { method: 'DELETE' }); },
    postForm(path, form) { return this.request(path, { method: 'POST', form }); },

    /* ---- endpoints ---- */
    health: () => api.get('/health'),
    home: () => api.get('/home'),
    videos: (params) => api.get('/videos?' + new URLSearchParams(params)),
    video: (id) => api.get(`/videos/${id}`),
    like: (id) => api.post(`/videos/${id}/like`),
    view: (id, position) => api.post(`/videos/${id}/view`, { position }),
    comments: (id) => api.get(`/videos/${id}/comments`),
    comment: (id, body) => api.post(`/videos/${id}/comments`, { body }),
    deleteVideo: (id) => api.del(`/videos/${id}`),
    channel: (id) => api.get(`/channels/${id}`),
    subscribe: (id) => api.post(`/channels/${id}/subscribe`),
    login: (identifier, password) => api.post('/auth/login', { identifier, password }),
    register: (payload) => api.post('/auth/register', payload),
    me: () => api.get('/auth/me'),
    logout: () => api.post('/auth/logout'),
    history: () => api.get('/me/history'),
    liked: () => api.get('/me/liked'),
    subscriptions: () => api.get('/me/subscriptions'),
    searches: () => api.get('/me/searches'),
    saveSearch: (term) => api.post('/me/searches', { term }),
    clearSearches: () => api.del('/me/searches'),

    ytConfig: () => api.get('/youtube/config'),
    ytSearch: (q, opts = {}) => api.get('/youtube/search?' + new URLSearchParams({ q, ...opts })),
    ytVideo: (id) => api.get('/youtube/video/' + encodeURIComponent(id)),
    ytPlaylist: (id) => api.get('/youtube/playlist/' + encodeURIComponent(id)),
    ytResolve: (input) => api.get('/youtube/resolve?' + new URLSearchParams({ input })),
  };

  window.api = api;
})();
