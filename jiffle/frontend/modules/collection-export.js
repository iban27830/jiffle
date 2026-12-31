// Collection export state and archive/folder delivery.
import {api} from '../api.js';
import {toast} from './diagnostics.js';
import {runJob} from './jobs.js';
import {icons} from './preferences.js';
import {appState} from './state.js';

// Collection export state and ZIP/folder delivery helpers.
export function applyCollectionExportStates() {
  document.querySelectorAll('.export[data-id], #exportSavedCollection[data-id]').forEach(button => {
    const id = Number(button.dataset.id);
    const exporting = appState.exportingCollections.has(id);
    const exported = !exporting && appState.exportedCollections.has(id);
    button.disabled = exporting || exported;
    button.innerHTML = exporting
      ? '<i data-lucide="refresh-cw" class="spin"></i>Exporting…'
      : exported
        ? '<i data-lucide="check"></i>Exported'
        : '<i data-lucide="download"></i>Export';
  });
  document.querySelectorAll('.archive[data-id]').forEach(button => {
    const id = Number(button.dataset.id);
    button.disabled = appState.exportingCollections.has(id);
  });
  icons();
}
export function archiveFilenameFromDisposition(header, fallback) {
  if (typeof header === 'string') {
    const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(header);
    if (utf8Match) {
      try { return decodeURIComponent(utf8Match[1]); } catch {}
    }
    const quotedMatch = /filename="([^"]+)"/i.exec(header);
    if (quotedMatch) return quotedMatch[1];
  }
  return fallback;
}
export async function performArchiveDownload(id) {
  const check = await api(`/api/v1/collections/${id}/export-preview`);
  if (!check.can_export) {
    throw new Error(
      check.blocked_media?.length
        ? `Crop review required for ${check.blocked_media.map(item => '#' + item.id).join(', ')}. Open Editor before exporting.`
        : `Export blocked: ${check.violations.join(', ')}`
    );
  }
  appState.jobStatus.textContent = 'Preparing ZIP archive...';
  toast('Preparing ZIP archive...');
  const response = await fetch(`/api/v1/collections/${id}/export-archive`);
  if (!response.ok) {
    let message = `Request failed: ${response.status}`;
    try {
      const payload = await response.json();
      if (payload?.error?.message) message = payload.error.message;
    } catch {}
    throw new Error(message);
  }
  const blob = await response.blob();
  const filename = archiveFilenameFromDisposition(
    response.headers.get('Content-Disposition'),
    `collection-${id}.zip`,
  );
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
}
export async function downloadCollectionArchive(id) {
  const collectionId = Number(id);
  if (!collectionId || appState.exportingCollections.has(collectionId)) return;
  appState.exportingCollections.add(collectionId);
  applyCollectionExportStates();
  try {
    await performArchiveDownload(collectionId);
    appState.exportedCollections.add(collectionId);
    toast('ZIP archive ready');
  } catch (error) {
    toast(error.message, true);
  } finally {
    appState.exportingCollections.delete(collectionId);
    appState.jobStatus.textContent = '';
    applyCollectionExportStates();
  }
}
export async function exportCollection(id) {
  const collectionId = Number(id);
  if (!collectionId || appState.exportingCollections.has(collectionId) || appState.exportedCollections.has(collectionId)) return;
  appState.exportingCollections.add(collectionId);
  applyCollectionExportStates();
  let mode = 'download';
  try { mode = (await api('/api/v1/settings')).collection_export_mode || 'download'; } catch {}
  try {
    if (mode === 'folder' || mode === 'both') {
      const job = await runJob(() => api(`/api/v1/collections/${collectionId}/export-jobs`, {method:'POST'}));
      toast(`Exported: ${job.result.item_count}`);
    }
    if (mode === 'download' || mode === 'both') {
      await performArchiveDownload(collectionId);
      if (mode === 'download') toast('ZIP archive ready');
    }
    appState.exportedCollections.add(collectionId);
  } catch (error) {
    toast(error.message, true);
  } finally {
    appState.exportingCollections.delete(collectionId);
    appState.jobStatus.textContent = '';
    applyCollectionExportStates();
  }
}
appState.workspace.addEventListener('click', event => {
  const button = event.target.closest?.('.archive');
  if (!button || button.disabled) return;
  event.preventDefault();
  downloadCollectionArchive(button.dataset.id);
});

