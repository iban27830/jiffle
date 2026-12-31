// Library inspector helpers and dropped-file extraction.
function bindInspectorResize() {
  const handle = document.querySelector('#inspectorResize');
  const layout = document.querySelector('.library-layout');
  if (!handle || !layout) return;
  handle.onpointerdown = event => {
    if (matchMedia('(max-width: 900px)').matches) return;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing-inspector');
  };
  handle.onpointermove = event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const bounds = layout.getBoundingClientRect();
    const width = Math.round(Math.min(bounds.width * .45, Math.max(260, bounds.right - event.clientX)));
    document.documentElement.style.setProperty('--inspector-width', `${width}px`);
  };
  handle.onpointerup = event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    handle.releasePointerCapture(event.pointerId);
    document.body.classList.remove('resizing-inspector');
    const width = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--inspector-width'), 10);
    saveLibraryPrefs({inspectorWidth:width});
  };
}

let inspectSeq = 0;

async function inspectMedia(id) {
  const epoch=renderEpoch;
  const seq = ++inspectSeq;
  const loadedMedia = await api(`/api/v1/media/${id}`);
  if (epoch !== renderEpoch || seq !== inspectSeq || currentView !== 'library') return;
  selectedMedia=loadedMedia;
  saveViewState('library', {selectedMediaId:id});
  document.querySelectorAll('.media-card').forEach(card => card.classList.toggle('selected', Number(card.dataset.id) === id));
  const pane = document.querySelector('#inspector');
  const preview = selectedMedia.type === 'video' ? `<video class="inspector-preview" src="${esc(selectedMedia.content_url)}" controls></video>` : `<img class="inspector-preview" src="${esc(selectedMedia.content_url)}" alt="" title="Open full size" style="cursor:zoom-in">`;
  pane.classList.add('has-media');
  const edits=selectedMedia.is_edited?`<div class="field"><label>Edits</label><span class="edit-description"><i data-lucide="wand-sparkles"></i>${esc(editSummary(selectedMedia.edit_operations))}</span></div>`:'';
  const parentField = selectedMedia.has_parent ? `<div class="field parent-field"><label>Parent</label>${selectedMedia.parent_media_id ? `<button type="button" id="searchParentMedia" class="text-link">Media #${selectedMedia.parent_media_id}</button>` : `<button type="button" id="searchParentRemote" class="text-link">Post #${esc(selectedMedia.parent_id)}</button>`}${selectedMedia.parent_url ? ` <a href="${safeHref(selectedMedia.parent_url)}" target="_blank" rel="noopener" title="Open parent source"><i data-lucide="external-link"></i></a>` : ''}</div>` : '';
  const relatives = (selectedMedia.relatives || selectedMedia.family_members || []).length ? `<div class="field relatives-field"><label>Relatives</label><div class="tags">${(selectedMedia.relatives || selectedMedia.family_members).map(relativeId => `<button type="button" class="text-link relative-link" data-media-id="${relativeId}">Media #${relativeId}</button>`).join('')}</div></div>` : '';
  const fragmentField = selectedMedia.derived_from_media_id ? `<div class="field fragment-field"><label>Fragment</label><span>Part ${selectedMedia.trim_index || '?'} of <button type="button" class="text-link trim-source-link" data-media-id="${selectedMedia.derived_from_media_id}">Media #${selectedMedia.derived_from_media_id}</button></span></div>` : '';
  const fragmentNotice = selectedMedia.fragment_count ? `<div class="field fragment-notice"><label>Fragments</label><span>${selectedMedia.fragment_count} part(s) - excluded from automatic collection assembly</span></div>` : '';
  const characters = selectedMedia.character_tags?.length ? `<div class="field"><label>Characters</label><div class="tags">${selectedMedia.character_tags.map(tagHtml).join('')}</div></div>` : '';
  const fileSourceField = selectedMedia.file_source_url && selectedMedia.file_source_url !== selectedMedia.source_url
    ? `<div class="field"><label>File source</label><a href="${safeHref(selectedMedia.file_source_url)}" target="_blank" rel="noopener" class="ellipsis">${esc(selectedMedia.file_source_url)}</a></div>` : '';
  pane.innerHTML = `<button id="closeInspector" class="icon-btn inspector-close" title="Close"><i data-lucide="x"></i></button>${preview}<h2>${esc(selectedMedia.author || 'Unknown author')}</h2><div class="field"><label>Media ID</label><button type="button" id="searchMediaId" class="text-link">${selectedMedia.id}</button></div><div class="field"><label>Source</label><a href="${safeHref(selectedMedia.source_url)}" target="_blank" rel="noopener" class="ellipsis">${esc(selectedMedia.source_url || 'Not specified')}</a></div>${fileSourceField}${parentField}${relatives}${fragmentField}${fragmentNotice}${characters}<div class="field"><label>Size</label>${selectedMedia.width || '?'} × ${selectedMedia.height || '?'} · ${formatBytes(selectedMedia.file_size)}</div>${edits}${selectedMedia.crop_review?.blocked?`<div class="field crop-admission-notice"><strong>Crop review required</strong><small>${esc(selectedMedia.crop_review.error_message || "Not eligible for collections until reviewed in Crop.")}</small></div>`:""}${shelvesSectionHtml(selectedMedia)}${tagsSectionHtml(selectedMedia)}<div class="form-actions inspector-actions"><a class="icon-btn" href="${esc(selectedMedia.content_url)}" target="_blank" rel="noopener" title="Open full size"><i data-lucide="maximize-2"></i></a>${selectedMedia.source_url?'<button id="refreshMetadata" class="btn"><i data-lucide="refresh-cw"></i>Refresh metadata</button>':''}<button id="openEditor" class="btn"><i data-lucide="panel-top-open"></i>Open in Editor</button>${selectedMedia.type==='image'&&!selectedMedia.is_animated?'<button id="replaceMediaBackground" class="btn"><i data-lucide="image-plus"></i>Replace background</button>':''}<button id="addCollection" class="btn"><i data-lucide="folder-plus"></i>Build collection</button><button id="deleteMedia" class="icon-btn danger" title="Delete"><i data-lucide="trash-2"></i></button></div>`;
  if (selectedMedia.type !== 'video') {
    const previewNode = pane.querySelector('.inspector-preview');
    if (previewNode) previewNode.onclick = () => openMediaLightbox({contentUrl: selectedMedia.content_url, type: selectedMedia.type, title: `${selectedMedia.author || 'Unknown author'} · Media #${selectedMedia.id}`});
  }
  const authorHeading = pane.querySelector('h2');
  authorHeading.insertAdjacentHTML('beforebegin', '<div class="field author-field"><label>Author</label></div>');
  authorHeading.outerHTML = `<div class="tags author-tags">${authorHtml(selectedMedia.author)}</div>`;
  bindAuthorFilters(pane);
  document.querySelector('#closeInspector').onclick = () => { pane.querySelector('video')?.pause(); pane.classList.remove('has-media'); document.querySelectorAll('.media-card.selected').forEach(card => card.classList.remove('selected')); selectedMedia=null; saveViewState('library',{selectedMediaId:null}); };
  document.querySelector('#searchMediaId').onclick = () => { librarySearch=`id:${id}`; libraryOffset=0; const s=document.querySelector('#search'); s.value=librarySearch; renderSearchBackdrop(s, document.querySelector('#searchBackdrop')); reloadLibrary(); };
  const parentSearch = (selectedMedia.parent_media_id ? `id:${selectedMedia.parent_media_id}` : `parent:${selectedMedia.parent_id}`);
  document.querySelector('#searchParentMedia')?.addEventListener('click', () => { librarySearch=parentSearch; libraryOffset=0; const s=document.querySelector('#search'); s.value=librarySearch; renderSearchBackdrop(s, document.querySelector('#searchBackdrop')); reloadLibrary(); });
  document.querySelector('#searchParentRemote')?.addEventListener('click', () => { librarySearch=parentSearch; libraryOffset=0; const s=document.querySelector('#search'); s.value=librarySearch; renderSearchBackdrop(s, document.querySelector('#searchBackdrop')); reloadLibrary(); });
  pane.querySelectorAll('.relative-link').forEach(node => node.onclick = () => openMediaInLibrary(Number(node.dataset.mediaId)));
  pane.querySelectorAll('.trim-source-link').forEach(node => node.onclick = () => { const sourceId = Number(node.dataset.mediaId); saveViewState('editor',{targetMediaId:sourceId,analysisId:null,backgroundOpen:false,trimTarget:true}); navigate('editor'); });
  bindShelvesSection(pane, selectedMedia);
  bindTagSection(pane, selectedMedia);
  document.querySelector('#deleteMedia').onclick = async () => { if (!confirm('Delete this file?')) return; try { await api(`/api/v1/media/${id}`, {method:'DELETE'}); toast('File deleted'); selectedMedia=null; showLibrary(); } catch(error) { toast(error.message,true); } };
  document.querySelector('#addCollection').onclick = () => {
    const currentDraft = viewState('collections').draft;
    if (!currentDraft?.query && !currentDraft?.preview) {
      const prefill = librarySearch.trim() || (selectedMedia.author ? withAuthorFilter('', selectedMedia.author) : (selectedMedia.tags || []).slice(0, 3).join(' '));
      if (prefill) {
        saveViewState('collections', {
          draft: currentDraft
            ? {...currentDraft, query: prefill}
            : {id: `${Date.now()}-${Math.random()}`, name: '', query: prefill, requested_count: 10, preset_id: null, preset_name: '', preview: null, rejectedIds: []},
        });
      }
    }
    navigate('collections?screen=builder');
  };
  document.querySelector('#openEditor').onclick = () => openEditorForMedia(selectedMedia);
  const replaceBackground=document.querySelector('#replaceMediaBackground');
  if(replaceBackground)replaceBackground.onclick=()=>openEditorForMedia(selectedMedia,'background');
  const refreshMetadata = document.querySelector('#refreshMetadata');
  if (refreshMetadata) refreshMetadata.onclick = async () => { try { const job = await api(`/api/v1/media/${id}/metadata-refresh`, {method:'POST'}); await waitForJob(job.status_url); toast('Metadata refresh is ready in Review'); refreshCounts(); } catch(error) { toast(error.message,true); } };
  icons();
}

