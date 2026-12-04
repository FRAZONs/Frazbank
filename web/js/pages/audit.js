/* AI audit (ADMIN): what the assistant did, which guardrail fired, and what it cost.
   Data comes from GET /ai/audit. The audit table never stores question text and user ids are shortened. */
(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, icon, date, toast, busy } = Fraz.ui;
  const api = Fraz.api;

  const FILTERS = [['', 'All'], ['answered', 'Answered'], ['blocked', 'Blocked'], ['refused', 'Refused'], ['not_found', 'Not found'], ['error', 'Errors']];
  const GROUP_BADGE = { answered: 'lime', blocked: 'red', refused: 'amber', not_found: 'violet', error: 'red', ingestion: '' };
  const OUTCOME_LABEL = {
    allowed: 'Answered', pii_masked: 'Answered, PII masked', blocked_prompt_injection: 'Injection blocked',
    refused_out_of_scope: 'Refused (scope)', cross_customer_access_denied: 'Refused (access)', not_found: 'Not found',
    ingestion_completed: 'Ingestion run', content_filtered: 'Content filtered', input_too_long: 'Input too long',
  };
  const num = (n) => Number(n || 0).toLocaleString('en-IN');

  function csvCell(v) {
    let s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function downloadCsv(records) {
    const cols = ['timestamp', 'user_id', 'correlation_id', 'template_name', 'template_version', 'deployment', 'guardrail_outcome',
      'prompt_tokens', 'completion_tokens', 'total_tokens', 'sources', 'masking_status', 'escalation'];
    const lines = [cols].concat(records.map((r) => cols.map((c) => (c === 'sources' ? (r.sources || []).join('; ') : r[c]))));
    const blob = new Blob([lines.map((l) => l.map(csvCell).join(',')).join('\n')], { type: 'text/csv' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'ai-audit-sample.csv' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('Correlation ID copied', 'success'); }
    catch (_) { toast('Copy is not available here. Select the ID instead.', 'info'); }
  }
  const tile = (label, value, sub, tone) => h('div', { class: 'tile ' + (tone || '') }, h('small', {}, label), h('b', {}, value), sub ? h('div', { class: 'sub' }, sub) : null);

  Fraz.pages.audit = {
    title: 'AI audit',
    async render(view) {
      let group = '';
      let timer = null;
      let lastRecords = [];
      const tiles = h('div', { class: 'tiles' });
      const tbody = h('tbody');
      const count = h('span', { class: 'muted' });
      const note = h('p', { class: 'ops-note' });
      const auto = h('input', { type: 'checkbox', id: 'autoRefresh' });
      const pills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Filter by outcome' });

      function paintPills() {
        pills.replaceChildren(...FILTERS.map(([value, label]) => h('button', { class: 'pill', type: 'button', 'aria-pressed': String(group === value),
          onclick: () => { group = value; paintPills(); load(); } }, label)));
      }

      async function load() {
        let data;
        try { data = await api.aiAudit(100, group || undefined); }
        catch (e) { tbody.replaceChildren(h('tr', {}, h('td', { colspan: 8, class: 'empty' }, e.message))); return; }
        const s = data.summary; lastRecords = data.records;
        const blockedShare = s.requests ? Math.round(((s.blocked + s.refused) / s.requests) * 100) : 0;
        tiles.replaceChildren(
          tile('AI requests', num(s.requests), num(s.model_calls) + ' reached the model'),
          tile('Answered', num(s.answered), s.requests ? Math.round((s.answered / s.requests) * 100) + '% of requests' : '', 'good'),
          tile('Blocked or refused', num(s.blocked + s.refused), blockedShare + '% stopped by guardrails', s.blocked ? 'warn' : ''),
          tile('Not found', num(s.not_found), 'safe answer, no guessing'),
          tile('PII masked', num(s.pii_masked), 'before the model call'),
          tile('Escalations', num(s.escalations), 'asked for a human'),
          tile('Tokens used', num(s.total_tokens), 'avg ' + num(Math.round(s.avg_prompt_tokens)) + ' in / ' + num(Math.round(s.avg_completion_tokens)) + ' out per model call'),
          tile('Est. cost / 1,000 questions', s.estimated_usd_per_1000 == null ? 'Not set' : '$' + s.estimated_usd_per_1000, s.estimated_usd_per_1000 == null ? 'add AZURE_CHAT_*_PRICE_PER_1M to .env' : 'approximate'));
        note.textContent = (s.cost_note || '') + ' Question text is never stored, and user IDs are shortened.';
        count.textContent = data.records.length + ' record' + (data.records.length === 1 ? '' : 's') + (group ? ' in this filter' : '') + ', newest first';
        tbody.replaceChildren(...(data.records.length ? data.records.map((r) => h('tr', {},
          h('td', {}, date(r.timestamp)),
          h('td', { class: 'mono' }, r.user_id),
          h('td', {}, h('span', { class: 'badge ' + (GROUP_BADGE[r.group] || '') }, OUTCOME_LABEL[r.guardrail_outcome] || r.guardrail_outcome)),
          h('td', {}, r.template_name + ' ', h('span', { class: 'muted' }, r.template_version)),
          h('td', { class: 'num', style: { textAlign: 'right' } }, num(r.prompt_tokens) + ' / ' + num(r.completion_tokens) + ' / ' + num(r.total_tokens)),
          h('td', { class: 'wrap' }, (r.sources || []).length ? r.sources.join(', ') : h('span', { class: 'muted' }, 'none')),
          h('td', {}, r.masking_status + (r.escalation === 'true' ? ' · escalated' : '')),
          h('td', {}, h('button', { class: 'cid mono', type: 'button', title: r.correlation_id + ' (click to copy)', onclick: () => copy(r.correlation_id) }, r.correlation_id))))
          : [h('tr', {}, h('td', { colspan: 8, class: 'empty' }, 'No AI requests recorded yet. Ask the assistant something, then refresh.'))]));
      }

      auto.addEventListener('change', () => {
        clearInterval(timer);
        if (auto.checked) timer = setInterval(load, 10000);
      });

      paintPills();
      view.append(
        h('section', { class: 'card' }, h('div', { class: 'row spread' }, h('div', {}, h('h3', { style: { marginBottom: '4px' } }, 'AI audit trail'),
          h('p', { class: 'ops-note' }, 'Every AI request is audited with its template version, token counts, retrieved sources and guardrail outcome.')),
          h('div', { class: 'row' },
            h('label', { class: 'toggle-row', for: 'autoRefresh' }, auto, 'Auto-refresh'),
            h('button', { class: 'btn ghost small', type: 'button', onclick: (e) => busy(e.currentTarget, load) }, 'Refresh'),
            h('button', { class: 'btn ghost small', type: 'button', onclick: () => lastRecords.length ? downloadCsv(lastRecords) : toast('Nothing to export yet', 'info') }, icon('upload', 16), 'Download CSV')))),
        tiles, note,
        h('section', { class: 'card' }, h('div', { class: 'row spread', style: { marginBottom: '12px' } }, pills, count),
          h('div', { class: 'table-wrap' }, h('table', { class: 'audit-table' },
            h('thead', {}, h('tr', {}, ['Time', 'User', 'Outcome', 'Template', 'Tokens in / out / total', 'Sources', 'Masking', 'Correlation ID']
              .map((t, i) => h('th', { style: i === 4 ? { textAlign: 'right' } : null }, t)))), tbody))));
      await load();
      return () => clearInterval(timer);
    },
  };
})();
