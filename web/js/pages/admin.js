(function () {
  'use strict';
  const Fraz = window.Fraz;
  const { h, icon, date, money, toast } = Fraz.ui;
  const api = Fraz.api;
  const MAX_SIZE = 20 * 1024 * 1024;
  const ALLOWED = /\.(pdf|docx|txt)$/i;

  Fraz.pages.admin = {
    title: 'Admin console',
    roles: ['ADMIN'],
    async render(view) {
      let documents = [];
      let firstIngest = null;
      let ingested = false;
      let rerunVerified = false;
      let loading = false;
      let documentVersion = 0;
      const notice = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' });
      const docsBody = h('tbody');
      const ingestResult = h('div', { class: 'muted', role: 'status', 'aria-live': 'polite' });
      const ingestButton = h('button', { class: 'btn primary', type: 'button' }, 'Run ingestion');
      const countDocs = h('span', { class: 'badge' }, '0 documents');
      const checklist = h('div', { class: 'list' });

      function checklistItem(label, done, detail) {
        return h('div', { class: 'row spread', style: { padding: '10px 0', borderTop: '1px solid var(--line)' } },
          h('span', {}, label, detail ? h('small', { class: 'muted', style: { display: 'block' } }, detail) : null),
          h('span', { class: 'badge ' + (done ? 'lime' : 'amber'), 'aria-label': done ? 'Complete' : 'Incomplete' }, done ? 'Complete' : 'Pending'));
      }

      function paintChecklist() {
        checklist.replaceChildren(
          checklistItem('At least 5 policy documents', documents.length >= 5, documents.length + ' currently available'),
          checklistItem('Run ingestion', ingested, ingested ? 'Latest run: ' + firstIngest.documents + ' documents, ' + firstIngest.chunks + ' chunks' : 'Upload or select documents, then run ingestion'),
          checklistItem('Re-run does not duplicate content', rerunVerified, rerunVerified ? 'The follow-up run returned the same document and chunk totals' : 'After ingestion, run it again and compare the totals'));
      }

      function clearIngestState() {
        firstIngest = null;
        ingested = false;
        rerunVerified = false;
        ingestResult.textContent = '';
        ingestButton.textContent = 'Run ingestion';
        paintChecklist();
      }

      function renderRows() {
        countDocs.textContent = documents.length + (documents.length === 1 ? ' document' : ' documents');
        docsBody.replaceChildren();
        if (!documents.length) {
          docsBody.append(h('tr', {}, h('td', { colspan: '3', class: 'muted' }, 'No documents found.')));
        } else {
          documents.forEach((doc) => {
            const name = h('span', {}, doc.name);
            const actions = h('div', { class: 'row' });
            const remove = h('button', { class: 'btn danger small', type: 'button' }, 'Delete');
            remove.addEventListener('click', () => {
              actions.replaceChildren(
                h('span', { class: 'muted' }, 'Delete ' + doc.name + '?'),
                h('button', { class: 'btn danger small', type: 'button', onclick: async (event) => {
                  const button = event.currentTarget;
                  button.disabled = true;
                  try {
                    await api.deleteDocument(doc.name);
                    documents = documents.filter((item) => item.name !== doc.name);
                    documentVersion += 1;
                    clearIngestState();
                    renderRows();
                    notice.textContent = doc.name + ' was deleted.';
                  } catch (error) {
                    notice.textContent = 'Could not delete ' + doc.name + ': ' + error.message;
                    toast(error.message, 'error');
                    renderRows();
                  }
                } }, 'Confirm'),
                h('button', { class: 'btn ghost small', type: 'button', onclick: () => renderRows() }, 'Cancel'));
            });
            actions.append(remove);
            docsBody.append(h('tr', {}, h('td', {}, name), h('td', {}, date(doc.last_modified)), h('td', {}, actions)));
          });
        }
        paintChecklist();
      }

      async function loadDocuments() {
        notice.textContent = 'Loading documents…';
        try {
          const result = await api.listDocuments();
          const nextDocuments = Array.isArray(result) ? result : [];
          const signature = (items) => items.map((item) => item.name + '\u0000' + item.last_modified).sort().join('\u0001');
          if (firstIngest && signature(documents) !== signature(nextDocuments)) {
            documentVersion += 1;
            clearIngestState();
          }
          documents = nextDocuments;
          notice.textContent = '';
          renderRows();
        } catch (error) {
          notice.textContent = 'Could not load documents: ' + error.message;
          toast(error.message, 'error');
        }
      }

      const fileInput = h('input', { type: 'file', accept: '.pdf,.docx,.txt', multiple: true, 'aria-label': 'Choose PDF, DOCX, or TXT documents', style: { display: 'none' } });
      const uploadLabel = h('div', { class: 'card', role: 'button', tabindex: '0',
        style: { border: '1px dashed rgba(198,255,61,.45)', textAlign: 'center', cursor: 'pointer' } },
        h('div', { style: { color: 'var(--lime)', marginBottom: '8px' } }, icon('upload', 28)),
        h('b', {}, 'Drop policy files here or choose files'),
        h('p', { class: 'muted', style: { marginTop: '6px' } }, 'PDF, DOCX, or TXT · maximum 20 MB per file'));
      const uploadStatus = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' });

      async function uploadFiles(files) {
        if (!files.length) return;
        for (const file of files) {
          if (!ALLOWED.test(file.name)) {
            uploadStatus.textContent = file.name + ': only PDF, DOCX, and TXT files are supported.';
            continue;
          }
          if (file.size < 1 || file.size > MAX_SIZE) {
            uploadStatus.textContent = file.name + ': file must be between 1 byte and 20 MB.';
            continue;
          }
          uploadStatus.textContent = 'Uploading ' + file.name + '…';
          try {
            await api.uploadDocument(file);
            documentVersion += 1;
            uploadStatus.textContent = file.name + ' uploaded.';
            clearIngestState();
          } catch (error) {
            uploadStatus.textContent = 'Could not upload ' + file.name + ': ' + error.message;
            toast(error.message, 'error');
          }
        }
        await loadDocuments();
      }

      uploadLabel.addEventListener('click', () => fileInput.click());
      uploadLabel.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); fileInput.click(); }
      });
      uploadLabel.addEventListener('dragover', (event) => { event.preventDefault(); uploadLabel.style.borderColor = 'var(--lime)'; });
      uploadLabel.addEventListener('dragleave', () => { uploadLabel.style.borderColor = 'rgba(198,255,61,.45)'; });
      uploadLabel.addEventListener('drop', (event) => {
        event.preventDefault();
        uploadLabel.style.borderColor = 'rgba(198,255,61,.45)';
        uploadFiles(Array.from(event.dataTransfer.files || []));
      });
      fileInput.addEventListener('change', () => {
        uploadFiles(Array.from(fileInput.files || []));
        fileInput.value = '';
      });

      ingestButton.addEventListener('click', async () => {
        if (loading) return;
        loading = true;
        ingestButton.disabled = true;
        ingestButton.textContent = 'Ingestion running…';
        const versionAtStart = documentVersion;
        ingestResult.replaceChildren(h('div', { class: 'skeleton', style: { height: '18px', width: '70%' } }));
        try {
          const result = await api.ingest();
          const totals = { documents: Number(result.documents), chunks: Number(result.chunks) };
          if (versionAtStart !== documentVersion) {
            clearIngestState();
            ingestResult.textContent = 'The document list changed during ingestion. Run ingestion again for the current documents.';
            ingestButton.textContent = 'Run ingestion';
            paintChecklist();
          } else {
            if (firstIngest && totals.documents === firstIngest.documents && totals.chunks === firstIngest.chunks) {
              rerunVerified = true;
            } else if (firstIngest) {
              rerunVerified = false;
              ingestResult.textContent = 'The totals changed since the previous run. First run: ' + firstIngest.documents + ' documents, ' + firstIngest.chunks + ' chunks.';
            } else {
              firstIngest = totals;
              ingested = true;
            }
            ingestResult.append(h('p', { style: { marginTop: '8px' } }, 'Ingestion complete: ' + totals.documents + ' documents, ' + totals.chunks + ' chunks.'));
            ingestButton.textContent = 'Verify safe re-run';
            if (rerunVerified) toast('Re-ingestion returned stable document and chunk totals.', 'success');
            paintChecklist();
          }
        } catch (error) {
          ingestResult.textContent = 'Ingestion failed: ' + error.message;
          toast(error.message, 'error');
          ingestButton.textContent = firstIngest ? 'Verify safe re-run' : 'Run ingestion';
        } finally {
          loading = false;
          ingestButton.disabled = false;
        }
      });

      const docsCard = h('section', { class: 'card' },
        h('div', { class: 'row spread' }, h('h3', {}, 'Policy documents'), countDocs),
        notice, uploadLabel, fileInput, uploadStatus,
        h('div', { class: 'row spread', style: { margin: '18px 0 10px' } }, h('h4', {}, 'Document library'),
          h('button', { class: 'btn ghost small', type: 'button', onclick: loadDocuments }, 'Refresh')),
        h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Updated'), h('th', {}, 'Actions'))), docsBody)));
      const ingestCard = h('section', { class: 'card' }, h('h3', {}, 'RAG ingestion'), h('p', { class: 'muted', style: { marginBottom: '14px' } }, 'Index the current policy documents, then verify that another run produces stable totals.'),
        h('div', { class: 'row', style: { marginBottom: '14px' } }, ingestButton), ingestResult);
      const checklistCard = h('section', { class: 'card' }, h('h3', {}, 'Capstone demo checklist'), checklist);
      view.replaceChildren(docsCard, h('div', { class: 'grid g-2' }, ingestCard, checklistCard));
      paintChecklist();
      await loadDocuments();
    },
  };
})();