function renderHistoryRow(item, historyLabels) {
  let details={}; try { details=JSON.parse(item.details_json || '{}'); } catch {}
  const set=details.set || {};
  const counters=['accepted','duplicate','review','blocked','failed'].filter(key=>details[key] != null).map(key=>`${key}: ${details[key]}`).join(' · ');
  const issues=Array.isArray(details.issues) && details.issues.length ? `<details class="history-issues"><summary>Issues (${details.issues.length})</summary><ul>${details.issues.map(issue=>`<li><a href="${safeHref(issue.url)}" target="_blank" rel="noopener">${esc(issue.post_id || issue.remote_id || 'post')}</a>: ${esc(issue.message || issue.code || 'Import failed')}</li>`).join('')}</ul></details>` : '';
  const diagnostics=historyDiagnosticsHtml(details, item);
  const mediaId = Number(details.media_item_id);
  const hasMedia = Number.isInteger(mediaId) && mediaId > 0 && (item.event_type === 'import.duplicate' || item.event_type === 'import.accepted');
  const label = historyLabels[item.event_type] || item.event_type;
  const openAction = hasMedia ? `<a type="button" class="icon-btn open-import-media" data-media-id="${mediaId}" title="Open in Library" href="${libraryHref(mediaId)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a>` : '';
  const duplicateNote = details.merged ? ` · merged into #${mediaId}` : (details.possible_duplicate_of ? ` · possible duplicate #${esc(details.possible_duplicate_of)}` : '');
  const resolved = details.resolved_source_url ? ` · ${esc(details.resolved_source_url)}` : '';
  const duration = details.timing?.duration_ms != null ? ` · ${formatDuration(details.timing.duration_ms)}` : '';
  const slowest = details.timing?.slowest_posts?.[0];
  const slowestLabel = slowest ? ` · slowest #${esc(slowest.post_id)} (${formatDuration(slowest.duration_ms)})` : '';
  const fileName = !set.name ? (details.original_name || details.name || (details.input_kind === 'file' && details.submitted_input ? String(details.submitted_input).split(/[\\/]/).pop().replace(/^upload-[0-9a-f]{32}-/i, '') : '')) : '';
  const errorNote = item.event_type === 'import.failed' && details.message ? ` · ${esc(details.message)}` : '';
  const historyShelves = Array.isArray(details.shelves) && details.shelves.length
    ? `<span class="history-shelves">${details.shelves.map(s => `<span class="shelf-badge" style="--shelf-color:${esc(s.color)}" title="${esc('Shelf: ' + s.name)}"><span class="shelf-dot-inline" style="--shelf-color:${esc(s.color)}"></span>${esc(s.name)}</span>`).join('')}</span>`
    : '';
  return `<article class="history-row" data-history-job-id="${esc(item.entity_id)}"><i data-lucide="${item.event_type === 'import.pending' ? 'loader-circle' : 'activity'}" class="${item.event_type === 'import.pending' ? 'spin' : ''}"></i><div><div class="history-head"><strong>${esc(label)}</strong>${historyShelves}</div><small>${set.name ? `${esc(set.name)} · ` : (fileName ? `${esc(fileName)} · ` : '')}Import #${item.entity_id}${counters ? ` · ${esc(counters)}` : ''}${duration}${slowestLabel}${duplicateNote}${resolved}${errorNote}</small>${diagnostics}${issues}</div><div class="history-meta"><time>${esc(formatDateTime(item.created_at))}</time>${openAction}</div></article>`;
}

