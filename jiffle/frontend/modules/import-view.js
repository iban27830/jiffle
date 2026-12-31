// Import view and import history.
import {api} from '../api.js';
import {droppedUrl, transferFilenameHint} from '../import_drop.js';
import {libraryLinkClick, loadShelvesCatalog, nextDefaultShelfColor, openShelfInLibrary, waitForJob} from './core.js';
import {toast} from './diagnostics.js';
import {extractDroppedFilesAndFolder, renderHistoryRow} from './inspector.js';
import {renderSetStatus, restoreSetImportMonitor} from './jobs.js';
import {esc, icons} from './preferences.js';
import {attachShelfCombo, resolveOrCreateShelf, shelfComboHtml} from './shelves.js';
import {appState, saveViewState, viewState} from './state.js';
import {findShelfByName, setHeader} from './ui-helpers.js';

// Import view and import history.
export async function showImport() {
  const epoch=appState.renderEpoch;
  setHeader('Import', 'Drop an image or paste a link');
  const [history] = await Promise.all([
    api('/api/v1/history?limit=100&entity_type=background_job'),
    loadShelvesCatalog(),
  ]);
  if(epoch!==appState.renderEpoch||appState.currentView!=='import')return;
  const importState = viewState('import');
  const historyLabels = {'import.pending':'Importing','import.accepted':'Imported','import.review':'Waiting for review','import.duplicate':'Already imported','import.rejected':'Review rejected','import.failed':'Import failed','import.set_completed':'Set imported','import.set_partial':'Set partially imported','import.set_cancelled':'Set import stopped'};
  const historyRows = history.items.map(item => renderHistoryRow(item, historyLabels)).join('');
  const initialShelf = appState.shelvesCatalog.find(s => Number(s.id) === Number(importState.importShelfId)) || findShelfByName(importState.importShelfName) || null;
  const initialShelfName = initialShelf ? initialShelf.name : (importState.importShelfName || '');
  const initialShelfColor = initialShelf ? initialShelf.color : nextDefaultShelfColor();
  appState.workspace.innerHTML = `<div class="page"><section id="dropImport" class="drop-import" tabindex="0"><i data-lucide="upload-cloud"></i><strong>Drop a file, image link, or post link here</strong><span>Paste an image, video, or URL into this window</span><input id="fileImport" type="file" accept="image/*,video/*" multiple hidden><button id="chooseImport" type="button" class="btn primary"><i data-lucide="file-up"></i>Choose file</button><input id="pasteImport" class="control" type="url" placeholder="https://..." aria-label="Image or post URL"><button id="submitUrlImport" type="button" class="btn"><i data-lucide="link"></i>Resolve and import</button><div class="import-shelf-controls"><label class="import-shelf-check" title="Assign all imported files in this batch (including already-imported duplicates) to the selected shelf"><input id="importUseShelf" type="checkbox" ${importState.importUseShelf ? 'checked' : ''}><span>Add to shelf</span></label><div id="importShelfBar" class="import-shelf-bar" ${importState.importUseShelf ? '' : 'hidden'}>${shelfComboHtml({idPrefix: 'importShelf', placeholder: 'Shelf...', value: initialShelfName, color: initialShelfColor, title: 'Select an existing shelf or type a new name'})}<button id="importCreateShelfBtn" type="button" class="icon-btn" title="Create or confirm shelf"><i data-lucide="plus"></i></button><button id="openImportShelfLibrary" type="button" class="icon-btn" title="Open selected shelf in Library"><i data-lucide="images"></i></button></div></div><div id="importResolveStatus" class="muted" aria-live="polite"></div></section><section class="import-history"><div class="page-head"><h2>Import history</h2><span class="badge">${history.page.total}</span></div><div class="item-list">${historyRows || '<div class="empty">History is empty</div>'}</div></section></div>`;
  const drop = document.querySelector('#dropImport'); const fileInput = document.querySelector('#fileImport');
  const useShelfInput = document.querySelector('#importUseShelf');
  const shelfBar = document.querySelector('#importShelfBar');
  const openShelfLibBtn = document.querySelector('#openImportShelfLibrary');
  const createShelfBtn = document.querySelector('#importCreateShelfBtn');
  let importShelfCombo = null;

  const syncImportShelfUi = () => {
    const useShelf = Boolean(useShelfInput?.checked);
    if (shelfBar) shelfBar.hidden = !useShelf;
    const activeShelf = importShelfCombo?.getShelf() || null;
    const name = importShelfCombo?.getName() || '';
    if (openShelfLibBtn) openShelfLibBtn.disabled = !activeShelf;
    saveViewState('import', {importUseShelf: useShelf, importShelfId: activeShelf ? Number(activeShelf.id) : null, importShelfName: name});
  };
  const confirmOrCreateImportShelf = async () => {
    const name = importShelfCombo?.getName() || '';
    if (!name) { toast('Enter a shelf name', true); importShelfCombo?.input.focus(); return null; }
    const color = importShelfCombo?.getColor() || nextDefaultShelfColor();
    try {
      const resolved = await resolveOrCreateShelf(name, color);
      if (!resolved?.shelf) return null;
      useShelfInput.checked = true;
      importShelfCombo?.setName(resolved.shelf.name);
      syncImportShelfUi();
      toast(resolved.created ? `Created shelf: ${resolved.shelf.name}` : `Selected shelf: ${resolved.shelf.name}`);
      return resolved.shelf;
    } catch (error) {
      toast(error.message, true);
      return null;
    }
  };
  importShelfCombo = attachShelfCombo(document.querySelector('#importShelfCombo'), {
    onChange: () => syncImportShelfUi(),
    onPick: ({shelf, isCreateOption}) => {
      if (isCreateOption || !shelf) {
        confirmOrCreateImportShelf();
      } else {
        useShelfInput.checked = true;
        syncImportShelfUi();
      }
    },
    onSubmit: () => confirmOrCreateImportShelf(),
  });
  syncImportShelfUi();
  useShelfInput.onchange = () => syncImportShelfUi();
  openShelfLibBtn.onclick = () => {
    const activeShelf = importShelfCombo?.getShelf();
    if (activeShelf) openShelfInLibrary(activeShelf);
  };
  createShelfBtn.onclick = () => confirmOrCreateImportShelf();
  const resolveImportShelfId = async () => {
    if (!useShelfInput?.checked) return null;
    const name = importShelfCombo?.getName() || '';
    if (!name) return null;
    try {
      const resolved = await resolveOrCreateShelf(name, importShelfCombo?.getColor() || nextDefaultShelfColor());
      if (resolved?.shelf) {
        importShelfCombo?.setName(resolved.shelf.name);
        syncImportShelfUi();
        return Number(resolved.shelf.id);
      }
    } catch (error) {
      toast(error.message, true);
    }
    return null;
  };
  const updateQueuedHistoryRow = (jobId, job) => {
    const row = document.querySelector(`.import-history .history-row[data-history-job-id="${jobId}"]`);
    if (!row || !job) return;
    if (job.status === 'pending' || job.status === 'running') {
      const msgNode = row.querySelector('.history-diagnostics p');
      if (msgNode && job.message) msgNode.textContent = job.message;
      return;
    }
    const outcome = job.status === 'completed' ? (job.result?.outcome || 'accepted') : 'failed';
    const eventType = outcome.startsWith('set_') ? `import.${outcome}` : `import.${outcome}`;
    const detailsObj = {
      ...(job.result?.resolution || {}),
      ...(job.result || {}),
      ...(job.error ? {code: job.error.code, message: job.error.message} : {}),
    };
    const temp = document.createElement('div');
    temp.innerHTML = renderHistoryRow({
      entity_id: jobId,
      event_type: eventType,
      details_json: JSON.stringify(detailsObj),
      created_at: job.finished_at || job.created_at || new Date().toISOString(),
    }, historyLabels);
    const replacement = temp.firstElementChild;
    if (replacement) {
      row.replaceWith(replacement);
      replacement.querySelectorAll('.open-import-media').forEach(node => node.onclick = libraryLinkClick);
      icons();
    }
  };
  const showQueued = created => {
    const ids = Array.isArray(created.job_ids) && created.job_ids.length ? created.job_ids : [created.job_id];
    const list = document.querySelector('.import-history .item-list');
    const empty = list?.querySelector('.empty');
    if (empty) empty.remove();
    if (list) {
      ids.forEach(jobId => {
        if (list.querySelector(`.history-row[data-history-job-id="${jobId}"]`)) return;
        list.insertAdjacentHTML('afterbegin', `<article class="history-row" data-history-job-id="${esc(jobId)}"><i data-lucide="loader-circle" class="spin"></i><div><strong>Importing</strong><small>Import #${jobId}</small><details class="history-diagnostics"><summary>Provider diagnostics</summary><p>Resolving providers...</p></details></div><time>now</time></article>`);
      });
    }
    const badge = document.querySelector('.import-history .badge');
    if (badge) badge.textContent = String(Number(badge.textContent) + ids.length);
    const status = document.querySelector('#importResolveStatus');
    if (status) status.textContent = ids.length > 1 ? `Resolving ${ids.length} imports...` : `Resolving import #${created.job_id}...`;
    icons();
  };
  const awaitImportJobs = async res => {
    showQueued(res);
    if (res.job_ids?.length > 1) {
      const total = res.job_ids.length;
      let done = 0;
      appState.jobStatus.textContent = `Importing 1/${total}...`;
      const jobs = await Promise.all(res.job_ids.map(id => waitForJob(id, value => {
        updateQueuedHistoryRow(id, value);
        if (value.type === 'source_set_import') renderSetStatus(value);
        else appState.jobStatus.textContent = `Importing ${Math.min(total, done + 1)}/${total}...`;
      }).catch(error => ({
        id,
        status: 'failed',
        error: {message: error?.message || 'Import failed'},
        result: {outcome: 'failed'},
      })).then(job => {
        done += 1;
        updateQueuedHistoryRow(id, job);
        appState.jobStatus.textContent = `Importing ${done}/${total}...`;
        return job;
      })));
      appState.jobStatus.textContent = '';
      const failedCount = jobs.filter(j => j?.status === 'failed' || j?.result?.outcome === 'failed').length;
      toast(
        failedCount > 0
          ? `Imported ${jobs.length - failedCount}/${jobs.length} files (${failedCount} failed)`
          : `Imported ${jobs.length} files`,
        failedCount === jobs.length,
      );
      return jobs;
    }
    const singleId = res.job_id;
    const job = await waitForJob(res.status_url || res.job_id, value => {
      if (singleId) updateQueuedHistoryRow(singleId, value);
      if (value.type === 'source_set_import') renderSetStatus(value);
      else appState.jobStatus.textContent = value.message || `${value.type}: ${value.progress}%`;
    });
    if (singleId) updateQueuedHistoryRow(singleId, job);
    appState.jobStatus.textContent = '';
    toast(`Import: ${job.result?.outcome || 'failed'}`);
    return [job];
  };
  const submitFiles = async (files, dataTransfer = null) => {
    const valid = [...(files || [])].filter(Boolean);
    if (!valid.length) return;
    try {
      const shelfId = await resolveImportShelfId();
      const allJobs = [];
      const chunkSize = 20;
      for (let offset = 0; offset < valid.length; offset += chunkSize) {
        const chunk = valid.slice(offset, offset + chunkSize);
        const form = new FormData();
        chunk.forEach(file => {
          const hintedName = valid.length === 1 ? transferFilenameHint(dataTransfer, file.name) : (file.name || '');
          if (hintedName && hintedName !== file.name) form.append('file', file, hintedName);
          else form.append('file', file);
        });
        if (shelfId) form.append('shelf_ids', shelfId);
        const res = await api('/api/v1/import-resolve-jobs', {method:'POST', body: form});
        const jobs = await awaitImportJobs(res);
        allJobs.push(...jobs);
      }
      if (shelfId) {
        const mediaIds = allJobs.map(j => Number(j?.result?.media_item_id || j?.result?.duplicate_of || 0)).filter(id => id > 0);
        if (mediaIds.length) {
          await api('/api/v1/shelves/items', {method: 'POST', body: JSON.stringify({media_ids: mediaIds, shelf_ids: [Number(shelfId)], action: 'add'})}).catch(() => {});
        }
      }
      appState.refreshCounts();
      if (appState.currentView === 'import') showImport();
    } catch (error) {
      appState.jobStatus.textContent = '';
      toast(error.message, true);
      if (appState.currentView === 'import') showImport();
    }
  };
  document.querySelector('#chooseImport').onclick = () => fileInput.click();
  fileInput.onchange = async () => { const files = [...(fileInput.files || [])]; fileInput.value = ''; await submitFiles(files); };
  const submitUrl = async rawUrl => {
    const urls = String(rawUrl ?? '').split(/[\r\n]+|\s+(?=https?:\/\/)/i).map(u => u.trim()).filter(Boolean);
    if (!urls.length) return;
    const normalized = urls.join('\n');
    const shelfId = await resolveImportShelfId();
    const payload = shelfId ? {url: normalized, shelf_ids: [Number(shelfId)]} : {url: normalized};
    try {
      const res = await api('/api/v1/import-resolve-jobs', {method:'POST', body:JSON.stringify(payload)});
      const jobs = await awaitImportJobs(res);
      if (shelfId) {
        const mediaIds = jobs.map(j => Number(j?.result?.media_item_id || j?.result?.duplicate_of || 0)).filter(id => id > 0);
        if (mediaIds.length) {
          await api('/api/v1/shelves/items', {method: 'POST', body: JSON.stringify({media_ids: mediaIds, shelf_ids: [Number(shelfId)], action: 'add'})}).catch(() => {});
        }
      }
      appState.refreshCounts();
      if (appState.currentView === 'import') showImport();
    } catch (error) {
      appState.jobStatus.textContent = '';
      toast(error.message, true);
      if (appState.currentView === 'import') showImport();
    }
  };
  drop.ondragover = event => { event.preventDefault(); drop.classList.add('dragging'); };
  drop.ondragleave = () => drop.classList.remove('dragging');
  drop.ondrop = async event => {
    event.preventDefault();
    drop.classList.remove('dragging');
    const dataTransfer = event.dataTransfer;
    const {files, folderName} = await extractDroppedFilesAndFolder(dataTransfer);
    if (folderName && useShelfInput?.checked && importShelfCombo && !importShelfCombo.getName()) {
      const existing = findShelfByName(folderName);
      importShelfCombo.setName(existing ? existing.name : folderName.trim().slice(0, 80));
      syncImportShelfUi();
    }
    if (files.length) await submitFiles(files, dataTransfer);
    else submitUrl(droppedUrl(dataTransfer));
  };
  const handlePaste = event => {
    if (event.defaultPrevented || appState.currentView !== 'import') return;
    const files = [...(event.clipboardData?.files || [])].filter(item => item.type?.startsWith('image/') || item.type?.startsWith('video/'));
    if (files.length) { event.preventDefault(); submitFiles(files, event.clipboardData); return; }
    const rawText = event.clipboardData?.getData('text/plain')?.trim() || '';
    const multiUrls = rawText.split(/\r?\n/).map(line => line.trim()).filter(line => /^https?:\/\//i.test(line));
    if (event.target === document.querySelector('#pasteImport')) {
      if (multiUrls.length > 1) {
        event.preventDefault();
        const input = document.querySelector('#pasteImport');
        if (input) { input.value = multiUrls.join('\n'); input.focus(); }
      }
      return;
    }
    const url = multiUrls.length > 1 ? multiUrls.join('\n') : droppedUrl(event.clipboardData);
    if (url) {
      event.preventDefault();
      const input = document.querySelector('#pasteImport');
      if (input) { input.value = url; input.focus(); }
    }
  };
  drop.onpaste = handlePaste;
  appState.cleanupImportPaste();
  appState.cleanupImportPaste = () => window.removeEventListener('paste', handlePaste);
  window.addEventListener('paste', handlePaste);
  document.querySelector('#pasteImport').onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitUrl(event.currentTarget.value.trim());
    }
  };
  document.querySelector('#submitUrlImport').onclick = () => submitUrl(document.querySelector('#pasteImport').value.trim());
  document.querySelectorAll('.open-import-media').forEach(node => node.onclick = libraryLinkClick);
  const pendingHistoryIds = (history.items || [])
    .filter(item => item.event_type === 'import.pending' && Number(item.entity_id) > 0)
    .map(item => Number(item.entity_id));
  if (pendingHistoryIds.length) {
    pendingHistoryIds.forEach(jobId => {
      waitForJob(jobId, value => updateQueuedHistoryRow(jobId, value))
        .then(job => {
          updateQueuedHistoryRow(jobId, job);
          appState.refreshCounts();
        })
        .catch(error => {
          updateQueuedHistoryRow(jobId, {
            id: jobId,
            status: 'failed',
            error: {message: error?.message || 'Import failed'},
            result: {outcome: 'failed'},
          });
        });
    });
  }
  icons(); restoreSetImportMonitor();
}

