const toggle = document.querySelector('.nav-toggle'), nav = document.querySelector('nav');
toggle.addEventListener('click', () => { const open = nav.classList.toggle('open'); toggle.setAttribute('aria-expanded', String(open)); toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu') });
nav.querySelectorAll('a').forEach(a => a.addEventListener('click', () => { nav.classList.remove('open'); toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-label', 'Open menu') }));
const motion = document.querySelector('.motion'), label = document.querySelector('.motion-label'), icon = document.querySelector('.motion-icon');
let preference = matchMedia('(prefers-reduced-motion: reduce)'), reduced = preference.matches;
const countFrames = new Map();
const counters = [...document.querySelectorAll('[data-count]')];
const numberFormatters = new Map();
function formatCount(target, value) { const decimals = Number(target.dataset.decimals || 0); if (!numberFormatters.has(decimals)) numberFormatters.set(decimals, new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })); return numberFormatters.get(decimals).format(value) }
function finishCount(el) { cancelAnimationFrame(countFrames.get(el)); countFrames.delete(el); el.textContent = formatCount(el, Number(el.dataset.count)) }
function setMotion(off) { reduced = off; document.body.classList.toggle('no-motion', off); document.documentElement.classList.toggle('no-motion', off); motion.setAttribute('aria-pressed', String(off)); motion.setAttribute('aria-label', off ? 'Enable motion' : 'Pause motion'); label.textContent = off ? 'Motion off' : 'Motion on'; icon.textContent = off ? '▷' : 'Ⅱ'; if (off) counters.forEach(finishCount) }
setMotion(reduced); motion.addEventListener('click', () => setMotion(!reduced)); preference.addEventListener?.('change', e => setMotion(e.matches));
const copy = document.querySelector('.copy-btn'), status = document.getElementById('copy-status');
copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(copy.dataset.copy); status.textContent = 'Copied!'; setTimeout(() => status.textContent = '', 2200) } catch { status.textContent = 'Select the email address to copy.' } });
function animateCount(el) { if (reduced) { finishCount(el); return } const end = Number(el.dataset.count), start = performance.now(), duration = 1250; let lastText = el.textContent; function step(now) { if (reduced) { finishCount(el); return } const progress = Math.min((now - start) / duration, 1), eased = 1 - Math.pow(1 - progress, 3); const nextText = formatCount(el, end * eased); if (nextText !== lastText) { el.textContent = nextText; lastText = nextText } if (progress < 1) countFrames.set(el, requestAnimationFrame(step)); else finishCount(el) } countFrames.set(el, requestAnimationFrame(step)) }
const progress = document.querySelector('.reading-progress'); let queued = false;
function updateProgress() { const limit = document.documentElement.scrollHeight - innerHeight; progress.style.transform = 'scaleX(' + Math.min(1, Math.max(0, limit > 0 ? scrollY / limit : 0)) + ')'; queued = false }
function queueProgress() { if (!queued) { queued = true; requestAnimationFrame(updateProgress) } }
addEventListener('scroll', queueProgress, { passive: true }); addEventListener('resize', queueProgress, { passive: true }); document.querySelectorAll('details').forEach(d => d.addEventListener('toggle', queueProgress)); updateProgress();
if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => { entries.forEach(e => { if (e.isIntersecting) { if (!reduced) e.target.classList.add('reveal'); observer.unobserve(e.target) } }) }, { threshold: .12 }); document.querySelectorAll('.section-heading,.about-grid,.project,.skill-card,.achievement-card,.timeline article,.contact-inner').forEach(el => observer.observe(el));
  const counterObserver = new IntersectionObserver(entries => { entries.forEach(e => { if (e.isIntersecting) { animateCount(e.target); counterObserver.unobserve(e.target) } }) }, { threshold: .6 }); counters.forEach(el => counterObserver.observe(el));
  const navigationObserver = new IntersectionObserver(entries => { entries.forEach(e => { if (e.isIntersecting) { nav.querySelectorAll('a').forEach(a => a.classList.toggle('active', a.hash === '#' + e.target.id)) } }) }, { rootMargin: '-15% 0px -65% 0px' }); document.querySelectorAll('main section[id]').forEach(s => navigationObserver.observe(s))
}

// Replay the original hero entrance once when a visitor returns after leaving the front page.
(() => {
  const hero = document.querySelector('.hero');
  if (!hero) return;
  let away = false, pending = false;
  function checkHeroReturn() {
    pending = false;
    const rect = hero.getBoundingClientRect();
    const viewport = window.innerHeight;
    // Hysteresis avoids restarting while the visitor only scrolls a few pixels.
    const left = rect.top < -Math.min(rect.height * .35, viewport * .42);
    const returned = rect.top >= -Math.min(rect.height * .10, viewport * .12)
      && rect.top < viewport * .25 && rect.bottom > viewport * .55;
    if (left) {
      away = true;
    } else if (away && returned) {
      away = false;
      if (reduced) return;
      hero.classList.add('hero-animation-reset');
      void hero.offsetWidth;
      hero.classList.remove('hero-animation-reset');
      hero.dispatchEvent(new Event('portfolio:hero-replay'));
    }
  }
  function queueHeroCheck() {
    if (!pending) {
      pending = true;
      requestAnimationFrame(checkHeroReturn);
    }
  }
  window.addEventListener('scroll', queueHeroCheck, { passive: true });
  window.addEventListener('resize', queueHeroCheck, { passive: true });
  window.addEventListener('pageshow', queueHeroCheck);
  checkHeroReturn();
})();
