/* App shell: boot, auth, onboarding, router, navigation, network-log drawer. */
(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, icon, toast, busy } = Fraz.ui;
  const api = Fraz.api;
  const root = document.getElementById('app');
  const state = Fraz.state;
  state.user = api.user(); state.profile = null; state.accounts = [];
  state.refresh = async function () { state.accounts = await api.listAccounts(); return state.accounts; };

  const NAV = [
    { id: 'dashboard', label: 'Dashboard', icon: 'home' },
    { id: 'accounts', label: 'Accounts', icon: 'wallet' },
    { id: 'payments', label: 'Payments', icon: 'send' },
    { id: 'cards', label: 'Cards', icon: 'card' },
    { id: 'assistant', label: 'AI Assistant', icon: 'bot' },
    { id: 'notifications', label: 'Alerts', icon: 'bell' },
    { id: 'admin', label: 'Admin', icon: 'shield', roles: ['ADMIN'] },
    { id: 'audit', label: 'AI audit', icon: 'list', roles: ['ADMIN'] },
    { id: 'system', label: 'System', icon: 'server', roles: ['ADMIN'] },
    { id: 'settings', label: 'Settings', icon: 'gear' },
  ];
  let cleanup = null;
  let drawer = null;
  let renderSequence = 0;

  /* ------------------------------------------------------------ helpers */
  const logo = () => h('a', { class: 'logo', href: 'index.html' }, h('span', { class: 'logo-mark' }, h('i'), h('i')), 'Frazbank');
  const modeBadge = () => api.mode === 'demo'
    ? h('span', { class: 'badge demo-badge', title: 'No bank API found, so this runs on an in-browser sandbox' }, 'Demo mode')
    : h('span', { class: 'badge lime', title: 'Connected to ' + (api.base || 'gateway') }, 'Live · ' + (api.base || 'gateway'));
  function field(label, input, hint) {
    const id = input.id || (input.id = 'f' + Math.random().toString(36).slice(2, 8));
    return h('div', { class: 'field' }, h('label', { for: id }, label), input, hint ? h('small', {}, hint) : null);
  }
  function parseHash() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [name, query] = raw.split('?');
    return { name: name || 'dashboard', params: Object.fromEntries(new URLSearchParams(query || '')) };
  }
  const go = (name) => { location.hash = '#/' + name; };
  Fraz.go = go;

  function signOut(message) {
    api.logout(); state.user = null; state.profile = null; state.accounts = [];
    if (cleanup) { try { cleanup(); } catch (_) { /* ignore */ } cleanup = null; }
    renderAuth('login');
    if (message) toast(message, 'info');
  }
  window.addEventListener('fraz:unauthorized', () => state.user && signOut('Your session expired. Please sign in again.'));

  /* ------------------------------------------------------------ auth */
  function renderAuth(initial) {
    let tab = initial || (location.hash.includes('register') ? 'register' : 'login');
    const errBox = h('div', { class: 'err', role: 'alert' });
    const email = h('input', { type: 'email', autocomplete: 'email', required: true, placeholder: 'you@example.com' });
    const password = h('input', { type: 'password', required: true, minlength: 12, autocomplete: tab === 'login' ? 'current-password' : 'new-password' });
    const submit = h('button', { class: 'btn primary block', type: 'submit' }, tab === 'login' ? 'Sign in' : 'Create account');
    const tabs = h('div', { class: 'tabs', role: 'tablist' },
      ['login', 'register'].map((t) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(t === tab),
        onclick: () => renderAuth(t) }, t === 'login' ? 'Sign in' : 'Open account')));
    const form = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); errBox.textContent = '';
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.value)) { errBox.textContent = 'Enter a valid email address.'; return; }
      if (tab === 'register' && password.value.length < 12) { errBox.textContent = 'Use at least 12 characters for your password.'; return; }
      await busy(submit, async () => {
        try {
          if (tab === 'register') { await api.register(email.value.trim(), password.value); }
          await api.login(email.value.trim(), password.value);
          state.user = api.user(); await enter();
        } catch (ex) { errBox.textContent = ex.message + (ex.correlationId ? ' (ref ' + ex.correlationId.slice(0, 8) + ')' : ''); }
      });
    } },
      field('Email', email), field('Password', password, tab === 'register' ? 'At least 12 characters.' : null), errBox, submit);

    const demo = api.mode === 'demo' ? h('div', { class: 'demo-box' },
      h('b', {}, 'Demo mode'), h('p', { class: 'muted' }, 'No bank API was found, so Frazbank runs on a sandbox stored in this browser. Nothing leaves your device. Don’t use a real password.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost small', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { await api.demoLogin('CUSTOMER'); state.user = api.user(); await enter(); }) }, 'Try as customer'),
        h('button', { class: 'btn ghost small', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { await api.demoLogin('ADMIN'); state.user = api.user(); await enter(); }) }, 'Try as admin'))) : null;

    root.replaceChildren(h('div', { class: 'auth' },
      h('section', { class: 'auth-art' }, logo(),
        h('div', {}, h('h2', {}, 'Banking that moves at ', h('em', {}, 'your speed.')), h('p', {}, 'Instant transfers, safer cards and an assistant that answers from the bank’s own policies.')),
        h('div', { class: 'float-card', 'aria-hidden': 'true' }, h('div', { class: 'row spread' }, h('b', {}, 'FRAZ'), h('span', {}, ')))')), h('div', { class: 'chip' }), h('div', { class: 'pan' }, '4821 •••• •••• 9034'))),
      h('section', { class: 'auth-form' }, h('div', { class: 'auth-box' },
        h('h1', {}, tab === 'login' ? 'Welcome back' : 'Open your account'),
        h('p', { class: 'muted' }, tab === 'login' ? 'Sign in to continue.' : 'It takes about two minutes.'),
        tabs, form, demo, h('p', { class: 'muted', style: { marginTop: '20px', fontSize: '.82rem' } }, modeBadge(), ' ', h('a', { href: 'index.html', style: { textDecoration: 'underline' } }, 'Back to website'))))));
    email.focus();
  }

  /* ------------------------------------------------------------ onboarding */
  function renderOnboarding() {
    const name = h('input', { required: true, minlength: 2, autocomplete: 'name', placeholder: 'As on your ID' });
    const phone = h('input', { required: true, type: 'tel', autocomplete: 'tel', placeholder: '9876543210' });
    const errBox = h('div', { class: 'err', role: 'alert' });
    const btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Continue');
    root.replaceChildren(h('div', { class: 'auth' }, h('section', { class: 'auth-art' }, logo(), h('h2', {}, 'Almost ', h('em', {}, 'there.')), h('p', {}, 'We need a few details to set up your customer profile. KYC verification follows.')),
      h('section', { class: 'auth-form' }, h('form', { class: 'auth-box', novalidate: true, onsubmit: async (e) => {
        e.preventDefault(); errBox.textContent = '';
        if (name.value.trim().length < 2) { errBox.textContent = 'Enter your full name.'; return; }
        if (!/^\+?[\d\s-]{7,15}$/.test(phone.value.trim())) { errBox.textContent = 'Enter a valid phone number (7 to 15 digits).'; return; }
        await busy(btn, async () => {
          try { await api.createProfile(name.value.trim(), phone.value.trim()); await enter(); }
          catch (ex) { errBox.textContent = ex.message; }
        });
      } }, h('h1', {}, 'Create your profile'), h('p', { class: 'muted', style: { marginBottom: '22px' } }, 'Signed in as ' + state.user.email),
        field('Full name', name), field('Phone number', phone), errBox, btn,
        h('button', { class: 'btn ghost block', type: 'button', style: { marginTop: '10px' }, onclick: () => signOut() }, 'Sign out')))));
    name.focus();
  }

  /* ------------------------------------------------------------ shell + router */
  function renderShell() {
    const u = state.user;
    const items = NAV.filter((n) => !n.roles || n.roles.includes(u.role));
    const links = items.map((n) => h('a', { href: '#/' + n.id, dataset: { page: n.id } }, icon(n.icon), h('span', {}, n.label)));
    const title = h('h1', { id: 'pageTitle' }, 'Dashboard');
    const view = h('main', { class: 'view', id: 'view', tabindex: '-1' });
    root.replaceChildren(h('div', { class: 'shell' },
      h('aside', { class: 'side' }, logo(), h('nav', { class: 'nav', 'aria-label': 'Main' }, links),
        h('div', { class: 'side-foot' }, modeBadge())),
      h('div', { class: 'main' },
        h('header', { class: 'topbar' }, title,
          h('div', { class: 'row' },
            h('button', { class: 'icon-btn', type: 'button', title: 'Network log (correlation IDs)', 'aria-label': 'Open network log', onclick: openDrawer }, icon('pulse', 18)),
            h('div', { class: 'user-chip' }, h('span', { class: 'avatar' }, (u.email[0] || '?').toUpperCase()), h('span', { class: 'email' }, u.email), h('span', { class: 'badge ' + (u.role === 'ADMIN' ? 'violet' : '') }, u.role)),
            h('button', { class: 'icon-btn', type: 'button', title: 'Sign out', 'aria-label': 'Sign out', onclick: () => signOut() }, icon('logout', 18)))),
        view)));
  }

  function openDrawer() {
    if (drawer) { drawer.classList.add('open'); return; }
    const body = h('div', { class: 'body' });
    const paint = (entries) => body.replaceChildren(...(entries.length ? entries.map((e) =>
      h('div', { class: 'log' },
        h('div', { class: 'row spread' }, h('code', {}, e.method + ' ' + e.path), h('span', { class: 'badge ' + (e.status >= 400 || e.status === 0 ? 'red' : 'lime') }, e.status || 'ERR')),
        h('div', { class: 'cid' }, e.ms + ' ms · ' + e.mode + ' · X-Correlation-ID ' + e.correlationId))) : [h('p', { class: 'muted' }, 'No requests yet.')]));
    paint(api.netLog()); api.onLog(paint);
    drawer = h('aside', { class: 'drawer', 'aria-label': 'Network log' },
      h('header', {}, h('div', {}, h('h3', {}, 'Network log'), h('small', { class: 'muted' }, 'Every call carries a correlation ID that each service logs.')),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => drawer.classList.remove('open') }, icon('x', 18))), body);
    document.body.append(drawer);
    requestAnimationFrame(() => drawer.classList.add('open'));
  }

  async function render() {
    if (!state.user || !document.getElementById('view')) return;
    const renderId = ++renderSequence;
    const { name, params } = parseHash();
    const page = Fraz.pages[name];
    const allowed = NAV.find((n) => n.id === name && (!n.roles || n.roles.includes(state.user.role)));
    if (!allowed) { go('dashboard'); return; }
    document.querySelectorAll('.nav a').forEach((a) => a.dataset.page === name ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
    const view = document.getElementById('view');
    if (cleanup) { try { cleanup(); } catch (_) { /* ignore */ } cleanup = null; }
    const nav = NAV.find((n) => n.id === name);
    document.getElementById('pageTitle').textContent = (page && page.title) || nav.label;
    document.title = nav.label + ' · Frazbank';
    view.replaceChildren();
    view.style.animation = 'none'; void view.offsetWidth; view.style.animation = '';
    if (!page) {
      view.append(h('div', { class: 'card empty' }, h('h4', {}, nav.label + ' is not installed yet'), h('p', {}, 'This section is built by a separate task. Its file is js/pages/' + name + '.js.')));
      return;
    }
    const pageView = document.createElement('div');
    try {
      const pageCleanup = await page.render(pageView, { params, go });
      if (renderId !== renderSequence) {
        if (pageCleanup) pageCleanup();
        return;
      }
      view.replaceChildren(...pageView.childNodes);
      cleanup = pageCleanup || null;
    } catch (ex) {
      if (renderId !== renderSequence) return;
      view.replaceChildren(h('div', { class: 'card empty' }, h('h4', {}, 'This page could not load'), h('p', {}, ex.message || 'Unexpected error')));
    }
    view.focus({ preventScroll: true });
  }

  async function enter() {
    state.user = api.user();
    if (!state.user) return renderAuth('login');
    try {
      if (state.user.role === 'CUSTOMER') {
        try { state.profile = await api.me(); }
        catch (ex) { if (ex.status === 404) return renderOnboarding(); throw ex; }
      }
      await state.refresh();
    } catch (ex) {
      if (ex.status === 401) return signOut();
      toast(ex.message, 'error');
    }
    renderShell();
    if (!location.hash || /login|register/.test(location.hash)) location.hash = '#/dashboard';
    render();
  }

  window.addEventListener('hashchange', render);
  (async function boot() {
    root.replaceChildren(h('div', { class: 'auth-form', style: { minHeight: '100vh' } }, h('div', { class: 'skeleton', style: { width: '220px', height: '24px' } })));
    await api.ready();
    state.user ? enter() : renderAuth();
  })();
})();
