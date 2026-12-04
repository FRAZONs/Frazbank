/* Accounts: list, open account, deposit/withdraw, statement with date filter and CSV export. */
(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, icon, money, date, toast, busy, modal } = Fraz.ui;
  const api = Fraz.api;

  const TYPE_LABEL = { SAVINGS: 'Savings', CURRENT: 'Current' };
  const KIND_LABEL = { DEPOSIT: 'Deposit', WITHDRAW: 'Withdrawal', TRANSFER_OUT: 'Transfer sent', TRANSFER_IN: 'Transfer received' };
  const INBOUND = new Set(['DEPOSIT', 'TRANSFER_IN']);

  /** Valid money input: positive, at most 2 decimals. Returns the normalised string or null. */
  function parseAmount(raw) {
    const v = String(raw || '').trim().replace(/,/g, '');
    if (!/^\d{1,13}(\.\d{1,2})?$/.test(v)) return null;
    return Number(v) > 0 ? Number(v).toFixed(2) : null;
  }
  Fraz.parseAmount = parseAmount;

  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); toast('Copied', 'success'); }
    catch (_) { const sel = window.getSelection(); const r = document.createRange(); r.selectNodeContents(btn.previousSibling); sel.removeAllRanges(); sel.addRange(r); toast('Press Ctrl+C to copy', 'info'); }
  }

  function csvCell(v) {
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formula injection
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function downloadCsv(account, rows) {
    const lines = [['Date', 'Type', 'Description', 'Amount', 'Balance']].concat(rows.map((r) =>
      [new Date(r.created_at).toISOString(), r.type, r.description, (INBOUND.has(r.type) ? '' : '-') + r.amount, r.balance]));
    const blob = new Blob([lines.map((l) => l.map(csvCell).join(',')).join('\n')], { type: 'text/csv' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'statement-' + account.account_number.slice(-4) + '.csv' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function openAccountModal(onDone) {
    const type = h('select', { id: 'newType' }, h('option', { value: 'SAVINGS' }, 'Savings'), h('option', { value: 'CURRENT' }, 'Current'));
    modal({ title: 'Open a new account', body: h('div', { class: 'field' }, h('label', { for: 'newType' }, 'Account type'), type, h('small', {}, 'Your account starts with a zero balance. You can deposit right after.')),
      actions: [{ label: 'Cancel', kind: 'ghost' }, { label: 'Open account', kind: 'primary', onClick: async () => {
        try { const a = await api.openAccount(type.value); toast('Account opened', 'success'); await onDone(a); }
        catch (e) { toast(e.message, 'error'); return false; }
      } }] });
  }

  Fraz.pages.accounts = {
    title: 'Accounts',
    async render(view, ctx) {
      let accounts = await Fraz.state.refresh();
      const selected = accounts.find((a) => a.id === ctx.params.id) || accounts[0];

      const openBtn = h('button', { class: 'btn primary small', type: 'button', onclick: () => openAccountModal((a) => { location.hash = '#/accounts?id=' + encodeURIComponent(a.id); }) }, icon('plus', 16), 'Open account');
      const list = h('section', { class: 'card' }, h('div', { class: 'row spread' }, h('h3', {}, 'Your accounts'), openBtn),
        accounts.length ? h('div', { class: 'list', style: { gap: '10px' } }, accounts.map((a) =>
          h('a', { class: 'acct', href: '#/accounts?id=' + encodeURIComponent(a.id), 'aria-current': a.id === selected.id ? 'true' : null, style: a.id === selected.id ? { borderColor: 'rgba(198,255,61,.5)' } : null },
            h('span', { class: 'ico' }, icon('wallet', 20)),
            h('div', { class: 'grow' }, h('b', {}, TYPE_LABEL[a.account_type] || a.account_type), h('small', {}, '•••• ' + a.account_number.slice(-4))),
            h('b', { class: 'num' }, money(a.balance)))))
          : h('div', { class: 'empty' }, h('h4', {}, 'No accounts yet'), h('p', {}, 'Open a savings or current account to get started.')));

      if (!selected) { view.append(list); return; }
      const detail = h('div', { class: 'grid' });
      view.append(h('div', { class: 'grid g-21' }, h('div', { class: 'grid' }, list), detail));

      const balanceEl = h('div', { class: 'num', style: { fontFamily: 'Space Grotesk', fontSize: '2.2rem', fontWeight: 700 } }, money(selected.balance));
      const amount = h('input', { id: 'amt', inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off', 'aria-describedby': 'amtErr' });
      const amtErr = h('div', { class: 'err', id: 'amtErr', role: 'alert' });
      const tbody = h('tbody'); const stmtNote = h('p', { class: 'muted' });
      const from = h('input', { type: 'date', id: 'from' }); const to = h('input', { type: 'date', id: 'to' });
      let rows = [];

      async function loadStatement() {
        const f = from.value ? new Date(from.value + 'T00:00:00').toISOString() : undefined;
        const t = to.value ? new Date(to.value + 'T23:59:59.999').toISOString() : undefined;
        try { rows = await api.statement(selected.id, f, t); } catch (e) { stmtNote.textContent = e.message; return; }
        stmtNote.textContent = rows.length ? rows.length + ' transaction' + (rows.length === 1 ? '' : 's') + ', newest first' : 'No transactions in this period.';
        tbody.replaceChildren(...rows.map((r) => h('tr', {},
          h('td', {}, date(r.created_at)), h('td', {}, KIND_LABEL[r.type] || r.description),
          h('td', { class: 'num ' + (INBOUND.has(r.type) ? 'pos' : '') , style: { textAlign: 'right' } }, (INBOUND.has(r.type) ? '+' : '−') + money(r.amount)),
          h('td', { class: 'num', style: { textAlign: 'right' } }, money(r.balance)))));
      }

      async function move(kind, btn) {
        amtErr.textContent = '';
        const v = parseAmount(amount.value);
        if (!v) { amtErr.textContent = 'Enter an amount above zero, with up to 2 decimals.'; amount.setAttribute('aria-invalid', 'true'); return; }
        amount.removeAttribute('aria-invalid');
        if (kind === 'withdraw' && Number(v) > Number(selected.balance)) { amtErr.textContent = 'That is more than the available balance (' + money(selected.balance) + ').'; return; }
        await busy(btn, async () => {
          try {
            const out = kind === 'deposit' ? await api.deposit(selected.id, v) : await api.withdraw(selected.id, v);
            selected.balance = out.balance; balanceEl.textContent = money(out.balance); amount.value = '';
            toast((kind === 'deposit' ? 'Deposited ' : 'Withdrew ') + money(v), 'success');
            await Fraz.state.refresh(); await loadStatement();
          } catch (e) { amtErr.textContent = e.message; }
        });
      }

      detail.append(
        h('section', { class: 'card' },
          h('div', { class: 'row spread' }, h('div', {}, h('small', { class: 'muted' }, (TYPE_LABEL[selected.account_type] || '') + ' account'),
            h('div', { class: 'row', style: { gap: '8px' } }, h('code', { class: 'num' }, selected.account_number), h('button', { class: 'btn ghost small', type: 'button', onclick: (e) => copy(selected.account_number, e.currentTarget) }, 'Copy'))),
            h('span', { class: 'badge lime' }, 'Active')),
          balanceEl, h('small', { class: 'muted' }, 'Available balance')),
        h('section', { class: 'card' }, h('h3', {}, 'Add or withdraw money'),
          h('div', { class: 'field' }, h('label', { for: 'amt' }, 'Amount (₹)'), amount, amtErr),
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', type: 'button', onclick: (e) => move('deposit', e.currentTarget) }, icon('arrowDown', 16), 'Deposit'),
            h('button', { class: 'btn ghost', type: 'button', onclick: (e) => move('withdraw', e.currentTarget) }, icon('arrowUp', 16), 'Withdraw'))));

      view.append(h('section', { class: 'card' },
        h('div', { class: 'row spread' }, h('h3', {}, 'Statement'),
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => rows.length ? downloadCsv(selected, rows) : toast('Nothing to export', 'info') }, icon('upload', 16), 'Download CSV')),
        h('div', { class: 'row', style: { alignItems: 'end', marginBottom: '12px' } },
          h('div', { class: 'field', style: { margin: 0 } }, h('label', { for: 'from' }, 'From'), from),
          h('div', { class: 'field', style: { margin: 0 } }, h('label', { for: 'to' }, 'To'), to),
          h('button', { class: 'btn ghost small', type: 'button', onclick: (e) => busy(e.currentTarget, loadStatement) }, 'Apply'),
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => { from.value = ''; to.value = ''; loadStatement(); } }, 'Clear')),
        stmtNote,
        h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Details'), h('th', { style: { textAlign: 'right' } }, 'Amount'), h('th', { style: { textAlign: 'right' } }, 'Balance'))), tbody))));
      await loadStatement();
    },
  };
})();
