(() => {
  'use strict';
  const container = document.getElementById('savedVideos');
  const status = document.getElementById('status');
  const reload = document.getElementById('reload');

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  async function request(url, options = {}) {
    const response = await fetch(url, { credentials:'same-origin', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function showEmpty() {
    const empty = element('div', 'empty');
    empty.append(element('h2','', 'Nothing saved yet'));
    empty.append(element('p','', 'Save videos in Galaxy to find them here.'));
    const link = element('a','', 'Explore Galaxy');
    link.href = '/';
    empty.append(link);
    container.append(empty);
  }

  function createCard(item) {
    const card = element('article', 'card');
    const video = element('video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'none';
    // Only allow browser-loadable media protocols.
    try {
      const media = new URL(item.video_url, location.origin);
      if (media.protocol === 'https:' || (media.protocol === 'http:' && location.protocol === 'http:')) {
        video.src = media.href;
      }
    } catch (_) { /* Keep card readable if a URL is malformed. */ }
    const details = element('div', 'details');
    const creator = element('div', 'creator', '@' + (item.username || 'creator'));
    const caption = element('p', 'caption', item.caption || 'Untitled video');
    const date = element('div','saved-date', 'Saved ' + (item.created_at ? new Date(item.created_at).toLocaleDateString() : 'recently'));
    const actions = element('div','actions');
    const play = element('button','', 'Play'); play.type = 'button';
    play.addEventListener('click', async () => {
      try { await video.play(); } catch (_) { status.textContent = 'This video cannot be played here.'; }
    });
    const remove = element('button','remove','Remove'); remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove saved video');
    remove.addEventListener('click', async () => {
      remove.disabled = true; status.textContent = 'Removing saved video…';
      try {
        await request(`/api/videos/${encodeURIComponent(item.video_id)}/bookmark`, { method:'DELETE' });
        video.pause(); card.remove();
        if (!container.children.length) showEmpty();
        status.textContent = 'Video removed from Watch Later.';
      } catch (err) { status.textContent = err.message; remove.disabled = false; }
    });
    actions.append(play, remove); details.append(creator, caption, date, actions); card.append(video, details);
    return card;
  }

  async function load() {
    reload.disabled = true; status.textContent = 'Loading your saved videos…';
    container.replaceChildren();
    try {
      const data = await request('/api/videos/bookmarks');
      const items = Array.isArray(data.bookmarks) ? data.bookmarks : [];
      if (!items.length) { showEmpty(); status.textContent = 'You have no saved videos.'; }
      else {
        const fragment = document.createDocumentFragment();
        for (const item of items) fragment.append(createCard(item));
        container.append(fragment);
        status.textContent = `${items.length} saved video${items.length === 1 ? '' : 's'}`;
      }
    } catch (err) {
      status.textContent = err.status === 401 ? 'Please sign in to Galaxy to see your saved videos.' : `Could not load Watch Later: ${err.message}`;
      if (err.status === 401) {
        const link = element('a', '', 'Return to Galaxy to sign in'); link.href = '/'; container.append(link);
      }
    } finally { reload.disabled = false; }
  }
  reload.addEventListener('click', load);
  load();
})();
