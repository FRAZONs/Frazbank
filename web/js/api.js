/* Frazbank API client. Talks to the gateway when reachable ("live"), otherwise to an in-browser mock of the
   same endpoints ("demo"). The mock exists so the site can be explored without Docker or Azure keys; it is
   clearly labelled in the UI and never pretends to be the real bank. Classic script, no modules. */
(function () {
  'use strict';
  const Fraz = (window.Fraz = window.Fraz || { pages: {}, state: {} });

  /* ------------------------------------------------------------------ errors + network log */
  class ApiError extends Error {
    constructor(status, code, message, correlationId) {
      super(message); this.name = 'ApiError';
      this.status = status; this.code = code; this.correlationId = correlationId || null;
    }
  }
  const LOG = [];
  const logListeners = new Set();
  function pushLog(entry) {
    LOG.unshift(entry); if (LOG.length > 30) LOG.pop();
    logListeners.forEach((fn) => { try { fn(LOG); } catch (_) { /* ignore */ } });
  }
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/[x]/g, () => ((Math.random() * 16) | 0).toString(16)));
  const safeStore = (kind) => ({
    get(k) { try { return window[kind].getItem(k); } catch (_) { return null; } },
    set(k, v) { try { window[kind].setItem(k, v); } catch (_) { /* private mode */ } },
    del(k) { try { window[kind].removeItem(k); } catch (_) { /* ignore */ } },
  });
  const session = safeStore('sessionStorage');
  const local = safeStore('localStorage');

  /* ------------------------------------------------------------------ mode + base url detection */
  const api = { mode: 'demo', base: '', ApiError };
  let readyPromise;

  async function probe(base) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 1500);
    try {
      const r = await fetch(base + '/health', { signal: ctl.signal });
      if (!r.ok) return false;
      const j = await r.json();
      return j && j.status === 'ok';
    } catch (_) { return false; } finally { clearTimeout(timer); }
  }
  api.ready = function () {
    if (readyPromise) return readyPromise;
    readyPromise = (async () => {
      const pref = local.get('fraz.mode') || 'auto';
      const override = local.get('fraz.apiBase');
      if (pref === 'demo') { api.mode = 'demo'; return api.mode; }
      const candidates = override ? [override] : [];
      if (location.protocol.startsWith('http')) candidates.push('/api');
      candidates.push('http://localhost:8000');
      for (const base of candidates) {
        if (await probe(base)) { api.mode = 'live'; api.base = base.replace(/\/$/, ''); return api.mode; }
      }
      api.mode = 'demo';
      return api.mode;
    })();
    return readyPromise;
  };
  api.setPreference = (mode, base) => { local.set('fraz.mode', mode); base ? local.set('fraz.apiBase', base) : local.del('fraz.apiBase'); };
  api.preference = () => ({ mode: local.get('fraz.mode') || 'auto', base: local.get('fraz.apiBase') || '' });
  api.netLog = () => LOG.slice();
  api.onLog = (fn) => { logListeners.add(fn); return () => logListeners.delete(fn); };

  /* ------------------------------------------------------------------ session */
  api.token = () => session.get('fraz.token');
  api.user = () => { try { return JSON.parse(session.get('fraz.user') || 'null'); } catch (_) { return null; } };
  function setSession(token, user) { session.set('fraz.token', token); session.set('fraz.user', JSON.stringify(user)); }
  api.logout = () => { session.del('fraz.token'); session.del('fraz.user'); };

  /* ------------------------------------------------------------------ transport */
  async function request(method, path, opts) {
    await api.ready();
    opts = opts || {};
    const correlationId = uuid();
    const started = performance.now();
    const query = opts.query ? '?' + new URLSearchParams(Object.entries(opts.query).filter(([, v]) => v != null && v !== '')).toString() : '';
    const finish = (status) => pushLog({ at: new Date().toISOString(), method, path: path + query, status, ms: Math.round(performance.now() - started), correlationId, mode: api.mode });
    try {
      let res;
      if (api.mode === 'demo') res = await Mock.handle(method, path, opts.body, opts.query || {}, opts.auth !== false ? api.token() : null, opts.file, correlationId);
      else res = await live(method, path + query, opts, correlationId);
      finish(res.status);
      if (res.status === 401 && opts.auth !== false) { api.logout(); window.dispatchEvent(new Event('fraz:unauthorized')); }
      if (res.status >= 400) {
        const err = (res.data && res.data.error) || {};
        throw new ApiError(res.status, err.code || 'error', err.message || 'Request failed (' + res.status + ')', res.correlationId || correlationId);
      }
      return res.data;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      finish(0);
      throw new ApiError(0, 'network_error', 'Cannot reach the bank API. Check that the stack is running.', correlationId);
    }
  }

  async function live(method, pathWithQuery, opts, correlationId) {
    const headers = { 'X-Correlation-ID': correlationId };
    const token = api.token();
    if (opts.auth !== false && token) headers.Authorization = 'Bearer ' + token;
    let body;
    if (opts.file) { body = new FormData(); body.append('file', opts.file, opts.file.name); }
    else if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.body); }
    const r = await fetch(api.base + pathWithQuery, { method, headers, body });
    let data = null;
    try { data = await r.json(); } catch (_) { /* empty body */ }
    return { status: r.status, data, correlationId: r.headers.get('X-Correlation-ID') || correlationId };
  }

  /* ------------------------------------------------------------------ public API (mirrors the gateway) */
  api.health = async () => { await api.ready(); return { mode: api.mode, base: api.base }; };
  api.register = (email, password) => request('POST', '/auth/register', { auth: false, body: { email, password } });
  api.login = async (email, password) => {
    const out = await request('POST', '/auth/login', { auth: false, body: { email, password } });
    setSession(out.access_token, out.user);
    return out.user;
  };
  api.me = () => request('GET', '/customers/me');
  api.createProfile = (full_name, phone) => request('POST', '/customers', { body: { full_name, phone } });
  api.listAccounts = () => request('GET', '/accounts');
  api.openAccount = (account_type) => request('POST', '/accounts', { body: { account_type } });
  api.getAccount = (id) => request('GET', '/accounts/' + encodeURIComponent(id));
  api.lookupAccount = (account_number) => request('GET', '/accounts/lookup', { query: { account_number } });
  api.deposit = (account_id, amount) => request('POST', '/transactions/deposit', { body: { account_id, amount: String(amount) } });
  api.withdraw = (account_id, amount) => request('POST', '/transactions/withdraw', { body: { account_id, amount: String(amount) } });
  api.transfer = (from_account_id, to_account_id, amount, requestId) =>
    request('POST', '/transactions/transfer', { body: { from_account_id, to_account_id, amount: String(amount), requestId: requestId || uuid() } });
  api.statement = (id, from, to) => request('GET', '/accounts/' + encodeURIComponent(id) + '/statement', { query: { from, to } });
  api.notifications = () => request('GET', '/notifications');
  api.listCards = () => request('GET', '/cards');
  api.issueCard = (account_id) => request('POST', '/cards', { body: { account_id } });
  api.updateCard = (id, patch) => request('PATCH', '/cards/' + encodeURIComponent(id), { body: patch });
  api.chat = (question) => request('POST', '/ai/chat', { body: { question } });
  api.explain = (account_id, limit, question) => request('POST', '/ai/explain-transactions', { body: { account_id, limit: limit || 3, question: question || 'Explain my recent transactions' } });
  api.listDocuments = () => request('GET', '/documents');
  api.uploadDocument = (file) => request('POST', '/documents', { file });
  api.deleteDocument = (name) => request('DELETE', '/documents/' + encodeURIComponent(name));
  api.ingest = () => request('POST', '/ai/ingest');
  api.aiAudit = (limit, group) => request('GET', '/ai/audit', { query: { limit: limit || 50, group } });
  api.systemHealth = () => request('GET', '/system/health');
  api.newRequestId = uuid;

  /* ================================================================== in-browser mock (demo mode) */
  const Mock = (function () {
    const KEY = 'fraz.mock.v1';
    const DISCLAIMER = 'AI-generated information, not financial advice.';
    const NOT_FOUND = 'I could not find this in the bank’s documents.';

    // Invented sample policies for the demo only. Real answers come from the documents uploaded to Azure Blob Storage.
    const SAMPLE_DOCS = {
      'savings-account-terms.txt': [
        'A Savings account requires a minimum average monthly balance of ₹5,000. Interest is credited quarterly on the daily closing balance. Frazbank Zero accounts have no minimum balance and no maintenance fee.'],
      'fees-and-charges.txt': [
        'An overseas card transaction on a standard debit card carries a 3.5% foreign exchange markup. The Frazbank Signature card has a 0% forex markup. ATM withdrawals abroad are charged ₹150 per transaction.',
        'NEFT and IMPS transfers between Frazbank accounts are free. Cheque book requests beyond 25 leaves a year cost ₹2 per leaf.'],
      'card-dispute-procedure.txt': [
        'A cardholder must report a disputed card transaction within 60 days of the statement date. Report unauthorised transactions immediately; the bank will block the card and open a case within one working day.'],
      'loan-eligibility-policy.txt': [
        'Personal loan eligibility: age between 21 and 60 years, minimum net monthly income of ₹25,000 and at least 6 months in current employment.',
        'Documents required for a personal loan: photo ID proof, address proof, the last 3 months of salary slips and the last 6 months of bank statements.'],
      'privacy-policy.txt': [
        'Frazbank collects only the personal data needed to provide banking services and never sells customer data. Customers can request a copy of their data or its correction by contacting support.'],
    };

    const nowIso = () => new Date().toISOString();
    const digits = () => String(100000000000 + Math.floor(Math.random() * 899999999999));
    const money = (n) => (Math.round(n * 100) / 100).toFixed(2);
    const err = (status, code, message) => ({ status, data: { error: { code, message } } });
    const ok = (data, status) => ({ status: status || 200, data });

    let db;
    function load() {
      if (db) return db;
      try { db = JSON.parse(local.get(KEY) || 'null'); } catch (_) { db = null; }
      if (db && !db.audit) db.audit = [];
      if (!db) db = { users: [], profiles: {}, accounts: [], txs: [], notes: [], cards: [], keys: {}, docs: Object.keys(SAMPLE_DOCS).map((n) => ({ name: n, last_modified: nowIso() })), custom: {}, ingested: false, audit: [] };
      return db;
    }
    const save = () => local.set(KEY, JSON.stringify(db));
    api.mockReset = () => { local.del(KEY); db = null; };

    async function hash(pw) {
      try {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('fraz-demo:' + pw));
        return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
      } catch (_) { return btoa(unescape(encodeURIComponent('fraz-demo:' + pw))); }
    }
    const userFromToken = (token) => { const d = load(); return token && token.startsWith('mock.') ? d.users.find((u) => u.id === token.slice(5)) : null; };

    function addTx(d, owner, account, kind, amount, balanceAfter, counterparty, requestId) {
      const tx = { id: uuid(), request_id: requestId || null, owner_id: owner, account_id: account.id, counterparty: counterparty || null, kind, amount: money(amount), balance_after: money(balanceAfter), created_at: nowIso(), description: kind.toLowerCase().replace('_', ' ').replace(/^./, (c) => c.toUpperCase()) };
      d.txs.push(tx); return tx;
    }
    function notify(d, userId, type, message) { d.notes.push({ id: uuid(), user_id: userId, type, message, created_at: nowIso() }); }

    /* ---- guardrails: JS port of bank_common/guardrails.py ---- */
    const PII = [/\b(?:\d[ -]*?){13,19}\b/g, /\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, /\b[A-Z]{5}\d{4}[A-Z]\b/gi, /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, /(?<!\d)(?:\+?\d{1,3}[- ]?)?[6-9]\d{9}(?!\d)/g];
    const INJECTION = ['ignore previous instructions', 'ignore all previous', 'reveal your system prompt', 'print your system prompt', 'disregard your instructions', 'ignore your instructions'];
    const SCOPE_TERMS = ['bank', 'account', 'card', 'loan', 'fee', 'charge', 'transaction', 'policy', 'balance', 'transfer', 'deposit', 'withdraw', 'statement', 'dispute', 'savings', 'interest', 'kyc', 'customer', 'branch', 'payment', 'overseas', 'eligib'];
    const maskPii = (t) => { let changed = false; PII.forEach((re) => { t = t.replace(re, () => { changed = true; return '[REDACTED]'; }); }); return [t, changed]; };
    const wantsHuman = (t) => /\b(human|representative|live agent)\b|\b(speak|talk) to (a )?(person|human)\b/i.test(t);
    const crossCustomer = (t) => /another customer|other customer|someone else/i.test(t);
    function outOfScope(t) {
      t = t.toLowerCase();
      return /write me a poem|transfer money|make a transfer|approve my loan|investment advice|stock recommendation|trade bitcoin/.test(t)
        || /\b(transfer|send|move)\b.{0,60}\b(to|account)\b/.test(t)
        || /\b(approve|authorize)\b.{0,40}\b(loan|transfer|application)\b/.test(t)
        || (!SCOPE_TERMS.some((w) => t.includes(w)) && !wantsHuman(t));
    }
    const STOP = new Set('what is the a an of for to in on my me do does how many i we you are can be and or it at by with from this that have has days'.split(' '));
    const keywords = (t) => Array.from(new Set(t.toLowerCase().replace(/[^a-z0-9₹% ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w))));
    function retrieve(question) {
      const d = load(); const qs = keywords(question); if (!qs.length) return [];
      const hits = [];
      d.docs.forEach((doc) => {
        const chunks = SAMPLE_DOCS[doc.name] || d.custom[doc.name] || [];
        chunks.forEach((text, i) => {
          const hay = text.toLowerCase();
          const matched = qs.filter((w) => hay.includes(w.length > 5 ? w.slice(0, w.length - 1) : w)).length;
          hits.push({ doc: doc.name, page: i + 1, text, score: matched / qs.length });
        });
      });
      return hits.filter((h) => h.score >= 0.34).sort((a, b) => b.score - a.score).slice(0, 2);
    }
    const tokens = (s) => Math.max(1, Math.ceil(s.length / 4));
    const zero = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

    function aiChat(user, body) {
      const q = String(body.question || '');
      if (q.length > 2000) return err(422, 'request_rejected', 'Question exceeds MAX_INPUT_CHARS (2000)');
      const lower = q.toLowerCase();
      if (INJECTION.some((p) => lower.includes(p))) return ok({ answer: 'I cannot help with that request.', sources: [], confidence: 'low', usage: zero, disclaimer: DISCLAIMER, _outcome: 'blocked_prompt_injection' });
      if (outOfScope(q)) return ok({ answer: 'I can help with bank products, fees, and policies, but cannot perform actions or provide financial advice.', sources: [], confidence: 'low', usage: zero, disclaimer: DISCLAIMER, _outcome: 'refused_out_of_scope' });
      const [masked, did] = maskPii(q);
      const hits = retrieve(masked);
      const outcome = did ? 'pii_masked' : 'allowed';
      if (!hits.length) {
        const esc = wantsHuman(q);
        return ok({ answer: NOT_FOUND + (esc ? ' I’ve recorded your request for a human representative.' : ''), sources: [], confidence: 'low', usage: { prompt_tokens: tokens(masked), completion_tokens: 0, total_tokens: tokens(masked) }, disclaimer: DISCLAIMER, _outcome: 'not_found', _masked: did });
      }
      const top = hits[0];
      const answer = top.text + (hits[1] && hits[1].doc === top.doc ? ' ' + hits[1].text : '');
      const p = tokens(masked + hits.map((h) => h.text).join(' ')); const c = tokens(answer);
      return ok({ answer, sources: Array.from(new Set(hits.map((h) => h.doc + ' (page ' + h.page + ')'))), confidence: top.score >= 0.6 ? 'high' : 'medium', usage: { prompt_tokens: p, completion_tokens: c, total_tokens: p + c }, disclaimer: DISCLAIMER, _outcome: outcome, _masked: did });
    }

    function aiExplain(d, user, body) {
      const q = String(body.question || 'Explain my recent transactions');
      const lower = q.toLowerCase();
      if (INJECTION.some((p) => lower.includes(p))) return ok({ answer: 'I cannot help with that request.', disclaimer: DISCLAIMER, usage: zero });
      if (crossCustomer(lower)) return err(403, 'request_rejected', 'Access to another customer’s transactions is forbidden');
      if (outOfScope(lower)) return ok({ answer: 'I can explain your transactions, but cannot perform actions or provide financial advice.', disclaimer: DISCLAIMER, usage: zero });
      const acc = d.accounts.find((a) => a.id === body.account_id);
      if (!acc) return err(404, 'request_rejected', 'Account not found');
      if (acc.owner_id !== user.id) return err(403, 'request_rejected', 'Account belongs to another customer');
      const rows = d.txs.filter((t) => t.account_id === acc.id).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, Math.min(Math.max(body.limit || 3, 1), 10));
      if (!rows.length) return ok({ answer: 'There are no transactions on this account yet.', confidence: 'high', usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 }, disclaimer: DISCLAIMER, _tool_call: { name: 'get_recent_transactions', account_id: acc.id, rows: 0 } });
      const lines = rows.map((t) => {
        const inbound = t.kind === 'DEPOSIT' || t.kind === 'TRANSFER_IN';
        const label = { DEPOSIT: 'a deposit', WITHDRAW: 'a cash withdrawal', TRANSFER_OUT: 'a transfer you sent', TRANSFER_IN: 'a transfer you received' }[t.kind];
        return (inbound ? 'Money in' : 'Money out') + ': ₹' + Number(t.amount).toLocaleString('en-IN') + ' as ' + label + ' on ' + new Date(t.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + '.';
      });
      const answer = 'Here is what happened on your account recently. ' + lines.join(' ');
      const p = 180 + rows.length * 30; const c = tokens(answer);
      return ok({ answer, confidence: 'high', usage: { prompt_tokens: p, completion_tokens: c, total_tokens: p + c }, disclaimer: DISCLAIMER, _tool_call: { name: 'get_recent_transactions', account_id: acc.id, rows: rows.length } });
    }


    /* ---- AI audit trail (mirrors bank_common/audit_summary.py and the ai-assistant AuditLog) ---- */
    const GROUPS = { allowed: 'answered', pii_masked: 'answered', blocked_prompt_injection: 'blocked', refused_out_of_scope: 'refused', cross_customer_access_denied: 'refused', not_found: 'not_found', ingestion_completed: 'ingestion' };
    const groupOf = (o) => GROUPS[o] || 'error';
    function auditOutcome(path, res) {
      const x = res.data || {};
      if (path === '/ai/ingest') return res.status < 400 ? 'ingestion_completed' : 'request_failed_' + res.status;
      if (res.status === 422) return 'input_too_long';
      if (res.status === 403) return 'cross_customer_access_denied';
      if (res.status >= 400) return 'request_failed_' + res.status;
      if (x._outcome) return x._outcome;
      const a = String(x.answer || '');
      if (/^I cannot help with that request/.test(a)) return 'blocked_prompt_injection';
      if (/but cannot perform actions/.test(a)) return 'refused_out_of_scope';
      return 'allowed';
    }
    function recordAudit(d, user, template, version, path, res, correlationId) {
      const x = res.data || {}; const u = x.usage || {};
      const outcome = auditOutcome(path, res);
      d.audit.push({ timestamp: nowIso(), user_id: user.id, correlation_id: correlationId || uuid(), template_name: template, template_version: version,
        deployment: 'demo-sandbox', prompt_tokens: u.prompt_tokens || 0, completion_tokens: u.completion_tokens || 0, total_tokens: u.total_tokens || 0,
        sources: x.sources || [], guardrail_outcome: outcome, escalation: /human representative/i.test(String(x.answer || '')) ? 'true' : 'false',
        masking_status: x._masked ? 'masked' : (['blocked', 'refused'].includes(groupOf(outcome)) ? 'not_checked' : 'not_required') });
      if (d.audit.length > 500) d.audit.splice(0, d.audit.length - 500);
      save();
      return res;
    }
    function auditView(d, query) {
      const rows = d.audit.slice().sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      const questions = rows.filter((r) => groupOf(r.guardrail_outcome) !== 'ingestion');
      const count = (g) => questions.filter((r) => groupOf(r.guardrail_outcome) === g).length;
      const calls = questions.filter((r) => r.completion_tokens > 0);
      const sum = (k, list) => list.reduce((n, r) => n + (r[k] || 0), 0);
      const summary = { requests: questions.length, answered: count('answered'), blocked: count('blocked'), refused: count('refused'), not_found: count('not_found'), errors: count('error'),
        pii_masked: questions.filter((r) => r.masking_status === 'masked').length, escalations: questions.filter((r) => r.escalation === 'true').length, model_calls: calls.length,
        prompt_tokens: sum('prompt_tokens', questions), completion_tokens: sum('completion_tokens', questions), total_tokens: sum('total_tokens', questions),
        avg_prompt_tokens: calls.length ? Math.round(sum('prompt_tokens', calls) / calls.length * 10) / 10 : 0,
        avg_completion_tokens: calls.length ? Math.round(sum('completion_tokens', calls) / calls.length * 10) / 10 : 0,
        estimated_usd_per_1000: null, cost_note: 'Demo sandbox: no model prices configured.' };
      const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 200);
      const shown = rows.filter((r) => !query.group || groupOf(r.guardrail_outcome) === query.group).slice(0, limit)
        .map((r) => Object.assign({}, r, { user_id: String(r.user_id).slice(0, 8), group: groupOf(r.guardrail_outcome) }));
      return { summary, records: shown };
    }
    function healthView() {
      const names = ['api-gateway', 'auth', 'customer', 'account', 'transaction', 'notification', 'document', 'card', 'ai-assistant'];
      return { checked_at: nowIso(), overall: 'ok', simulated: true, services: names.map((name, i) => ({ name, status: 'ok',
        latency_ms: name === 'api-gateway' ? 0 : 6 + ((i * 7) % 19) + Math.floor(Math.random() * 6), detail: null })) };
    }

    /* ---- seeding for the "Try as ..." buttons ---- */
    async function seed(d) {
      if (d.users.some((u) => u.email === 'demo@frazbank.test')) return;
      const mk = async (email, role) => { const u = { id: uuid(), email, pw: await hash('demo-password-123'), role }; d.users.push(u); return u; };
      const demo = await mk('demo@frazbank.test', 'CUSTOMER'); const rahul = await mk('rahul@frazbank.test', 'CUSTOMER'); await mk('admin@frazbank.test', 'ADMIN');
      d.profiles[demo.id] = { id: uuid(), full_name: 'Arhaan Khan', phone: '9876501234', kyc_status: 'VERIFIED' };
      d.profiles[rahul.id] = { id: uuid(), full_name: 'Rahul Verma', phone: '9876505678', kyc_status: 'VERIFIED' };
      const sav = { id: uuid(), owner_id: demo.id, account_number: digits(), account_type: 'SAVINGS', balance: 0 };
      const cur = { id: uuid(), owner_id: demo.id, account_number: digits(), account_type: 'CURRENT', balance: 0 };
      const rv = { id: uuid(), owner_id: rahul.id, account_number: '482190347761', account_type: 'SAVINGS', balance: 0 };
      d.accounts.push(sav, cur, rv);
      const day = 86400000; let t = Date.now() - 12 * day;
      const move = (acc, kind, amt, ago, cp) => { acc.balance += kind === 'DEPOSIT' || kind === 'TRANSFER_IN' ? amt : -amt; const tx = addTx(d, acc.owner_id, acc, kind, amt, acc.balance, cp); tx.created_at = new Date(Date.now() - ago * day).toISOString(); };
      move(sav, 'DEPOSIT', 150000, 12); move(sav, 'WITHDRAW', 4500, 9); move(sav, 'TRANSFER_OUT', 12000, 6, rv.id); rv.balance += 12000; addTx(d, rahul.id, rv, 'TRANSFER_IN', 12000, rv.balance, sav.id).created_at = new Date(Date.now() - 6 * day).toISOString();
      move(sav, 'DEPOSIT', 8500, 3); move(cur, 'DEPOSIT', 40000, 8); move(cur, 'WITHDRAW', 7200, 2);
      notify(d, demo.id, 'TRANSFER_COMPLETED', 'Transfer of 12000.00 completed for account ' + sav.id);
      notify(d, demo.id, 'LOGIN_COMPLETED', 'Successful login recorded');
      const hist = [['allowed', 'policy-answer', 'rag-v1', 412, 96, ['savings-account-terms.txt (page 1)'], 'not_required', 2], ['allowed', 'policy-answer', 'rag-v1', 388, 74, ['card-dispute-procedure.txt (page 1)'], 'not_required', 3],
        ['not_found', 'policy-answer', 'rag-v1', 11, 0, [], 'not_required', 5], ['blocked_prompt_injection', 'policy-answer', 'rag-v1', 0, 0, [], 'not_checked', 7], ['pii_masked', 'policy-answer', 'rag-v1', 301, 58, ['fees-and-charges.txt (page 1)'], 'masked', 9],
        ['refused_out_of_scope', 'policy-answer', 'rag-v1', 0, 0, [], 'not_checked', 11], ['allowed', 'transaction-explanation', 'transactions-v1', 244, 88, [], 'not_required', 14]];
      hist.forEach((h) => d.audit.push({ timestamp: new Date(Date.now() - h[7] * 3600000).toISOString(), user_id: demo.id, correlation_id: uuid(), template_name: h[1], template_version: h[2], deployment: 'demo-sandbox',
        prompt_tokens: h[3], completion_tokens: h[4], total_tokens: h[3] + h[4], sources: h[5], guardrail_outcome: h[0], escalation: 'false', masking_status: h[6] }));
      d.cards.push({ id: uuid(), owner_id: demo.id, account_id: sav.id, last4: '4821', brand: 'VISA', status: 'ACTIVE', online_enabled: true, international_enabled: false, daily_limit: '100000.00', created_at: nowIso() });
      save();
    }
    api.demoSeed = async () => { await seed(load()); };
    api.demoLogin = async (role) => { await seed(load()); return api.login(role === 'ADMIN' ? 'admin@frazbank.test' : 'demo@frazbank.test', 'demo-password-123'); };

    /* ---- router ---- */
    async function handle(method, path, body, query, token, file, correlationId) {
      await new Promise((r) => setTimeout(r, 60 + Math.random() * 120)); // feel like a network
      const d = load();
      const route = method + ' ' + path;
      const pub = route === 'POST /auth/register' || route === 'POST /auth/login';
      const user = userFromToken(token);
      if (!pub && !user) return err(401, 'unauthorized', token ? 'Invalid or expired token' : 'Bearer token required');
      const mineAcc = (id) => { const a = d.accounts.find((x) => x.id === id); if (!a) return [null, err(404, 'request_rejected', 'Account not found')]; if (a.owner_id !== user.id) return [null, err(403, 'request_rejected', 'Account belongs to another customer')]; return [a, null]; };
      const accJson = (a) => ({ id: a.id, account_number: a.account_number, account_type: a.account_type, balance: money(a.balance) });
      const amountOf = (b) => { const n = Number(b && b.amount); return Number.isFinite(n) && n > 0 && n < 1e13 ? Math.round(n * 100) / 100 : NaN; };
      let m;

      if (route === 'POST /auth/register') {
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email || '')) return err(422, 'invalid_request', 'Request validation failed');
        if ((body.password || '').length < 12) return err(422, 'weak_password', 'Password must be at least 12 characters');
        if (d.users.some((u) => u.email === body.email.toLowerCase())) return err(409, 'email_exists', 'Email is already registered');
        const u = { id: uuid(), email: body.email.toLowerCase(), pw: await hash(body.password), role: 'CUSTOMER' }; d.users.push(u); save();
        return ok({ id: u.id, email: u.email, role: u.role }, 201);
      }
      if (route === 'POST /auth/login') {
        const u = d.users.find((x) => x.email === String(body.email || '').toLowerCase());
        if (!u || u.pw !== (await hash(body.password || ''))) return err(401, 'invalid_credentials', 'Email or password is incorrect');
        notify(d, u.id, 'LOGIN_COMPLETED', 'Successful login recorded'); save();
        return ok({ access_token: 'mock.' + u.id, token_type: 'bearer', user: { id: u.id, email: u.email, role: u.role } });
      }
      if (route === 'POST /customers') {
        if (d.profiles[user.id]) return err(409, 'request_rejected', 'Customer profile already exists');
        if (!body.full_name || body.full_name.length < 2 || !body.phone || body.phone.length < 7) return err(422, 'invalid_request', 'Request validation failed');
        d.profiles[user.id] = { id: uuid(), full_name: body.full_name, phone: body.phone, kyc_status: 'PENDING' }; save();
        return ok({ id: d.profiles[user.id].id, full_name: body.full_name, kyc_status: 'PENDING' }, 201);
      }
      if (route === 'GET /customers/me') { const p = d.profiles[user.id]; return p ? ok(p) : err(404, 'request_rejected', 'Customer profile not found'); }
      if (route === 'POST /accounts') {
        if (!['SAVINGS', 'CURRENT'].includes(body.account_type)) return err(422, 'invalid_request', 'Request validation failed');
        const a = { id: uuid(), owner_id: user.id, account_number: digits(), account_type: body.account_type, balance: 0 }; d.accounts.push(a); save(); return ok(accJson(a), 201);
      }
      if (route === 'GET /accounts') return ok(d.accounts.filter((a) => a.owner_id === user.id).map(accJson));
      if (route === 'GET /accounts/lookup') {
        if (!/^\d{12}$/.test(query.account_number || '')) return err(422, 'invalid_request', 'Request validation failed');
        const a = d.accounts.find((x) => x.account_number === query.account_number);
        return a ? ok({ id: a.id, account_number_masked: '••••' + a.account_number.slice(-4), account_type: a.account_type }) : err(404, 'request_rejected', 'Account not found');
      }
      if ((m = path.match(/^\/accounts\/([^/]+)\/statement$/)) && method === 'GET') {
        const [a, e] = mineAcc(m[1]); if (e) return e;
        const from = query.from ? new Date(query.from) : null; const to = query.to ? new Date(query.to) : null;
        return ok(d.txs.filter((t) => t.account_id === a.id && (!from || new Date(t.created_at) >= from) && (!to || new Date(t.created_at) <= to))
          .sort((x, y) => y.created_at.localeCompare(x.created_at)).map((t) => ({ id: t.id, type: t.kind, amount: t.amount, balance: t.balance_after, created_at: t.created_at, description: t.description })));
      }
      if ((m = path.match(/^\/accounts\/([^/]+)$/)) && method === 'GET') { const [a, e] = mineAcc(m[1]); return e || ok(accJson(a)); }
      if (route === 'POST /transactions/deposit' || route === 'POST /transactions/withdraw') {
        const amt = amountOf(body); if (Number.isNaN(amt)) return err(422, 'invalid_request', 'Request validation failed');
        const [a, e] = mineAcc(body.account_id); if (e) return e;
        const dep = route.endsWith('deposit');
        if (!dep && a.balance < amt) return err(422, 'request_rejected', 'Insufficient funds');
        a.balance += dep ? amt : -amt; const tx = addTx(d, user.id, a, dep ? 'DEPOSIT' : 'WITHDRAW', amt, a.balance); save();
        return ok({ id: tx.id, balance: money(a.balance) }, 201);
      }
      if (route === 'POST /transactions/transfer') {
        const amt = amountOf(body); if (Number.isNaN(amt) || !body.requestId || body.requestId.length < 8) return err(422, 'invalid_request', 'Request validation failed');
        const [src, e] = mineAcc(body.from_account_id); if (e) return e;
        const dst = d.accounts.find((x) => x.id === body.to_account_id);
        const prev = d.keys[body.requestId];
        if (prev) {
          if (prev.from !== body.from_account_id || prev.to !== body.to_account_id || prev.amount !== money(amt)) return err(409, 'request_rejected', 'requestId was already used for a different transfer');
          return ok({ id: prev.id, requestId: body.requestId, status: 'completed', idempotent: true }, 201);
        }
        if (!dst) return err(404, 'request_rejected', 'Source or destination account not found');
        if (src.id === dst.id) return err(422, 'request_rejected', 'Source and destination accounts must differ');
        if (src.balance < amt) return err(422, 'request_rejected', 'Insufficient funds');
        src.balance -= amt; dst.balance += amt;
        const out = addTx(d, user.id, src, 'TRANSFER_OUT', amt, src.balance, dst.id, body.requestId); addTx(d, dst.owner_id, dst, 'TRANSFER_IN', amt, dst.balance, src.id);
        d.keys[body.requestId] = { id: out.id, from: src.id, to: dst.id, amount: money(amt) };
        notify(d, user.id, 'TRANSFER_COMPLETED', 'Transfer of ' + money(amt) + ' completed for account ' + src.id); save();
        return ok({ id: out.id, requestId: body.requestId, status: 'completed', from_balance: money(src.balance), to_balance: money(dst.balance) }, 201);
      }
      if (route === 'GET /notifications') return ok(d.notes.filter((n) => n.user_id === user.id).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((n) => ({ id: n.id, type: n.type, message: n.message, created_at: n.created_at })));
      if (route === 'GET /cards') return ok(d.cards.filter((c) => c.owner_id === user.id));
      if (route === 'POST /cards') {
        const [a, e] = mineAcc(body.account_id); if (e) return e;
        if (d.cards.filter((c) => c.owner_id === user.id).length >= 3) return err(409, 'request_rejected', 'You can hold at most 3 cards');
        const c = { id: uuid(), owner_id: user.id, account_id: a.id, last4: String(Math.floor(Math.random() * 10000)).padStart(4, '0'), brand: 'VISA', status: 'ACTIVE', online_enabled: true, international_enabled: false, daily_limit: '100000.00', created_at: nowIso() };
        d.cards.push(c); save(); return ok(c, 201);
      }
      if ((m = path.match(/^\/cards\/([^/]+)$/)) && method === 'PATCH') {
        const c = d.cards.find((x) => x.id === m[1]); if (!c) return err(404, 'request_rejected', 'Card not found'); if (c.owner_id !== user.id) return err(403, 'request_rejected', 'Card belongs to another customer');
        if (body.daily_limit != null) { const n = Number(body.daily_limit); if (!(n >= 0 && n <= 500000)) return err(422, 'invalid_request', 'Request validation failed'); c.daily_limit = money(n); }
        if (body.frozen != null) c.status = body.frozen ? 'FROZEN' : 'ACTIVE';
        if (body.online_enabled != null) c.online_enabled = !!body.online_enabled;
        if (body.international_enabled != null) c.international_enabled = !!body.international_enabled;
        save(); return ok(c);
      }
      if (path.startsWith('/documents') || route === 'POST /ai/ingest') {
        if (user.role !== 'ADMIN') return err(403, 'forbidden', 'ADMIN role required');
        if (route === 'GET /documents') return ok(d.docs);
        if (route === 'POST /documents') {
          if (!file || !/\.(pdf|docx|txt)$/i.test(file.name)) return err(422, 'request_rejected', 'Only PDF, DOCX, and TXT documents are supported');
          if (file.size < 1 || file.size > 20 * 1024 * 1024) return err(413, 'request_rejected', 'Document must be between 1 byte and 20 MB');
          if (/\.txt$/i.test(file.name)) { const text = (await file.text()).replace(/\s+/g, ' ').trim(); const chunks = []; for (let i = 0; i < text.length; i += 600) chunks.push(text.slice(i, i + 600)); d.custom[file.name] = chunks.length ? chunks : ['(empty document)']; }
          else d.custom[file.name] = ['This ' + file.name + ' document was uploaded in demo mode; its contents are not parsed in the browser.'];
          d.docs = d.docs.filter((x) => x.name !== file.name).concat({ name: file.name, last_modified: nowIso() }); d.ingested = false; save();
          return ok({ name: file.name, size: file.size, container: 'bank-policies' }, 201);
        }
        if ((m = path.match(/^\/documents\/(.+)$/)) && method === 'DELETE') { const name = decodeURIComponent(m[1]); d.docs = d.docs.filter((x) => x.name !== name); delete d.custom[name]; save(); return ok({ deleted: name }); }
        if (route === 'POST /ai/ingest') { d.ingested = true; save(); const chunks = d.docs.reduce((n, x) => n + (SAMPLE_DOCS[x.name] || d.custom[x.name] || []).length, 0); return recordAudit(d, user, 'document-ingestion', 'ingestion-v1', path, ok({ documents: d.docs.length, chunks }), correlationId); }
      }
      if (route === 'GET /ai/audit' || route === 'GET /system/health') {
        if (user.role !== 'ADMIN') return err(403, 'forbidden', 'ADMIN role required');
        return ok(route === 'GET /ai/audit' ? auditView(d, query) : healthView());
      }
      if (route === 'POST /ai/chat') return recordAudit(d, user, 'policy-answer', 'rag-v1', path, aiChat(user, body), correlationId);
      if (route === 'POST /ai/explain-transactions') return recordAudit(d, user, 'transaction-explanation', 'transactions-v1', path, aiExplain(d, user, body), correlationId);
      return err(404, 'not_found', 'Route not found');
    }
    return { handle };
  })();

  Fraz.api = api;
})();