async function extractDroppedFilesAndFolder(dataTransfer) {
  const items = [...(dataTransfer?.items || [])];
  const entries = items.map(item => item.webkitGetAsEntry?.() || item.getAsEntry?.()).filter(Boolean);
  const firstDir = entries.find(entry => entry.isDirectory);
  if (!firstDir) {
    return {files: [...(dataTransfer?.files || [])], folderName: ''};
  }
  const mediaExtRe = /\.(?:jpe?g|png|gif|webp|avif|bmp|mp4|webm|mov|mkv)$/i;
  const isMediaFile = file => Boolean(file && (file.type?.startsWith('image/') || file.type?.startsWith('video/') || mediaExtRe.test(file.name || '')));
  const readEntry = entry => new Promise(resolve => {
    if (entry.isFile) {
      entry.file(file => resolve(isMediaFile(file) ? [file] : []), () => resolve([]));
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const childEntries = [];
      const readBatch = () => {
        reader.readEntries(async batch => {
          if (batch.length) {
            childEntries.push(...batch);
            readBatch();
          } else {
            const nested = await Promise.all(childEntries.map(readEntry));
            resolve(nested.flat());
          }
        }, () => resolve([]));
      };
      readBatch();
      return;
    }
    resolve([]);
  });
  const nestedFiles = await Promise.all(entries.map(readEntry));
  return {files: nestedFiles.flat(), folderName: firstDir.name || ''};
}

