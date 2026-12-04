(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;

  /* split headline into masked words */
  $$('.split').forEach(el => {
    let i = 0;
    const walk = node => [...node.childNodes].forEach(n => {
      if (n.nodeType === 3) {
        const frag = document.createDocumentFragment();
        n.textContent.split(/(\s+)/).forEach(t => {
          if (!t.trim()) { frag.append(t); return; }
          const w = document.createElement('span'); w.className = 'w';
          const s = document.createElement('span'); s.textContent = t; s.style.setProperty('--i', i++);
          w.append(s); frag.append(w);
        });
        n.replaceWith(frag);
      } else if (n.nodeType === 1) walk(n);
    });
    walk(el);
  });

  /* reveal on scroll */
  const io = new IntersectionObserver((es) => es.forEach(e => {
    if (!e.isIntersecting) return;
    e.target.classList.add('in'); io.unobserve(e.target);
    $$('[data-count]', e.target).forEach(countUp);
  }), { threshold: .15, rootMargin: '0px 0px -6% 0px' });
  $$('.reveal, .split').forEach(el => io.observe(el));

  /* count-up */
  function countUp(el) {
    if (el.dataset.done) return; el.dataset.done = 1;
    const to = +el.dataset.count, dec = +el.dataset.dec || 0, dur = 1800, t0 = performance.now();
    const fmt = v => dec ? v.toFixed(dec) : Math.round(v).toLocaleString('en-IN');
    const tick = t => {
      const p = Math.min((t - t0) / dur, 1), e = 1 - Math.pow(1 - p, 4);
      el.textContent = fmt(to * e);
      if (p < 1) requestAnimationFrame(tick);
    };
    reduce ? el.textContent = fmt(to) : requestAnimationFrame(tick);
  }
  // hero counter (visible at load)
  $$('.hero [data-count]').forEach(el => setTimeout(() => countUp(el), 700));

  /* nav: hide on scroll down, solid, progress bar */
  const nav = $('#nav'), bar = $('#progress');
  let lastY = 0;
  addEventListener('scroll', () => {
    const y = scrollY, h = document.documentElement.scrollHeight - innerHeight;
    bar.style.transform = `scaleX(${h > 0 ? y / h : 0})`;
    nav.classList.toggle('solid', y > 40);
    const open = $('#navLinks').classList.contains('open');
    nav.classList.toggle('hide', y > lastY && y > 400 && !open);
    lastY = y;
  }, { passive: true });

  const burger = $('#burger'), links = $('#navLinks');
  burger.addEventListener('click', () => {
    const o = links.classList.toggle('open'); burger.setAttribute('aria-expanded', o);
  });
  links.addEventListener('click', e => { if (e.target.closest('a')) { links.classList.remove('open'); burger.setAttribute('aria-expanded', false); } });

  /* cursor glow + parallax + magnetic */
  if (fine && !reduce) {
    const glow = $('#glow');
    let gx = 0, gy = 0, tx = 0, ty = 0;
    addEventListener('pointermove', e => { tx = e.clientX; ty = e.clientY; });
    (function loop() { gx += (tx - gx) * .08; gy += (ty - gy) * .08; glow.style.transform = `translate(${gx}px,${gy}px)`; requestAnimationFrame(loop); })();

    const hv = $('#heroVisual'), layers = $$('.parallax', hv);
    hv.addEventListener('pointermove', e => {
      const r = hv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
      layers.forEach(l => {
        const d = +l.dataset.depth;
        if (l.classList.contains('phone')) l.style.transform = `rotateY(${x * 10}deg) rotateX(${-y * 8}deg)`;
        else l.style.transform = `translate(${x * 34 * d}px,${y * 28 * d}px)`;
      });
    });
    hv.addEventListener('pointerleave', () => layers.forEach(l => l.style.transform = ''));

    $$('.magnetic').forEach(b => {
      b.addEventListener('pointermove', e => {
        const r = b.getBoundingClientRect();
        b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * .25}px,${(e.clientY - r.top - r.height / 2) * .35}px)`;
      });
      b.addEventListener('pointerleave', () => b.style.transform = '');
    });

    /* card tilt */
    const t = $('#tilt'), shine = $('.shine', t);
    t.parentElement.addEventListener('pointermove', e => {
      const r = t.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      t.style.transform = `rotateY(${(x - .5) * 28}deg) rotateX(${(.5 - y) * 22}deg) scale(1.03)`;
      shine.style.setProperty('--mx', x * 100 + '%'); shine.style.setProperty('--my', y * 100 + '%');
    });
    t.parentElement.addEventListener('pointerleave', () => { t.style.transform = ''; });
  }

  /* sticky showcase: swap phone screens by active step */
  const steps = $$('.step'), screens = $$('.scr'), dots = $$('.dots i');
  const setScreen = i => {
    steps.forEach((s, k) => s.classList.toggle('is-active', k === i));
    screens.forEach((s, k) => s.classList.toggle('is-active', k === i));
    dots.forEach((d, k) => d.classList.toggle('on', k === i));
  };
  const so = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) setScreen(+e.target.dataset.screen);
  }), { rootMargin: '-45% 0px -45% 0px' });
  steps.forEach(s => so.observe(s));

  /* service map: hovering or focusing a service traces the connected data path */
  const serviceMap = $('[data-service-map]');
  if (serviceMap) {
    const links = $$('.service-link', serviceMap);
    const clearFlow = () => {
      serviceMap.classList.remove('is-active');
      links.forEach(link => link.classList.remove('is-flow'));
    };
    const highlight = node => {
      const service = node.dataset.service;
      if (!service) return;
      serviceMap.classList.add('is-active');
      links.forEach(link => link.classList.toggle('is-flow', (link.dataset.flow || '').split(/\s+/).includes(service)));
    };
    $$('.service-node', serviceMap).forEach(node => {
      node.addEventListener('pointerenter', () => highlight(node));
      node.addEventListener('pointerleave', clearFlow);
      node.addEventListener('focus', () => highlight(node));
      node.addEventListener('blur', clearFlow);
      node.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          highlight(node);
        } else if (event.key === 'Escape') clearFlow();
      });
    });
    serviceMap.addEventListener('pointerleave', clearFlow);
  }

  /* savings calculator */
  const $m = $('#monthly'), $y = $('#years'), $r = $('#rate');
  const inr = v => '₹' + Math.round(v).toLocaleString('en-IN');
  let shown = 0, raf;
  function paintRange(el) { el.style.setProperty('--p', (el.value - el.min) / (el.max - el.min) * 100 + '%'); }
  function calc() {
    [$m, $y, $r].forEach(paintRange);
    const P = +$m.value, yrs = +$y.value, rate = +$r.value / 100 / 12;
    const pts = []; let bal = 0;
    for (let m = 0; m <= yrs * 12; m++) { if (m) bal = (bal + P) * (1 + rate); pts.push(bal); }
    const invest = P * yrs * 12;
    $('#vMonthly').textContent = inr(P);
    $('#vYears').textContent = yrs + (yrs > 1 ? ' years' : ' year');
    $('#vRate').textContent = (+$r.value).toFixed(1) + '% p.a.';
    $('#rInvest').textContent = inr(invest);
    $('#rGain').textContent = inr(bal - invest);
    const from = shown; cancelAnimationFrame(raf);
    const t0 = performance.now();
    const step = t => {
      const p = Math.min((t - t0) / 600, 1), e = 1 - Math.pow(1 - p, 3);
      shown = from + (bal - from) * e; $('#rTotal').textContent = inr(shown);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    // chart
    const W = 400, H = 140, max = pts[pts.length - 1] || 1;
    const xy = pts.map((v, i) => [i / (pts.length - 1 || 1) * W, H - 8 - v / max * (H - 24)]);
    const d = xy.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
    $('#line').setAttribute('d', d);
    $('#area').setAttribute('d', d + `L${W} ${H}L0 ${H}Z`);
  }
  [$m, $y, $r].forEach(el => el.addEventListener('input', calc));
  calc();

  /* closing CTA: hand the visitor to the app's sign-up (no inline handlers, so a strict CSP works) */
  const signup = $('#signup');
  if (signup) signup.addEventListener('submit', e => { e.preventDefault(); location.href = 'app.html#/register'; });
})();
