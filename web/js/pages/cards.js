(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, icon, money, date, toast } = Fraz.ui;
  const api = Fraz.api;

  Fraz.pages.cards = {
    title: 'Cards',
    async render(view) {
      const status = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' });
      const cardList = h('div', { class: 'grid g-2' });
      const issueList = h('div', { class: 'list' });
      let cards = [];
      let accounts = [];

      function saveCard(card, patch, control, statusText) {
        if (control) control.disabled = true;
        api.updateCard(card.id, patch).then((updated) => {
          Object.assign(card, updated);
          status.textContent = statusText || 'Card settings saved.';
          paintCards();
        }).catch((error) => {
          status.textContent = 'Could not update card: ' + error.message;
          toast(error.message, 'error');
          if (control) {
            if ('checked' in control) control.checked = patch.frozen != null ? card.status === 'FROZEN' : (patch.online_enabled != null ? card.online_enabled : card.international_enabled);
            if (patch.daily_limit != null) control.value = card.daily_limit;
            control.disabled = false;
          }
        });
      }

      function toggleRow(label, checked, onChange) {
        const input = h('input', { type: 'checkbox', checked, style: { width: 'auto', accentColor: 'var(--lime)' }, 'aria-label': label });
        input.addEventListener('change', () => onChange(input.checked, input));
        return h('label', { class: 'row spread', style: { padding: '7px 0', cursor: 'pointer' } }, h('span', {}, label), input);
      }

      function paintCards() {
        cardList.replaceChildren();
        if (!cards.length) {
          cardList.append(h('div', { class: 'card empty' }, h('h4', {}, 'No cards yet'), h('p', {}, 'Issue a card for one of your accounts below.')));
          return;
        }
        cards.forEach((card) => {
          const frozen = card.status === 'FROZEN';
          const limit = h('input', { id: 'limit-' + card.id, type: 'range', min: '0', max: '500000', step: '10000', value: Number(card.daily_limit), 'aria-label': 'Daily spending limit' });
          const limitValue = h('b', {}, money(card.daily_limit));
          limit.addEventListener('input', () => { limitValue.textContent = money(limit.value); });
          limit.addEventListener('change', () => saveCard(card, { daily_limit: limit.value }, limit, 'Daily limit saved.'));
          const face = h('div', { class: 'card', style: {
            minHeight: '176px', padding: '22px', borderRadius: '20px',
            background: frozen ? 'linear-gradient(135deg,#3b3e4b,#171923)' : 'linear-gradient(135deg,#6755e8,#242044 60%,#151824)',
            display: 'flex', flexDirection: 'column', justifyContent: 'space-between', border: '1px solid rgba(255,255,255,.15)',
          } },
            h('div', { class: 'row spread' }, h('span', { class: 'badge ' + (frozen ? 'red' : 'lime') }, frozen ? 'FROZEN' : 'ACTIVE'), h('b', {}, card.brand || 'CARD')),
            h('div', { style: { fontFamily: 'ui-monospace,Consolas,monospace', letterSpacing: '.18em', fontSize: '1.05rem' } }, '••••  ••••  ••••  ' + card.last4),
            h('div', { class: 'row spread' }, h('small', { class: 'muted' }, 'FRAZBANK DEBIT'), h('small', { class: 'muted' }, 'Issued ' + date(card.created_at, false))));
          const settings = h('div', { class: 'card', style: { padding: '16px' } },
            toggleRow(frozen ? 'Unfreeze card' : 'Freeze card', frozen, (checked, input) => saveCard(card, { frozen: checked }, input, checked ? 'Card frozen.' : 'Card unfrozen.')),
            toggleRow('Online payments', !!card.online_enabled, (checked, input) => saveCard(card, { online_enabled: checked }, input)),
            toggleRow('International payments', !!card.international_enabled, (checked, input) => saveCard(card, { international_enabled: checked }, input)),
            h('div', { class: 'field', style: { margin: '12px 0 0' } },
              h('div', { class: 'row spread' }, h('label', { for: 'limit-' + card.id }, 'Daily limit'), limitValue),
              limit, h('small', {}, 'Adjust from ₹0 to ₹5,00,000')));
          cardList.append(h('article', { class: 'list', style: { gap: '12px' } }, face, settings));
        });
      }

      function paintIssueAccounts() {
        issueList.replaceChildren();
        if (!accounts.length) {
          issueList.append(h('p', { class: 'muted' }, 'Open an account before issuing a card.'));
          return;
        }
        accounts.forEach((account) => {
          const existing = cards.some((card) => card.account_id === account.id);
          const issue = h('button', { class: 'btn ghost small', type: 'button', disabled: existing }, existing ? 'Card issued' : 'Issue card');
          issue.addEventListener('click', async () => {
            issue.disabled = true;
            issue.textContent = 'Issuing…';
            try {
              const card = await api.issueCard(account.id);
              cards.push(card);
              status.textContent = 'Card issued for account •••• ' + account.account_number.slice(-4) + '.';
              paintCards();
              paintIssueAccounts();
            } catch (error) {
              issue.disabled = false;
              issue.textContent = 'Issue card';
              status.textContent = 'Could not issue card: ' + error.message;
              toast('Card service may be unavailable: ' + error.message, 'error');
            }
          });
          issueList.append(h('div', { class: 'row spread', style: { padding: '12px 0', borderTop: '1px solid var(--line)' } },
            h('span', {}, account.account_type === 'SAVINGS' ? 'Savings' : 'Current', h('small', { class: 'muted', style: { display: 'block' } }, 'Account •••• ' + account.account_number.slice(-4))),
            issue));
        });
      }

      async function refresh() {
        status.textContent = 'Loading cards…';
        try {
          const result = await api.listCards();
          cards = Array.isArray(result) ? result : [];
          status.textContent = cards.length ? '' : 'Cards loaded. Issue a card for an account below.';
          paintCards();
          paintIssueAccounts();
        } catch (error) {
          status.textContent = 'Card service is unavailable right now: ' + error.message;
          cardList.replaceChildren(h('div', { class: 'card empty' }, h('h4', {}, 'Cards could not be loaded'), h('p', {}, 'You can retry when the card service is available.'), h('button', { class: 'btn ghost small', type: 'button', onclick: refresh }, 'Retry')));
          toast(error.message, 'error');
        }
      }

      view.replaceChildren(
        h('section', { class: 'card' }, h('div', { class: 'row spread' }, h('h3', {}, 'Your cards'),
          h('button', { class: 'btn ghost small', type: 'button', onclick: refresh }, icon('pulse', 16), 'Refresh')), status, cardList),
        h('section', { class: 'card' }, h('h3', {}, 'Issue a card'), h('p', { class: 'muted', style: { marginBottom: '8px' } }, 'Cards display only their last four digits. Each account can have one card in this view.'), issueList));
      try { accounts = await Fraz.state.refresh(); } catch (_) { accounts = Fraz.state.accounts || []; }
      paintIssueAccounts();
      await refresh();
    },
  };
})();
