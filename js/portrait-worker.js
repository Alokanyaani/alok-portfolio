/* Off-main-thread halftone renderer. Same look, motion and shader as the page renderer. */
(() => {
  const LEVELS = 16, STRIDE = 7;
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  const idle = () => new Promise(resolve => setTimeout(resolve, 0));
  let canvas = null, photo = null, renderer = null, ready = false, building = false, generation = 0;
  let width = 0, height = 0, density = 1, startTime = 0, lastPaint = 0, animation = 0, inView = true, hidden = false, paused = false;
  let targetX = 0, targetY = 0, mx = 0, my = 0, pointerX = -1000, pointerY = -1000, pointerActive = false;
  const sample = new OffscreenCanvas(1, 1);
  const sampleCtx = sample.getContext('2d', { willReadFrequently: true });
  const nextFrame = typeof self.requestAnimationFrame === 'function' ? fn => self.requestAnimationFrame(fn) : fn => setTimeout(() => fn(performance.now()), 33);
  const cancelFrame = typeof self.cancelAnimationFrame === 'function' ? id => self.cancelAnimationFrame(id) : id => clearTimeout(id);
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
      stop(); self.postMessage({ type: 'error', reason: 'Graphics context lost' });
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
          const bitmap = new OffscreenCanvas(1, 1);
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
    const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    if (gl) return makeGPU(gl);
    return makeCachedCanvas();
  }
  async function build(w, h, ratio) {
    if (!photo || !canvas || !sampleCtx || w < 10 || h < 10) return;
    const job = ++generation, valid = () => job === generation;
    building = true; stop();
    try {
      if (!renderer) renderer = chooseRenderer();
      if (!renderer) throw Error('No worker graphics renderer');
      const step = w >= 500 ? 3.1 : w >= 360 ? 2.8 : 2.7;
      const columns = Math.ceil(w / step), rows = Math.ceil(h / step);
      sample.width = columns; sample.height = rows;
      const scale = Math.max(w / photo.width, h / photo.height);
      const drawWidth = photo.width * scale, drawHeight = photo.height * scale;
      sampleCtx.clearRect(0, 0, columns, rows);
      sampleCtx.drawImage(photo, (w - drawWidth) / 2 * columns / w, 0, drawWidth * columns / w, drawHeight * rows / h);
      const data = sampleCtx.getImageData(0, 0, columns, rows).data;
      const points = new Float32Array(columns * rows * STRIDE), stepX = w / columns, stepY = h / rows;
      let count = 0, chunkStart = performance.now();
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < columns; col++) {
          const index = (row * columns + col) * 4;
          const luma = .2126 * data[index] + .7152 * data[index + 1] + .0722 * data[index + 2];
          if (luma < 24) continue;
          const light = Math.pow(clamp((luma - 22) / 210, 0, 1), .84);
          const seed = hash(col, row), phase = seed * Math.PI * 2, p = count++ * STRIDE;
          points[p] = (col + .5) * stepX; points[p + 1] = (row + .5) * stepY;
          points[p + 2] = Math.min(stepX, stepY) * (.20 + .74 * light);
          points[p + 3] = Math.round(light * (LEVELS - 1)) / (LEVELS - 1);
          points[p + 4] = seed; points[p + 5] = Math.cos(phase); points[p + 6] = Math.sin(phase);
        }
        if (row % 8 === 7 && performance.now() - chunkStart > 8) { await idle(); if (!valid()) return; chunkStart = performance.now(); }
      }
      if (!valid()) return;
      await renderer.upload(points, count, w, h, Math.min(ratio || 1, 1.8), valid);
      if (!valid()) return;
      width = w; height = h; density = ratio;
      if (!ready) startTime = performance.now();
      ready = true; building = false;
      paint(performance.now(), paused); self.postMessage({ type: 'ready', renderer: renderer.kind }); sync();
    } catch (error) {
      if (!valid()) return;
      building = false; ready = false; stop(); self.postMessage({ type: 'error', reason: String(error?.message || error) });
    }
  }
  function paint(now, still) {
    if (!ready || !renderer) return;
    const time = Math.max(0, now - startTime), progress = still ? 1 : clamp(time / 1800, 0, 1);
    const settled = 1 - Math.pow(1 - progress, 3);
    mx = still ? 0 : mx + (targetX - mx) * .10; my = still ? 0 : my + (targetY - my) * .10;
    renderer.draw({
      time, still, mx, my, scatter: (1 - settled) * 31,
      scan: still ? -10000 : ((time % 6800) / 6800) * (height + 150) - 75, opacity: still ? 1 : .55 + .45 * settled
    });
  }
  function tick(now) {
    animation = 0;
    if (!ready || building || paused || !inView || hidden) return;
    const interval = (now - startTime < 1900 || pointerActive) ? 32 : 48;
    if (now - lastPaint >= interval) { paint(now, false); lastPaint = now; }
    animation = nextFrame(tick);
  }
  function stop() { if (animation) cancelFrame(animation); animation = 0; }
  function sync() {
    if (!ready || building) return;
    if (paused || !inView || hidden) { stop(); if (paused) paint(performance.now(), true); }
    else if (!animation) animation = nextFrame(tick);
  }
  self.addEventListener('message', event => {
    const d = event.data;
    if (d.type === 'init') {
      canvas = d.canvas; paused = d.paused; hidden = d.hidden; inView = d.inView;
    } else if (d.type === 'source') {
      photo?.close?.(); photo = d.bitmap; build(d.width, d.height, d.density);
    } else if (d.type === 'resize') {
      if (photo && (Math.abs(d.width - width) > .5 || Math.abs(d.height - height) > .5 || d.density !== density)) build(d.width, d.height, d.density);
    } else if (d.type === 'state') {
      paused = d.paused; hidden = d.hidden; inView = d.inView; sync();
    } else if (d.type === 'pointer') {
      pointerX = d.x; pointerY = d.y; pointerActive = d.active; targetX = d.targetX; targetY = d.targetY;
    } else if (d.type === 'replay' && !paused) {
      startTime = performance.now(); lastPaint = 0; targetX = targetY = mx = my = 0; pointerActive = false;
      if (ready && !building) paint(startTime, false); sync();
    }
  });
})();
