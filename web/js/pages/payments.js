/* Payments: verified recipients, an explicit review step and idempotent transfers. */
(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, money, toast, busy } = Fraz.ui;
  const api = Fraz.api;

  function paymentError(error, action) {
    if (error.status === 422 && /insufficient funds/i.test(error.message || '')) return 'Insufficient funds. Your account balance has not covered this transfer.';
    if (error.status === 422) return 'The transfer was rejected. Check the amount and account details.';
    if (error.status === 403) return 'You are not allowed to use that account. Choose one of your accounts and try again.';
    if (error.status === 404) return 'The recipient account was not found. Check the number and try again.';
    return error.message || 'Could not ' + action + '. Please try again.';
  }

  function accountLabel(account) {
    const kind = account.account_type === 'SAVINGS' ? 'Savings' : 'Current';
    return kind + ' · •••• ' + String(account.account_number || '').slice(-4);
  }

  function newRequestId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return api.newRequestId();
  }

  Fraz.pages.payments = {
    title: 'Payments',
    async render(view) {
      let accounts;
      try {
        accounts = await Fraz.state.refresh();
      } catch (error) {
        view.replaceChildren(h('section', { class: 'card empty' },
          h('h4', {}, 'Could not load your accounts'), h('p', {}, error.message || 'Please try again.')));
        return;
      }

      if (!accounts.length) {
        view.replaceChildren(h('section', { class: 'card empty' },
          h('h4', {}, 'Open an account before sending money'),
          h('p', {}, 'You need a source account to make a transfer.'),
          h('a', { class: 'btn primary', href: '#/accounts', style: { marginTop: '14px' } }, 'Go to accounts')));
        return;
      }

      const sourceSelect = h('select', { required: true, 'aria-label': 'Source account' },
        h('option', { value: '' }, 'Choose a source account'),
        accounts.map((account) => h('option', { value: account.id }, accountLabel(account) + ' · ' + money(account.balance))));
      const destinationMode = h('select', { 'aria-label': 'Recipient type' },
        h('option', { value: 'own' }, 'My Frazbank account'),
        h('option', { value: 'external' }, 'Another Frazbank account'));
      const ownDestination = h('select', { required: true, 'aria-label': 'Recipient account' });
      const accountNumber = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: '12', pattern: '[0-9]{12}', placeholder: '12-digit account number' });
      const amountInput = h('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', required: true, placeholder: '0.00' });
      const recipientFields = h('div', {});
      const formError = h('div', { class: 'err', role: 'alert', 'aria-live': 'polite' });
      const formButton = h('button', { class: 'btn primary', type: 'submit' }, 'Review transfer');
      const reviewPanel = h('section', { class: 'card', 'aria-live': 'polite' });
      const resultPanel = h('section', { class: 'card', 'aria-live': 'polite' });
      let pending = null;
      let lastSuccess = null;

      function setFormDisabled(disabled) {
        [sourceSelect, destinationMode, ownDestination, accountNumber, amountInput, formButton].forEach((control) => {
          control.disabled = disabled;
        });
      }

      function updateOwnOptions() {
        const sourceId = sourceSelect.value;
        const choices = accounts.filter((account) => account.id !== sourceId);
        ownDestination.replaceChildren(h('option', { value: '' }, 'Choose a recipient account'),
          ...choices.map((account) => h('option', { value: account.id }, accountLabel(account))));
        ownDestination.disabled = !choices.length;
      }

      function updateRecipientFields() {
        if (destinationMode.value === 'own') {
          updateOwnOptions();
          recipientFields.replaceChildren(h('div', { class: 'field' }, h('label', {}, 'Recipient'), ownDestination));
        } else {
          recipientFields.replaceChildren(h('div', { class: 'field' },
            h('label', {}, 'Recipient account number'), accountNumber,
            h('small', { class: 'muted' }, 'The account number is used only to look up and confirm the payee.')));
        }
      }

      function renderForm() {
        view.replaceChildren(
          h('section', { class: 'card' },
            h('h3', {}, 'Send money'),
            h('p', { class: 'muted', style: { marginBottom: '18px' } }, 'Choose an account, verify the recipient and review the transfer before it is sent.'),
            h('form', { onsubmit: async (event) => {
              event.preventDefault();
              formError.textContent = '';
              reviewPanel.replaceChildren();
              resultPanel.replaceChildren();
              lastSuccess = null;

              const source = accounts.find((account) => account.id === sourceSelect.value);
              const amount = Number(amountInput.value);
              if (!source) {
                formError.textContent = 'Choose a source account.';
                return;
              }
              if (!Number.isFinite(amount) || amount <= 0) {
                formError.textContent = 'Enter an amount greater than zero.';
                amountInput.focus();
                return;
              }
              if (amount > Number(source.balance)) {
                formError.textContent = 'Insufficient funds. The amount cannot exceed the available balance.';
                return;
              }

              let recipient;
              if (destinationMode.value === 'own') {
                recipient = accounts.find((account) => account.id === ownDestination.value);
                if (!recipient) {
                  formError.textContent = 'Choose a recipient account.';
                  return;
                }
                if (recipient.id === source.id) {
                  formError.textContent = 'Source and recipient accounts must be different.';
                  return;
                }
                recipient = {
                  id: recipient.id,
                  label: (recipient.account_type === 'SAVINGS' ? 'Savings' : 'Current') + ' account',
                  masked: '•••• ' + String(recipient.account_number || '').slice(-4),
                };
              } else {
                const number = accountNumber.value.trim();
                if (!/^\d{12}$/.test(number)) {
                  formError.textContent = 'Enter a valid 12-digit recipient account number.';
                  accountNumber.focus();
                  return;
                }
                formButton.textContent = 'Looking up recipient…';
                await busy(formButton, async () => {
                  try {
                    const match = await api.lookupAccount(number);
                    if (match.id === source.id) {
                      formError.textContent = 'Choose an account different from the source account.';
                      return;
                    }
                    const ownMatch = accounts.find((account) => account.id === match.id);
                    recipient = {
                      id: match.id,
                      label: (match.account_type === 'SAVINGS' ? 'Savings' : 'Current') + ' account',
                      masked: match.account_number_masked || '••••' + number.slice(-4),
                      own: ownMatch || null,
                    };
                    accountNumber.value = '';
                  } catch (error) {
                    formError.textContent = paymentError(error, 'look up the recipient');
                  }
                });
                formButton.textContent = 'Review transfer';
                if (!recipient) return;
              }

              pending = {
                source: { id: source.id, label: accountLabel(source), balance: source.balance },
                recipient,
                amount: amount.toFixed(2),
                requestId: newRequestId(),
                attempted: false,
              };
              setFormDisabled(true);
              renderReview();
            } },
            h('div', { class: 'grid g-2' },
              h('div', { class: 'field' }, h('label', {}, 'From account'), sourceSelect),
              h('div', { class: 'field' }, h('label', {}, 'Recipient type'), destinationMode)),
            recipientFields,
            h('div', { class: 'field', style: { maxWidth: '360px' } }, h('label', {}, 'Amount (INR)'), amountInput),
            formError, formButton)),
          reviewPanel, resultPanel);
        updateRecipientFields();
      }

      function renderReview(errorMessage, allowEdit) {
        if (!pending) {
          reviewPanel.replaceChildren();
          return;
        }
        if (allowEdit == null) allowEdit = true;
        const retryLabel = pending.attempted ? 'Retry with the same request ID' : 'Confirm transfer';
        const errorBox = h('div', { class: 'err', role: 'alert', 'aria-live': 'polite' }, errorMessage || '');
        const confirmButton = h('button', { class: 'btn primary', type: 'button' }, retryLabel);
        const cancelButton = allowEdit ? h('button', { class: 'btn ghost', type: 'button', onclick: () => {
          pending = null;
          setFormDisabled(false);
          reviewPanel.replaceChildren();
          resultPanel.replaceChildren();
        } }, 'Edit transfer') : null;
        confirmButton.addEventListener('click', async () => {
          pending.attempted = true;
          await busy(confirmButton, async () => {
            try {
              const result = await api.transfer(pending.source.id, pending.recipient.id, pending.amount, pending.requestId);
              accounts = await Fraz.state.refresh().catch(() => accounts);
              const freshSource = accounts.find((account) => account.id === pending.source.id);
              const freshRecipient = accounts.find((account) => account.id === pending.recipient.id);
              lastSuccess = {
                pending,
                result,
                fromBalance: result.from_balance != null ? result.from_balance : (freshSource ? freshSource.balance : null),
                toBalance: result.to_balance != null ? result.to_balance : (freshRecipient ? freshRecipient.balance : null),
              };
              toast('Transfer completed.', 'success');
              renderSuccess(false);
            } catch (error) {
              renderReview(paymentError(error, 'send the transfer') + ' Your request ID is unchanged; retrying will not create a second debit.', error.status >= 400 && error.status < 500);
            }
          });
        });
        reviewPanel.replaceChildren(
          h('h3', {}, 'Review transfer'),
          h('div', { class: 'list', style: { gap: '10px', marginBottom: '16px' } },
            h('div', { class: 'row spread' }, h('span', { class: 'muted' }, 'From'), h('b', {}, pending.source.label)),
            h('div', { class: 'row spread' }, h('span', { class: 'muted' }, 'To'), h('b', {}, pending.recipient.label + ' · ' + pending.recipient.masked)),
            h('div', { class: 'row spread' }, h('span', { class: 'muted' }, 'Amount'), h('b', {}, money(pending.amount)))),
          h('p', { class: 'muted', style: { fontSize: '.8rem', marginBottom: '12px', wordBreak: 'break-all' } }, 'Request ID: ' + pending.requestId),
          errorBox, h('div', { class: 'row' }, confirmButton, cancelButton));
      }

      function renderSuccess(isRetry, retryMessage) {
        if (!lastSuccess) return;
        const data = lastSuccess;
        const sourceBalance = data.fromBalance;
        const destinationBalance = data.toBalance;
        const status = isRetry && data.result.idempotent
          ? 'Confirmed: idempotent: true. No second debit was made.'
          : 'Transfer completed.';
        const retryError = h('div', { class: 'err', role: 'alert', 'aria-live': 'polite' }, retryMessage || '');
        const retryButton = h('button', { class: 'btn ghost', type: 'button', onclick: async (event) => {
          await busy(event.currentTarget, async () => {
            try {
              const result = await api.transfer(data.pending.source.id, data.pending.recipient.id, data.pending.amount, data.pending.requestId);
              data.result = result;
              accounts = await Fraz.state.refresh().catch(() => accounts);
              const freshSource = accounts.find((account) => account.id === data.pending.source.id);
              const freshRecipient = accounts.find((account) => account.id === data.pending.recipient.id);
              if (result.from_balance != null) data.fromBalance = result.from_balance;
              else if (freshSource) data.fromBalance = freshSource.balance;
              if (result.to_balance != null) data.toBalance = result.to_balance;
              else if (freshRecipient) data.toBalance = freshRecipient.balance;
              renderSuccess(true);
            } catch (error) {
              renderSuccess(isRetry, paymentError(error, 'retry the transfer') + ' The same request ID will be used if you retry again.');
            }
          });
        } }, 'Retry with the same request ID');
        const newTransferButton = h('button', { class: 'btn ghost', type: 'button', onclick: () => {
          pending = null;
          lastSuccess = null;
          amountInput.value = '';
          setFormDisabled(false);
          reviewPanel.replaceChildren();
          resultPanel.replaceChildren();
        } }, 'Start another transfer');
        reviewPanel.replaceChildren();
        resultPanel.replaceChildren(
          h('div', { class: 'row spread' }, h('h3', {}, 'Transfer result'), h('span', { class: 'badge lime' }, 'Completed')),
          h('p', { class: 'pos', style: { marginBottom: '14px' } }, status),
          h('div', { class: 'grid g-2' },
            h('div', { class: 'card' }, h('small', { class: 'muted' }, 'Source balance'), h('p', {}, sourceBalance == null ? '—' : money(sourceBalance))),
            h('div', { class: 'card' }, h('small', { class: 'muted' }, 'Recipient balance'), h('p', {}, destinationBalance == null ? '—' : money(destinationBalance)))),
          h('p', { class: 'muted', style: { marginTop: '14px', wordBreak: 'break-all' } }, 'Request ID: ' + data.pending.requestId),
          retryError, h('div', { class: 'row' }, retryButton, newTransferButton));
      }

      sourceSelect.addEventListener('change', updateOwnOptions);
      destinationMode.addEventListener('change', updateRecipientFields);
      renderForm();
    },
  };
})();
