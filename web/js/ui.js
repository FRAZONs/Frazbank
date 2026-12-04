/* Shared UI helpers. Classic script (works from file://). Defines window.Fraz and Fraz.ui.
   Rule for every page: server data goes in through textContent / h(), never innerHTML. */
(function () {
  'use strict';
  const Fraz = (window.Fraz = window.Fraz || { pages: {}, state: {} });

  /** h('div', {class:'x', onclick: fn, dataset:{a:1}}, 'text', childNode, [more children]) */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'html') throw new Error('h(): html attribute is not allowed');
      else el.setAttribute(k, v === true ? '' : v);
    }
    const add = (c) => {
      if (c == null || c === false) return;
      if (Array.isArray(c)) c.forEach(add);
      else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    };
    children.forEach(add);
    return el;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, ...children) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
    children.flat().forEach((c) => c != null && el.append(c instanceof Node ? c : document.createTextNode(String(c))));
    return el;
  }

  /** Small stroke icons (24x24). */
  const ICONS = {
    home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
    wallet: 'M3 7h16a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V7zm0 0V6a2 2 0 012-2h11M16 14h2',
    send: 'M4 12l16-8-6 16-3-7-7-1z',
    card: 'M3 6h18v12H3zM3 10h18M7 15h4',
    bot: 'M12 3v3M5 8h14a2 2 0 012 2v7a2 2 0 01-2 2H5a2 2 0 01-2-2v-7a2 2 0 012-2zM9 13h.01M15 13h.01M9 17h6',
    bell: 'M6 9a6 6 0 1112 0c0 6 2 7 2 7H4s2-1 2-7zM10 20a2 2 0 004 0',
    shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3zM9 12l2 2 4-4',
    gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 00-2-1.2L14 3h-4l-.6 2.6a7 7 0 00-2 1.2l-2.3-.9-2 3.4 2 1.5A7 7 0 005 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-.9a7 7 0 002 1.2L10 21h4l.6-2.6a7 7 0 002-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z',
    pulse: 'M3 12h4l3-8 4 16 3-8h4',
    logout: 'M9 4H5a2 2 0 00-2 2v12a2 2 0 002 2h4M16 8l4 4-4 4M20 12H9',
    plus: 'M12 5v14M5 12h14',
    arrowUp: 'M12 19V5M5 12l7-7 7 7',
    arrowDown: 'M12 5v14M5 12l7 7 7-7',
    check: 'M5 12l5 5 9-10',
    x: 'M6 6l12 12M18 6L6 18',
    upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
    list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
    server: 'M4 4h16v7H4zM4 13h16v7H4zM8 7.5h.01M8 16.5h.01',
  };
  function icon(name, size) {
    const s = size || 20;
    return svg('svg', { viewBox: '0 0 24 24', width: s, height: s, fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
      svg('path', { d: ICONS[name] || ICONS.pulse }));
  }

  const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
  /** money('1234.5') -> '₹1,234.50'. Amounts arrive from the API as strings. */
  function money(v) {
    const n = Number(v);
    return Number.isFinite(n) ? inr.format(n) : '—';
  }
  function date(iso, withTime) {
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    return d.toLocaleString('en-IN', withTime === false
      ? { day: '2-digit', month: 'short', year: 'numeric' }
      : { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  function relTime(iso) {
    const s = Math.round((Date.now() - new Date(iso)) / 1000);
    if (!Number.isFinite(s)) return '';
    if (s < 45) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }

  let toastHost;
  function toast(message, kind) {
    if (!toastHost) {
      toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
      document.body.append(toastHost);
    }
    const t = h('div', { class: 'toast ' + (kind || 'info') }, message);
    toastHost.append(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 4200);
  }

  /** modal({title, body: Node|string, actions:[{label, kind, onClick}]}) -> {close} */
  function modal(opts) {
    const previous = document.activeElement;
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); previous && previous.focus && previous.focus(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const actions = (opts.actions || [{ label: 'Close', kind: 'ghost' }]).map((a) =>
      h('button', { class: 'btn ' + (a.kind || 'ghost'), type: 'button',
        onclick: async () => { if (!a.onClick || (await a.onClick()) !== false) close(); } }, a.label));
    const overlay = h('div', { class: 'modal-overlay', onclick: (e) => e.target === overlay && close() },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title },
        h('h3', {}, opts.title), h('div', { class: 'modal-body' }, opts.body), h('div', { class: 'modal-actions' }, actions)));
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);
    const first = overlay.querySelector('input,select,textarea,button');
    first && first.focus();
    return { close };
  }

  /** Disable a button while an async action runs; shows errors as toasts. */
  async function busy(button, fn) {
    if (button.disabled) return;
    const label = button.textContent;
    button.disabled = true; button.classList.add('loading');
    try { return await fn(); }
    catch (e) { toast(e && e.message ? e.message : 'Something went wrong', 'error'); }
    finally { button.disabled = false; button.classList.remove('loading'); button.textContent = label; }
  }

  function count(el, to, ms) {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const fmt = (v) => money(v);
    if (reduce || !Number.isFinite(to)) { el.textContent = fmt(to); return; }
    const t0 = performance.now();
    (function tick(t) {
      const p = Math.min((t - t0) / (ms || 900), 1);
      el.textContent = fmt(to * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(tick);
    })(t0);
  }

  Fraz.ui = { h, svg, icon, money, date, relTime, toast, modal, busy, count };
})();
