/* GPU-accelerated living portrait. The photo stays accessible even if graphics acceleration fails. */
(() => {
  const hero = document.querySelector('.hero');
  const frame = hero?.querySelector('.photo-frame');
  const photo = frame?.querySelector('img');
  let canvas = frame?.querySelector('.portrait-particles');
  if (!hero || !frame || !photo || !canvas) return;

  const sample = document.createElement('canvas');
  const sampleCtx = sample.getContext('2d', { willReadFrequently: true });
  if (!sampleCtx) return;

  const LEVELS = 16, STRIDE = 7;
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  const paused = () => document.body.classList.contains('no-motion');
  const idle = () => new Promise(resolve => {
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(resolve, { timeout: 180 });
    else setTimeout(resolve, 0);
  });
  const palette = Array.from({ length: LEVELS }, (_, i) => {
    const t = i / (LEVELS - 1);
    return 'rgba(' + Math.round(100 + 145 * t) + ',' +
      Math.round(111 + 128 * t) + ',' + Math.round(103 + 123 * t) +
      ',' + (0.25 + 0.75 * t).toFixed(3) + ')';
  });
  const hash = (x, y) => {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return n - Math.floor(n);
  };

  let renderer = null, forceFallback = false, ready = false, inView = true;
  let width = 0, height = 0, source = '', generation = 0, building = false;
  let animation = 0, resizeTimer = 0, startTime = 0, lastPaint = 0;
  let targetX = 0, targetY = 0, mx = 0, my = 0;
  let pointerX = -1000, pointerY = -1000, pointerActive = false;

  // The shader evaluates the original particle animation in parallel; JavaScript makes
  // one draw call per frame instead of a separate fillRect call for each portrait pixel.
  const vertexSource = `
    precision highp float;
    attribute vec2 aPosition;
    attribute float aSize;
    attribute float aLight;
    attribute float aSeed;
    attribute vec2 aDirection;
    uniform vec2 uResolution, uMouse, uPointer;
    uniform float uDensity, uTime, uScatter, uScan, uStill, uPointerActive, uOpacity;
    varying vec4 vColor;
    varying float vCoverage;
    void main() {
      float wave = (1.0-uStill)*sin(aPosition.y*.021+aPosition.x*.011-uTime*1.6);
      float glow = (1.0-uStill)*max(0.0,1.0-abs(aPosition.y-uScan)/53.0);
      vec2 pos = aPosition + aDirection*uScatter*vec2(.25+aSeed,.4+aSeed)
        + uMouse*vec2(2.2,1.6) + wave*vec2(.65,.38);
      if(uPointerActive>.5 && uStill<.5) {
        vec2 delta=aPosition-uPointer;
        float distanceSquared=dot(delta,delta);
        if(distanceSquared<10500.0 && distanceSquared>1.0) {
          float d=sqrt(distanceSquared);
          pos+=delta/d*4.8*(1.0-d/102.47);
        }
      }
      gl_Position=vec4(pos.x/uResolution.x*2.0-1.0,1.0-pos.y/uResolution.y*2.0,0.0,1.0);
      float diameter=aSize*(1.0+glow*.22)*uDensity;
      gl_PointSize=max(1.0,diameter);
      vCoverage=min(1.0,diameter*diameter);
      vColor=vec4(mix(vec3(100.,111.,103.),vec3(245.,239.,226.),aLight)/255.0,
        (.25+.75*aLight)*uOpacity);
    }`;
  const fragmentSource = `
    precision mediump float;
    varying vec4 vColor;
    varying float vCoverage;
    void main() { gl_FragColor=vec4(vColor.rgb,vColor.a*vCoverage); }`;

  function replaceCanvas() {
    const replacement = canvas.cloneNode(false);
    canvas.replaceWith(replacement);
    canvas = replacement;
  }

  function makeGPU(gl) {
    function shader(type, code) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, code); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw Error('Portrait shader unavailable');
      return sh;
    }
    const program = gl.createProgram();
    const vs = shader(gl.VERTEX_SHADER, vertexSource), fs = shader(gl.FRAGMENT_SHADER, fragmentSource);
    gl.attachShader(program, vs); gl.attachShader(program, fs); gl.linkProgram(program);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('Portrait graphics unavailable');
    const buffer = gl.createBuffer();
    const attribs = [['aPosition', 2, 0], ['aSize', 1, 2], ['aLight', 1, 3], ['aSeed', 1, 4], ['aDirection', 2, 5]]
      .map(([name, size, offset]) => [gl.getAttribLocation(program, name), size, offset * 4]);
    const uniforms = Object.fromEntries(['uResolution', 'uMouse', 'uPointer', 'uDensity', 'uTime', 'uScatter', 'uScan', 'uStill', 'uPointerActive', 'uOpacity']
      .map(name => [name, gl.getUniformLocation(program, name)]));
    let count = 0, density = 1;
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      stop(); generation++; forceFallback = true; ready = false; renderer = null; building = false;
      frame.classList.remove('particles-ready'); replaceCanvas();
      scheduleBuild();
    }, { once: true });
    return {
      kind: 'webgl',
      async upload(points, length, w, h, ratio) {
        density = ratio; count = length;
        canvas.width = Math.round(w * density); canvas.height = Math.round(h * density);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(program); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, points.subarray(0, count * STRIDE), gl.STATIC_DRAW);
        for (const [index, size, offset] of attribs) {
          if (index < 0) continue;
          gl.enableVertexAttribArray(index); gl.vertexAttribPointer(index, size, gl.FLOAT, false, STRIDE * 4, offset);
        }
        gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.clearColor(0, 0, 0, 0);
        gl.uniform2f(uniforms.uResolution, w, h);
        gl.uniform1f(uniforms.uDensity, density);
      },
      draw(s) {
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(uniforms.uMouse, s.mx, s.my);
        gl.uniform2f(uniforms.uPointer, pointerX, pointerY);
        gl.uniform1f(uniforms.uTime, s.time / 1000);
        gl.uniform1f(uniforms.uScatter, s.scatter);
        gl.uniform1f(uniforms.uScan, s.scan);
        gl.uniform1f(uniforms.uStill, s.still ? 1 : 0);
        gl.uniform1f(uniforms.uPointerActive, pointerActive ? 1 : 0);
        gl.uniform1f(uniforms.uOpacity, s.opacity);
        gl.drawArrays(gl.POINTS, 0, count);
      }
    };
  }

  // On browsers without WebGL, cache the same halftone dots into eight transparent
  // layers once. The animation then composites eight bitmaps, never thousands of dots.
  function makeCachedCanvas() {
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return null;
    let bitmapLayers = [], w = 0, h = 0;
    const LAYERS = 8;
    return {
      kind: 'cached-2d',
      async upload(points, count, newWidth, newHeight, ratio, valid) {
        w = newWidth; h = newHeight;
        const density = Math.min(ratio, 1.35);
        canvas.width = Math.round(w * density); canvas.height = Math.round(h * density);
        ctx.setTransform(density, 0, 0, density, 0, 0);
        const pending = Array.from({ length: LAYERS }, (_, i) => {
          const bitmap = document.createElement('canvas');
          bitmap.width = canvas.width; bitmap.height = canvas.height;
          const layer = bitmap.getContext('2d', { alpha: true });
          layer.setTransform(density, 0, 0, density, 0, 0);
          return { bitmap, layer, bucket: -1, angle: i * Math.PI * 2 / LAYERS };
        });
        let chunkStart = performance.now();
        for (let i = 0; i < count; i++) {
          const p = i * STRIDE, bucket = Math.round(points[p + 3] * (LEVELS - 1));
          const layer = pending[Math.min(LAYERS - 1, Math.floor(points[p + 4] * LAYERS))];
          if (layer.bucket !== bucket) { layer.layer.fillStyle = palette[bucket]; layer.bucket = bucket; }
          const d = points[p + 2]; layer.layer.fillRect(points[p] - d / 2, points[p + 1] - d / 2, d, d);
          if (i % 512 === 511 && performance.now() - chunkStart > 6) { await idle(); if (!valid()) return; chunkStart = performance.now(); }
        }
        if (valid()) bitmapLayers = pending;
      },
      draw(s) {
        ctx.clearRect(0, 0, w, h); ctx.globalAlpha = s.opacity;
        for (const part of bitmapLayers) {
          const wave = s.still ? 0 : Math.sin(s.time * .0016 + part.angle) * .45;
          const x = Math.cos(part.angle) * s.scatter * .7 + s.mx * 2.2 + wave;
          const y = Math.sin(part.angle) * s.scatter * .85 + s.my * 1.6 + wave * .6;
          ctx.drawImage(part.bitmap, x, y, w, h);
        }
        ctx.globalAlpha = 1;
        if (!s.still && s.scan >= -53 && s.scan <= h + 53) {
          const gradient = ctx.createLinearGradient(0, s.scan - 53, 0, s.scan + 53);
          gradient.addColorStop(0, 'rgba(194,212,163,0)');
          gradient.addColorStop(.5, 'rgba(220,232,203,.15)');
          gradient.addColorStop(1, 'rgba(194,212,163,0)');
          ctx.globalCompositeOperation = 'source-atop'; ctx.fillStyle = gradient;
          ctx.fillRect(0, s.scan - 53, w, 106); ctx.globalCompositeOperation = 'source-over';
        }
      }
    };
  }

  function chooseRenderer() {
    if (!forceFallback) {
      let gl = null;
      try {
        gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'low-power' });
        if (gl) return makeGPU(gl);
      } catch {
        if (gl) replaceCanvas();
      }
    }
    return makeCachedCanvas();
  }

  async function build() {
    if (!photo.naturalWidth || !photo.naturalHeight || !inView) return;
    const bounds = frame.getBoundingClientRect();
    const w = bounds.width, h = bounds.height, current = photo.currentSrc || photo.src;
    if (w < 10 || h < 10) return;
    if (ready && Math.abs(width - w) < 1 && Math.abs(height - h) < 1 && source === current) return;
    const job = ++generation, valid = () => job === generation;
    building = true;
    await idle(); // allow hero text/photo to paint before graphics setup and typed-array sampling
    if (!valid()) return;
    if (!renderer) renderer = chooseRenderer();
    if (!renderer) { building = false; return; }

    const step = w >= 500 ? 3.1 : w >= 360 ? 2.8 : 2.7;
    const columns = Math.ceil(w / step), rows = Math.ceil(h / step);
    sample.width = columns; sample.height = rows;
    const scale = Math.max(w / photo.naturalWidth, h / photo.naturalHeight);
    const drawWidth = photo.naturalWidth * scale, drawHeight = photo.naturalHeight * scale;
    sampleCtx.clearRect(0, 0, columns, rows);
    sampleCtx.drawImage(photo, (w - drawWidth) / 2 * columns / w, 0, drawWidth * columns / w, drawHeight * rows / h);
    let data; try { data = sampleCtx.getImageData(0, 0, columns, rows).data; } catch { building = false; return; }
    const points = new Float32Array(columns * rows * STRIDE), stepX = w / columns, stepY = h / rows;
    let count = 0, chunkStart = performance.now();
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const index = (row * columns + col) * 4;
        const luma = .2126 * data[index] + .7152 * data[index + 1] + .0722 * data[index + 2];
        if (luma < 24) continue;
        const light = Math.pow(clamp((luma - 22) / 210, 0, 1), .84);
        const seed = hash(col, row), phase = seed * Math.PI * 2;
        const indexOut = count++ * STRIDE;
        points[indexOut] = (col + .5) * stepX; points[indexOut + 1] = (row + .5) * stepY;
        points[indexOut + 2] = Math.min(stepX, stepY) * (.20 + .74 * light);
        points[indexOut + 3] = Math.round(light * (LEVELS - 1)) / (LEVELS - 1);
        points[indexOut + 4] = seed; points[indexOut + 5] = Math.cos(phase); points[indexOut + 6] = Math.sin(phase);
      }
      // Split set-up into short tasks even on throttled or low-end CPUs.
      if (row % 6 === 5 && performance.now() - chunkStart > 6) { await idle(); if (!valid()) return; chunkStart = performance.now(); }
    }
    if (!valid()) return;
    stop();
    try { await renderer.upload(points, count, w, h, Math.min(window.devicePixelRatio || 1, 1.8), valid); }
    catch {
      if (!valid()) return;
      // Retain the photo and recover on the cached 2D path if the GPU becomes unavailable.
      const wasGPU = renderer?.kind === 'webgl';
      forceFallback = true; renderer = null; ready = false; building = false;
      frame.classList.remove('particles-ready');
      if (wasGPU) { replaceCanvas(); scheduleBuild(); }
      return;
    }
    if (!valid()) return;
    width = w; height = h; source = current;
    if (!ready) startTime = performance.now();
    ready = true; building = false;
    frame.classList.add('particles-ready');
    paint(performance.now(), paused()); sync();
  }

  function paint(now, still) {
    if (!ready || !renderer) return;
    const time = Math.max(0, now - startTime);
    const progress = still ? 1 : clamp(time / 1800, 0, 1);
    const settled = 1 - Math.pow(1 - progress, 3);
    mx = still ? 0 : mx + (targetX - mx) * .10; my = still ? 0 : my + (targetY - my) * .10;
    renderer.draw({
      time, still, mx, my, scatter: (1 - settled) * 31,
      scan: still ? -10000 : ((time % 6800) / 6800) * (height + 150) - 75,
      opacity: still ? 1 : .55 + .45 * settled
    });
  }
  function tick(now) {
    animation = 0;
    if (!ready || paused() || !inView || document.hidden) return;
    // Full-rate formation/pointer interaction; gentler ambient movement otherwise.
    const interval = (now - startTime < 1900 || pointerActive) ? 32 : 42;
    if (now - lastPaint >= interval) { paint(now, false); lastPaint = now; }
    animation = requestAnimationFrame(tick);
  }
  function stop() { if (animation) cancelAnimationFrame(animation); animation = 0; }
  function sync() {
    if (!ready) {
      if (!building && inView && !document.hidden) scheduleBuild();
      return;
    }
    if (paused() || !inView || document.hidden) { stop(); if (paused()) paint(performance.now(), true); }
    else if (!animation) animation = requestAnimationFrame(tick);
  }
  function scheduleBuild() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { build().catch(() => { building = false; frame.classList.remove('particles-ready'); }); }, 100);
  }

  hero.addEventListener('portfolio:hero-replay', () => {
    if (paused()) return;
    startTime = performance.now(); lastPaint = 0; targetX = targetY = mx = my = 0; pointerActive = false;
    if (ready) paint(startTime, false); sync();
  });
  hero.addEventListener('pointermove', event => {
    if (paused() || event.pointerType === 'touch') return;
    const bounds = frame.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    pointerX = event.clientX - bounds.left; pointerY = event.clientY - bounds.top;
    pointerActive = pointerX >= 0 && pointerY >= 0 && pointerX <= bounds.width && pointerY <= bounds.height;
    targetX = clamp((pointerX / bounds.width - .5) * 2, -1, 1); targetY = clamp((pointerY / bounds.height - .5) * 2, -1, 1);
  }, { passive: true });
  hero.addEventListener('pointerleave', () => { pointerActive = false; targetX = targetY = 0; });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(entries => { inView = entries[0].isIntersecting; sync(); }, { threshold: .08 }).observe(frame);
  }
  if ('MutationObserver' in window) new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', sync);
  if ('ResizeObserver' in window) new ResizeObserver(scheduleBuild).observe(frame);
  else window.addEventListener('resize', scheduleBuild, { passive: true });
  photo.addEventListener('load', scheduleBuild);
  if (photo.complete && photo.naturalWidth) scheduleBuild();
})();
