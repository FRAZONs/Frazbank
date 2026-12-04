/* System health (ADMIN): probes every service's /health through the gateway (GET /system/health). */
(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, busy } = Fraz.ui;
  const api = Fraz.api;

  const LABEL = { ok: 'Healthy', down: 'Down', unconfigured: 'Not configured' };
  const NAMES = { 'api-gateway': 'API gateway', 'ai-assistant': 'AI assistant' };
  const pretty = (name) => NAMES[name] || name.replace(/^./, (c) => c.toUpperCase());

  Fraz.pages.system = {
    title: 'System health',
    async render(view) {
      let timer = null;
      const banner = h('div', { class: 'banner' });
      const grid = h('div', { class: 'svc-grid' });
      const checked = h('span', { class: 'muted' });
      const auto = h('input', { type: 'checkbox', id: 'autoCheck', checked: true });

      async function check() {
        let data;
        try { data = await api.systemHealth(); }
        catch (e) {
          banner.className = 'banner degraded';
          banner.replaceChildren(h('span', { class: 'dot down' }), h('div', {}, h('h2', {}, 'Could not reach the gateway'), h('p', { class: 'muted' }, e.message)));
          grid.replaceChildren();
          return;
        }
        const total = data.services.length;
        const healthy = data.services.filter((s) => s.status === 'ok').length;
        banner.className = 'banner ' + (data.overall === 'ok' ? 'ok' : 'degraded');
        banner.replaceChildren(h('span', { class: 'dot ' + (data.overall === 'ok' ? 'ok' : 'down') }),
          h('div', {}, h('h2', {}, data.overall === 'ok' ? 'All ' + total + ' services healthy' : healthy + ' of ' + total + ' services healthy'),
            h('p', { class: 'muted' }, data.simulated ? 'Simulated results from demo mode.' : 'Probed live through the gateway, 2 second timeout each.')));
        grid.replaceChildren(...data.services.map((s) => h('div', { class: 'svc ' + s.status },
          h('div', { class: 'name' }, h('span', { class: 'dot ' + s.status }), pretty(s.name)),
          h('div', { class: 'meta' }, LABEL[s.status] || s.status, s.latency_ms != null && s.name !== 'api-gateway' ? ' · ' + s.latency_ms + ' ms' : ''),
          s.detail ? h('div', { class: 'meta' }, s.detail) : null)));
        checked.textContent = 'Last checked ' + new Date(data.checked_at).toLocaleTimeString('en-IN');
      }

      auto.addEventListener('change', () => { clearInterval(timer); if (auto.checked) timer = setInterval(check, 10000); });
      view.append(
        h('section', { class: 'card' }, h('div', { class: 'row spread' },
          h('div', {}, h('h3', { style: { marginBottom: '4px' } }, 'Service health'),
            h('p', { class: 'ops-note' }, 'Calls each service’s /health endpoint. Postgres, RabbitMQ and Qdrant are not probed here; check them with docker compose ps.')),
          h('div', { class: 'row' }, checked, h('label', { class: 'toggle-row', for: 'autoCheck' }, auto, 'Auto-refresh'),
            h('button', { class: 'btn ghost small', type: 'button', onclick: (e) => busy(e.currentTarget, check) }, 'Check now')))),
        banner, grid);
      await check();
      timer = setInterval(check, 10000);
      return () => clearInterval(timer);
    },
  };
})();
