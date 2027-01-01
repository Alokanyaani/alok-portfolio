/* Main-thread coordinator. Graphics work runs in an OffscreenCanvas worker when supported. */
(() => {
  const hero = document.querySelector('.hero'), frame = hero?.querySelector('.photo-frame');
  const photo = frame?.querySelector('img'), canvas = frame?.querySelector('.portrait-particles');
  if (!hero || !frame || !photo || !canvas) return;
  const scriptBase = new URL('.', document.currentScript.src);
  const workerURL = new URL('portrait-worker.js', scriptBase);
  const fallbackURL = new URL('portrait-legacy.js', scriptBase);
  let worker = null, transferred = false, failed = false, inView = true, resizeTimer = 0, pointerFrame = 0, sourceId = 0;
  let loadedSource = '', lastWidth = 0, lastHeight = 0, lastDensity = 0, readyTimer = 0, ready = false, latestPointer = null;
  const paused = () => document.body.classList.contains('no-motion');

  function legacy() {
    if (failed) return;
    failed = true; sourceId++;
    clearTimeout(resizeTimer); clearTimeout(readyTimer);
    if (pointerFrame) cancelAnimationFrame(pointerFrame);
    worker?.terminate(); worker = null;
    if (transferred) {
      const replacement = canvas.cloneNode(false);
      canvas.replaceWith(replacement);
    }
    frame.classList.remove('particles-ready');
    const script = document.createElement('script');
    script.src = fallbackURL.href; script.async = true; document.head.appendChild(script);
  }
  if (typeof Worker !== 'function' || typeof canvas.transferControlToOffscreen !== 'function' || typeof createImageBitmap !== 'function') {
    legacy(); return;
  }

  function state() {
    if (worker) worker.postMessage({ type: 'state', paused: paused(), inView, hidden: document.hidden });
  }
  function beginWorker() {
    if (worker || failed) return;
    try {
      worker = new Worker(workerURL);
      worker.addEventListener('message', event => {
        if (event.data.type === 'ready') {
          ready = true; clearTimeout(readyTimer);
          frame.classList.add('particles-ready');
        } else if (event.data.type === 'error') legacy();
      });
      worker.addEventListener('error', event => { event.preventDefault(); legacy(); });
      const offscreen = canvas.transferControlToOffscreen(); transferred = true;
      worker.postMessage({ type: 'init', canvas: offscreen, paused: paused(), inView, hidden: document.hidden }, [offscreen]);
    } catch { legacy(); }
  }

  async function update() {
    if (failed || !inView || document.hidden || !photo.naturalWidth) return;
    const bounds = frame.getBoundingClientRect(), width = bounds.width, height = bounds.height;
    const density = Math.min(window.devicePixelRatio || 1, 1.8), src = photo.currentSrc || photo.src;
    if (width < 10 || height < 10) return;
    if (src === loadedSource && Math.abs(width - lastWidth) < 1 && Math.abs(height - lastHeight) < 1 && density === lastDensity) return;
    beginWorker(); if (!worker) return;
    const request = ++sourceId;
    try {
      if (src !== loadedSource) {
        // The browser decodes once, then transfers the bitmap without copying pixels into JavaScript.
        const bitmap = await createImageBitmap(photo);
        if (failed || request !== sourceId || !worker) { bitmap.close?.(); return; }
        worker.postMessage({ type: 'source', bitmap, width, height, density }, [bitmap]);
        loadedSource = src;
      } else {
        worker.postMessage({ type: 'resize', width, height, density });
      }
      lastWidth = width; lastHeight = height; lastDensity = density;
      if (!ready) { clearTimeout(readyTimer); readyTimer = setTimeout(() => { if (!ready) legacy(); }, 10000); }
      state();
    } catch { legacy(); }
  }
  function schedule() {
    if (failed) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      // Give the browser its initial paint before creating the graphics worker.
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => { update(); }, { timeout: 180 });
      else update();
    }, 100);
  }
  hero.addEventListener('portfolio:hero-replay', () => {
    if (worker && !paused()) worker.postMessage({ type: 'replay' });
  });
  function sendPointer() {
    pointerFrame = 0;
    if (!worker || !latestPointer || paused()) return;
    const bounds = frame.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = latestPointer.x - bounds.left, y = latestPointer.y - bounds.top;
    const active = x >= 0 && y >= 0 && x <= bounds.width && y <= bounds.height;
    const clamp = n => Math.max(-1, Math.min(1, n));
    worker.postMessage({ type: 'pointer', x, y, active, targetX: clamp((x / bounds.width - .5) * 2), targetY: clamp((y / bounds.height - .5) * 2) });
  }
  hero.addEventListener('pointermove', event => {
    if (failed || paused() || event.pointerType === 'touch') return;
    latestPointer = { x: event.clientX, y: event.clientY };
    if (!pointerFrame) pointerFrame = requestAnimationFrame(sendPointer);
  }, { passive: true });
  hero.addEventListener('pointerleave', () => {
    latestPointer = null; if (pointerFrame) cancelAnimationFrame(pointerFrame); pointerFrame = 0;
    worker?.postMessage({ type: 'pointer', x: -1000, y: -1000, active: false, targetX: 0, targetY: 0 });
  });
  if ('IntersectionObserver' in window) new IntersectionObserver(entries => {
    inView = entries[0].isIntersecting; state(); if (inView && !ready) schedule();
  }, { threshold: .08 }).observe(frame);
  if ('MutationObserver' in window) new MutationObserver(state).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => { state(); if (!document.hidden && !ready) schedule(); });
  if ('ResizeObserver' in window) new ResizeObserver(schedule).observe(frame);
  else window.addEventListener('resize', schedule, { passive: true });
  photo.addEventListener('load', schedule);
  if (photo.complete && photo.naturalWidth) schedule();
})();
