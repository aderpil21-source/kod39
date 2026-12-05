'use strict';
(() => {
  const file = '/assets/round-one-rules.mp4';
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('aria-label', 'Кот объясняет правила игры');
  video.style.cssText = 'position:fixed;right:2vw;bottom:2vh;width:min(23vw,42vh);z-index:5;border-radius:12px;pointer-events:none';
  let active = false;
  let session;
  const source = (async () => {
    try {
      const cache = await caches.open('kod39-round-rules-v1');
      let response = await cache.match(file);
      if (!response) {
        response = await fetch(file);
        if (!response.ok) throw Error();
        await cache.put(file, response.clone());
      }
      video.src = URL.createObjectURL(await response.blob());
    } catch { video.src = file; }
  })();
  function hide() {
    video.pause();
    video.remove();
    document.body.classList.remove('round-rules-playing');
  }
  video.addEventListener('ended', hide);
  window.addEventListener('kod39-render', async () => {
    const state = window.Kod39NotesBridge?.context().state;
    const visible = state?.round === 0 && ['READY','VOTING'].includes(state.phase) && !state.applied.includes(0);
    if (!visible) { active = false; hide(); return; }
    if (active && session === state.session) return;
    active = true;
    session = state.session;
    await source;
    if (!active || video.isConnected) return;
    video.currentTime = 0;
    video.muted = true;
    document.body.append(video);
    document.body.classList.add('round-rules-playing');
    window.ScreenAudio?.attach();
    video.play().catch(hide);
  });
})();
