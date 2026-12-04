/* Dashboard: balances, accounts, recent activity and a 14-day money in/out chart, all from real API data. */
(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, svg, icon, money, date, count, toast, busy } = Fraz.ui;
  const api = Fraz.api;

  const IN = new Set(['DEPOSIT', 'TRANSFER_IN']);
  const LABEL = { DEPOSIT: 'Deposit', WITHDRAW: 'Withdrawal', TRANSFER_OUT: 'Transfer sent', TRANSFER_IN: 'Transfer received' };

  function chart(txs, days) {
    const W = 560, H = 190, pad = { l: 8, r: 8, t: 10, b: 24 };
    const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (days - 1));
    const buckets = Array.from({ length: days }, (_, i) => ({ d: new Date(start.getTime() + i * 86400000), in: 0, out: 0 }));
    txs.forEach((t) => {
      const i = Math.floor((new Date(t.created_at) - start) / 86400000);
      if (i >= 0 && i < days) buckets[i][IN.has(t.type) ? 'in' : 'out'] += Number(t.amount);
    });
    const max = Math.max(1, ...buckets.map((b) => Math.max(b.in, b.out)));
    const bw = (W - pad.l - pad.r) / days, bar = Math.max(3, bw / 2 - 2);
    const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
    const root = svg('svg', { class: 'chart', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Money in and out over the last ' + days + ' days' });
    [0.5, 1].forEach((f) => root.append(svg('line', { x1: pad.l, x2: W - pad.r, y1: y(max * f), y2: y(max * f), stroke: 'rgba(255,255,255,.07)' })));
    root.append(svg('text', { x: W - pad.r, y: y(max) - 3, 'text-anchor': 'end' }, money(max)));
    buckets.forEach((b, i) => {
      const x = pad.l + i * bw + bw / 2;
      [['in', '#5be3a1', -bar - 1], ['out', '#ff7a7a', 1]].forEach(([k, color, dx]) => {
        if (!b[k]) return;
        root.append(svg('rect', { x: x + dx, y: y(b[k]), width: bar, height: H - pad.b - y(b[k]), rx: 3, fill: color },
          svg('title', {}, date(b.d, false) + ' · ' + (k === 'in' ? 'In ' : 'Out ') + money(b[k]))));
      });
      if (i % 3 === 0 || i === days - 1) root.append(svg('text', { x, y: H - 6, 'text-anchor': 'middle' }, b.d.getDate() + '/' + (b.d.getMonth() + 1)));
    });
    return root;
  }

  function txRow(t, accountLabel) {
    const inbound = IN.has(t.type);
    return h('div', { class: 'tx' },
      h('span', { class: 'ico ' + (inbound ? 'in' : 'out') }, icon(inbound ? 'arrowDown' : 'arrowUp', 18)),
      h('div', { class: 'grow' }, h('b', {}, LABEL[t.type] || t.description), h('small', {}, date(t.created_at) + (accountLabel ? ' · ' + accountLabel : ''))),
      h('span', { class: 'amount ' + (inbound ? 'pos' : '') }, (inbound ? '+' : '−') + money(t.amount)));
  }

  Fraz.pages.dashboard = {
    title: 'Dashboard',
    async render(view) {
      const name = (Fraz.state.profile && Fraz.state.profile.full_name) || Fraz.state.user.email;
      view.append(h('div', { class: 'grid g-2' }, h('div', { class: 'card skeleton', style: { height: '150px' } }), h('div', { class: 'card skeleton', style: { height: '150px' } })));

      let accounts, notes = [];
      try { accounts = await Fraz.state.refresh(); } catch (e) { view.replaceChildren(h('div', { class: 'card empty' }, h('h4', {}, 'Could not load your accounts'), h('p', {}, e.message))); return; }
      const statements = await Promise.all(accounts.map((a) => api.statement(a.id).then((rows) => rows.map((r) => Object.assign({ account: a }, r))).catch(() => [])));
      try { notes = await api.notifications(); } catch (_) { /* optional widget */ }
      const txs = statements.flat().sort((a, b) => b.created_at.localeCompare(a.created_at));
      const total = accounts.reduce((n, a) => n + Number(a.balance), 0);
      const last30 = txs.filter((t) => Date.now() - new Date(t.created_at) < 30 * 86400000);
      const moneyIn = last30.filter((t) => IN.has(t.type)).reduce((n, t) => n + Number(t.amount), 0);
      const moneyOut = last30.filter((t) => !IN.has(t.type)).reduce((n, t) => n + Number(t.amount), 0);

      const amt = h('div', { class: 'amt' }, money(0));
      const hero = h('section', { class: 'card hero-balance' },
        h('div', { style: { position: 'relative', zIndex: 1 } }, h('small', { style: { opacity: .8 } }, 'Welcome back, ' + name.split(' ')[0]), h('div', {}, h('small', { style: { opacity: .8 } }, 'Total balance'), amt),
          h('div', { class: 'quick' },
            h('a', { class: 'btn primary small', href: '#/payments' }, icon('send', 16), 'Send money'),
            h('a', { class: 'btn ghost small', href: '#/accounts' }, icon('plus', 16), 'Add money'),
            h('a', { class: 'btn ghost small', href: '#/assistant' }, icon('bot', 16), 'Ask Fraz AI'))));

      const unread = notes.filter((n) => Date.now() - new Date(n.created_at) < 7 * 86400000).length;
      const stats = h('div', { class: 'grid', style: { gridTemplateColumns: '1fr' } },
        h('div', { class: 'card stat' }, h('small', { class: 'muted' }, 'In, last 30 days'), h('b', { class: 'pos' }, money(moneyIn))),
        h('div', { class: 'card stat' }, h('small', { class: 'muted' }, 'Out, last 30 days'), h('b', { class: 'neg' }, money(moneyOut))));

      const accountList = h('section', { class: 'card' }, h('div', { class: 'row spread' }, h('h3', {}, 'Your accounts'), h('a', { class: 'btn ghost small', href: '#/accounts' }, 'Manage')),
        accounts.length ? h('div', { class: 'list', style: { gap: '10px' } }, accounts.map((a) =>
          h('a', { class: 'acct', href: '#/accounts?id=' + encodeURIComponent(a.id) },
            h('span', { class: 'ico' }, icon('wallet', 20)),
            h('div', { class: 'grow' }, h('b', {}, a.account_type === 'SAVINGS' ? 'Savings' : 'Current'), h('small', {}, '•••• ' + a.account_number.slice(-4))),
            h('b', { class: 'num' }, money(a.balance)))))
          : h('div', { class: 'empty' }, h('h4', {}, 'No accounts yet'), h('p', {}, 'Open your first account to start banking.'),
            h('button', { class: 'btn primary', style: { marginTop: '14px' }, type: 'button', onclick: (e) => busy(e.currentTarget, async () => { await api.openAccount('SAVINGS'); toast('Savings account opened', 'success'); Fraz.go('accounts'); location.reload(); }) }, 'Open savings account')));

      const label = (t) => '•••• ' + t.account.account_number.slice(-4);
      const activity = h('section', { class: 'card' }, h('div', { class: 'row spread' }, h('h3', {}, 'Recent activity'), h('a', { class: 'btn ghost small', href: '#/notifications' }, unread + ' alert' + (unread === 1 ? '' : 's'))),
        txs.length ? h('div', { class: 'list' }, txs.slice(0, 8).map((t) => txRow(t, label(t)))) : h('div', { class: 'empty' }, h('h4', {}, 'Nothing here yet'), h('p', {}, 'Deposits and transfers will appear here.')));

      const chartCard = h('section', { class: 'card' }, h('h3', {}, 'Money in and out, last 14 days'), chart(txs, 14),
        h('div', { class: 'legend' }, h('span', {}, h('i', { style: { background: '#5be3a1' } }), 'In'), h('span', {}, h('i', { style: { background: '#ff7a7a' } }), 'Out')));

      view.replaceChildren(h('div', { class: 'grid g-21' }, hero, stats), h('div', { class: 'grid g-2' }, accountList, activity), chartCard);
      count(amt, total, 1000);
    },
  };
})();
