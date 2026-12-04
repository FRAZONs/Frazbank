(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, toast } = Fraz.ui;
  const api = Fraz.api;

  Fraz.pages.settings = {
    title: 'Settings',
    async render(view) {
      let unsubscribe = null;
      const preference = api.preference();
      const modeLabel = h('span', { class: 'badge ' + (api.mode === 'live' ? 'lime' : 'amber') }, api.mode.toUpperCase());
      const saveStatus = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' });
      const mode = h('select', { 'aria-label': 'API mode' },
        h('option', { value: 'auto' }, 'Automatic — use API if reachable, otherwise demo'),
        h('option', { value: 'demo' }, 'Demo mode only'));
      mode.value = preference.mode === 'demo' ? 'demo' : 'auto';
      const base = h('input', { type: 'url', placeholder: 'https://api.example.test or http://localhost:8000', value: preference.base, autocomplete: 'url', 'aria-label': 'API base URL override' });
      const logBody = h('tbody');
      const clearStatus = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' });
      const confirmClear = h('div', { class: 'row', style: { marginTop: '12px' } });

      function paintLog(entries) {
        logBody.replaceChildren();
        if (!entries.length) {
          logBody.append(h('tr', {}, h('td', { colspan: '5', class: 'muted' }, 'No requests recorded in this page session.')));
          return;
        }
        entries.forEach((entry) => {
          logBody.append(h('tr', {},
            h('td', {}, entry.method),
            h('td', {}, entry.path),
            h('td', {}, h('span', { class: 'badge ' + (entry.status >= 400 || entry.status === 0 ? 'red' : 'lime') }, entry.status || 'ERR')),
            h('td', {}, entry.ms + ' ms · ' + entry.mode),
            h('td', {}, h('code', { style: { fontSize: '.75rem', overflowWrap: 'anywhere' } }, entry.correlationId || '—'))));
        });
      }

      function showClearConfirmation() {
        clearStatus.textContent = 'This removes Frazbank preferences, demo data, and the saved sign-in on this browser. It will not clear unrelated site data.';
        confirmClear.replaceChildren(
          h('button', { class: 'btn danger', type: 'button', onclick: () => {
            try {
              api.mockReset();
              [window.localStorage, window.sessionStorage].forEach((storage) => {
                const keys = [];
                for (let i = 0; i < storage.length; i += 1) {
                  const key = storage.key(i);
                  if (key && key.startsWith('fraz.')) keys.push(key);
                }
                keys.forEach((key) => storage.removeItem(key));
              });
              clearStatus.textContent = 'Frazbank browser data cleared. Reloading…';
              window.setTimeout(() => location.reload(), 250);
            } catch (error) {
              clearStatus.textContent = 'Could not clear browser data: ' + error.message;
            }
          } }, 'Confirm clear'),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => { clearStatus.textContent = ''; confirmClear.replaceChildren(); } }, 'Cancel'));
      }

      const logCard = h('section', { class: 'card' },
        h('div', { class: 'row spread' }, h('div', {}, h('h3', {}, 'Network log'), h('p', { class: 'muted' }, 'Recent API requests and their X-Correlation-ID values.')),
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => paintLog(api.netLog()) }, 'Refresh')),
        h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Method'), h('th', {}, 'Path'), h('th', {}, 'Status'), h('th', {}, 'Time'), h('th', {}, 'Correlation ID'))), logBody)));

      const settingsCard = h('section', { class: 'card' },
        h('h3', {}, 'API connection'),
        h('div', { class: 'row spread', style: { marginBottom: '16px' } }, h('span', { class: 'muted' }, 'Current connection'), modeLabel),
        h('div', { class: 'field' }, h('label', { for: 'api-mode' }, 'API mode'), mode,
          h('small', {}, 'Automatic mode uses a reachable API; if none is available, the app falls back to its browser demo.')),
        h('div', { class: 'field' }, h('label', { for: 'api-base' }, 'API base URL override'), base,
          h('small', {}, 'Leave blank to use the default gateway URL. Changes apply after reload.')),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => {
          const cleanBase = base.value.trim().replace(/\/+$/, '');
          if (cleanBase && !/^https?:\/\/[^/]+(?::\d+)?(?:\/[^?#]*)?$/i.test(cleanBase)) {
            saveStatus.textContent = 'Enter a valid HTTP(S) base URL, or leave it blank.';
            base.setAttribute('aria-invalid', 'true');
            return;
          }
          base.removeAttribute('aria-invalid');
          api.setPreference(mode.value, cleanBase);
          saveStatus.textContent = 'Saved. Reload the app to apply the new API connection settings.';
          toast('API preferences saved.', 'success');
        } }, 'Save API settings'), h('button', { class: 'btn ghost', type: 'button', onclick: () => location.reload() }, 'Reload app')),
        saveStatus);
      const clearCard = h('section', { class: 'card' }, h('h3', {}, 'Local browser data'),
        h('p', { class: 'muted' }, 'Clear this app’s saved demo data, preferences, and browser sign-in.'),
        h('div', { class: 'row', style: { marginTop: '14px' } }, h('button', { class: 'btn danger', type: 'button', onclick: showClearConfirmation }, 'Clear local data')),
        clearStatus, confirmClear);

      view.replaceChildren(settingsCard, logCard, clearCard);
      paintLog(api.netLog());
      unsubscribe = api.onLog(paintLog);
      return () => { if (unsubscribe) unsubscribe(); };
    },
  };
})();
