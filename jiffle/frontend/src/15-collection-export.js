// Collection export state and ZIP/folder delivery helpers.
function applyCollectionExportStates() {
  document.querySelectorAll('.export[data-id], #exportSavedCollection[data-id]').forEach(button => {
    const id = Number(button.dataset.id);
    const exporting = exportingCollections.has(id);
    const exported = !exporting && exportedCollections.has(id);
    button.disabled = exporting || exported;
    button.innerHTML = exporting
      ? '<i data-lucide="refresh-cw" class="spin"></i>Exporting…'
      : exported
        ? '<i data-lucide="check"></i>Exported'
        : '<i data-lucide="download"></i>Export';
  });
  document.querySelectorAll('.archive[data-id]').forEach(button => {
    const id = Number(button.dataset.id);
    button.disabled = exportingCollections.has(id);
  });
  icons();
}
function archiveFilenameFromDisposition(header, fallback) {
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
async function performArchiveDownload(id) {
  const check = await api(`/api/v1/collections/${id}/export-preview`);
  if (!check.can_export) {
    throw new Error(
      check.blocked_media?.length
        ? `Crop review required for ${check.blocked_media.map(item => '#' + item.id).join(', ')}. Open Editor before exporting.`
        : `Export blocked: ${check.violations.join(', ')}`
    );
  }
  jobStatus.textContent = 'Preparing ZIP archive...';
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
async function downloadCollectionArchive(id) {
  const collectionId = Number(id);
  if (!collectionId || exportingCollections.has(collectionId)) return;
  exportingCollections.add(collectionId);
  applyCollectionExportStates();
  try {
    await performArchiveDownload(collectionId);
    exportedCollections.add(collectionId);
    toast('ZIP archive ready');
  } catch (error) {
    toast(error.message, true);
  } finally {
    exportingCollections.delete(collectionId);
    jobStatus.textContent = '';
    applyCollectionExportStates();
  }
}
async function exportCollection(id) {
  const collectionId = Number(id);
  if (!collectionId || exportingCollections.has(collectionId) || exportedCollections.has(collectionId)) return;
  exportingCollections.add(collectionId);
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
    exportedCollections.add(collectionId);
  } catch (error) {
    toast(error.message, true);
  } finally {
    exportingCollections.delete(collectionId);
    jobStatus.textContent = '';
    applyCollectionExportStates();
  }
}
workspace.addEventListener('click', event => {
  const button = event.target.closest?.('.archive');
  if (!button || button.disabled) return;
  event.preventDefault();
  downloadCollectionArchive(button.dataset.id);
});

