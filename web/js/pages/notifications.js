(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, icon, relTime, date, toast } = Fraz.ui;
  const api = Fraz.api;

  Fraz.pages.notifications = {
    title: 'Notifications',
    async render(view) {
      let active = true;
      let loading = false;
      const list = h('div', { class: 'list' });
      const status = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' });
      const lastUpdated = h('small', { class: 'muted' });

      function paint(items) {
        list.replaceChildren();
        if (!items.length) {
          list.append(h('div', { class: 'empty' }, h('h4', {}, 'You’re all caught up'), h('p', {}, 'Bank alerts will appear here.')));
          return;
        }
        items.forEach((item) => {
          const transfer = item.type === 'TRANSFER_COMPLETED';
          const login = item.type === 'LOGIN_COMPLETED';
          const glyph = transfer ? 'send' : (login ? 'shield' : 'bell');
          const label = transfer ? 'Transfer' : (login ? 'Security' : 'Bank alert');
          const content = h('div', { class: 'grow' },
            h('div', { class: 'row' },
              h('b', {}, label),
              h('span', { class: 'badge' }, item.type || 'NOTICE')),
            h('p', { style: { marginTop: '4px', overflowWrap: 'anywhere' } }, item.message || 'You have a new bank alert.'),
            h('small', { class: 'muted' }, relTime(item.created_at) + ' · ' + date(item.created_at)));
          const timestamp = h('time', { class: 'muted', datetime: item.created_at, title: date(item.created_at) }, relTime(item.created_at));
          list.append(h('article', { class: 'tx' },
            h('span', { class: 'ico ' + (transfer ? 'in' : '') }, icon(glyph, 18)),
            content, timestamp));
        });
      }

      async function refresh() {
        if (loading || !active) return;
        loading = true;
        status.textContent = 'Refreshing alerts…';
        try {
          const result = await api.notifications();
          if (!active) return;
          paint(Array.isArray(result) ? result : []);
          status.textContent = '';
          lastUpdated.textContent = 'Updated ' + new Date().toLocaleTimeString();
        } catch (error) {
          if (!active) return;
          status.textContent = 'Could not refresh notifications: ' + error.message;
          if (!list.childElementCount) list.replaceChildren(h('div', { class: 'empty' }, h('h4', {}, 'Notifications are unavailable'), h('p', {}, error.message)));
          toast(error.message, 'error');
        } finally {
          loading = false;
        }
      }

      const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, 15000);
      const onVisibility = () => { if (!document.hidden) refresh(); };
      document.addEventListener('visibilitychange', onVisibility);
      view.replaceChildren(h('section', { class: 'card' },
        h('div', { class: 'row spread' }, h('h3', {}, 'Recent alerts'),
          h('div', { class: 'row' }, lastUpdated, h('button', { class: 'btn ghost small', type: 'button', onclick: refresh }, icon('pulse', 16), 'Refresh'))),
        status, list));
      refresh();
      return () => {
        active = false;
        window.clearInterval(timer);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    },
  };
})();
