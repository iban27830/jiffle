// Review queue view and actions.
import {api} from '../api.js';
import {libraryHref} from '../ui_state.js';
import {libraryTarget} from './core.js';
import {toast} from './diagnostics.js';
import {runJob} from './jobs.js';
import {esc, icons, REVIEW_FILTERS, REVIEW_PAGE_SIZES, reviewPrefs, saveReviewPrefs} from './preferences.js';
import {openMediaLightbox, openReviewSearchLog, reviewCardHtml, reviewReasonLabel, warnIfReviewSearchApiIsOutdated} from './review-helpers.js';
import {appState, saveViewState} from './state.js';
import {setHeader} from './ui-helpers.js';

// Review queue view and actions.
export async function showReview() {
  const epoch=appState.renderEpoch;
  const prefs = reviewPrefs();
  const filter = prefs.filter;
  // ``reviewOffset`` is owned by navigate() and the pager buttons. Reading it back
  // from the saved view state on every render reset the pager to page one.
  const loadPage = offset => api(`/api/v1/review-items?limit=${prefs.pageSize}&offset=${offset}&filter=${encodeURIComponent(filter)}`);
  let data = await loadPage(appState.reviewOffset);
  if(epoch!==appState.renderEpoch)return;
  if (!data.items.length && data.page.total > 0 && appState.reviewOffset > 0) {
    // The last page can become empty after items are resolved; step back to the new last page.
    appState.reviewOffset = Math.max(0, (Math.ceil(data.page.total / prefs.pageSize) - 1) * prefs.pageSize);
    data = await loadPage(appState.reviewOffset);
  }
  saveViewState('review', {offset: appState.reviewOffset, filter});
  setHeader('Review', '',
    '<button id="reviewSelectAll" class="btn" type="button"><i data-lucide="check-square"></i>Select all on screen</button>' +
    '<button id="reviewRejectSelected" class="btn danger" type="button" disabled><i data-lucide="trash-2"></i>Reject selected</button>' +
    '<button id="reviewRecheck" class="btn primary" type="button" disabled><i data-lucide="refresh-cw"></i>Recheck selected</button>');
  const items = data.items;
  warnIfReviewSearchApiIsOutdated(items);
  const byId = new Map(items.map(item => [item.id, item]));
  const candidateIds = items.filter(item => item.kind !== 'metadata').map(item => item.id);
  const filterCounts = data.page.filters || {};
  const filters = REVIEW_FILTERS.map(option => `<button type="button" class="btn review-filter${option.value === filter ? ' primary' : ''}" data-review-filter="${option.value}">${esc(option.label)}${filterCounts[option.value] != null ? ` (${filterCounts[option.value]})` : ''}</button>`).join('');
  const summary = Object.entries(data.page.by_reason || {}).map(([reason, count]) => `<span class="badge">${esc(reviewReasonLabel(reason))}: ${count}</span>`).join('');
  const emptyText = filter === 'all' ? 'Nothing needs review' : 'No cards in this category';
  appState.workspace.innerHTML = `<div class="page review-page"><div class="review-toolbar"><div class="review-filters" role="group" aria-label="Review category">${filters}</div>${summary ? `<div class="review-summary">${summary}</div>` : ''}<label class="toolbar-count" title="Items per page"><span>Per page</span><select id="reviewPageSize" class="control">${REVIEW_PAGE_SIZES.map(size => `<option value="${size}" ${size === prefs.pageSize ? 'selected' : ''}>${size}</option>`).join('')}</select></label></div><div class="gallery review-gallery">${items.length ? items.map(reviewCardHtml).join('') : `<div class="empty">${emptyText}</div>`}</div><div id="reviewPager" class="pager"></div></div>`;
  const from = data.page.total ? appState.reviewOffset + 1 : 0;
  const to = Math.min(appState.reviewOffset + items.length, data.page.total);
  document.querySelector('#reviewPager').innerHTML = `<span class="page-range">${from}-${to} of ${data.page.total}</span><button class="btn" id="reviewPrev" ${appState.reviewOffset === 0 ? 'disabled' : ''}><i data-lucide="chevron-left"></i>Previous</button><button class="btn" id="reviewNext" ${appState.reviewOffset + prefs.pageSize >= data.page.total ? 'disabled' : ''}>Next<i data-lucide="chevron-right"></i></button>`;
  document.querySelector('#reviewPageSize').onchange = event => { saveReviewPrefs({pageSize:Number(event.target.value)}); appState.reviewOffset = 0; showReview(); };
  document.querySelectorAll('[data-review-filter]').forEach(node => node.onclick = () => { if (node.dataset.reviewFilter === filter) return; saveReviewPrefs({filter:node.dataset.reviewFilter}); appState.reviewOffset = 0; showReview(); });
  document.querySelector('#reviewPrev').onclick = () => { appState.reviewOffset = Math.max(0, appState.reviewOffset - prefs.pageSize); showReview(); };
  document.querySelector('#reviewNext').onclick = () => { appState.reviewOffset += prefs.pageSize; showReview(); };
  const updateSelectionUi = () => {
    document.querySelectorAll('[data-review-select]').forEach(node => node.checked = appState.reviewSelection.has(Number(node.dataset.reviewSelect)));
    const selectedCount = candidateIds.filter(id => appState.reviewSelection.has(id)).length;
    const rejectSelected = document.querySelector('#reviewRejectSelected');
    if (rejectSelected) {
      rejectSelected.disabled = selectedCount === 0;
      rejectSelected.innerHTML = `<i data-lucide="trash-2"></i>Reject selected${selectedCount ? ` (${selectedCount})` : ''}`;
    }
    const recheck = document.querySelector('#reviewRecheck');
    if (recheck) {
      const busy = appState.reviewSearching || appState.reviewSearchQueue.length > 0;
      recheck.disabled = busy || selectedCount === 0;
      recheck.innerHTML = busy
        ? `<i data-lucide="refresh-cw" class="spin"></i>${appState.reviewSearchQueue.length ? `Queued (${appState.reviewSearchQueue.length})` : 'Rechecking...'}`
        : `<i data-lucide="refresh-cw"></i>Recheck selected${selectedCount ? ` (${selectedCount})` : ''}`;
    }
    const selectAll = document.querySelector('#reviewSelectAll');
    if (selectAll) {
      const allSelected = candidateIds.length > 0 && candidateIds.every(id => appState.reviewSelection.has(id));
      selectAll.classList.toggle('active', allSelected);
      selectAll.innerHTML = `<i data-lucide="check-square"></i>${allSelected ? 'Clear selection' : 'Select all on screen'}`;
    }
    icons();
  };
  document.querySelectorAll('[data-review-select]').forEach(node => node.onchange = event => { const id = Number(node.dataset.reviewSelect); if (event.target.checked) appState.reviewSelection.add(id); else appState.reviewSelection.delete(id); updateSelectionUi(); });
  document.querySelector('#reviewSelectAll').onclick = () => { const allSelected = candidateIds.length > 0 && candidateIds.every(id => appState.reviewSelection.has(id)); candidateIds.forEach(id => { if (allSelected) appState.reviewSelection.delete(id); else appState.reviewSelection.add(id); }); updateSelectionUi(); };
  document.querySelector('#reviewRejectSelected').onclick = async () => {
    const selectedIds = candidateIds.filter(id => appState.reviewSelection.has(id));
    const selectedCount = selectedIds.length;
    if (!selectedCount || !confirm(`Reject ${selectedCount} selected item(s)?`)) return;
    const rejectBtn = document.querySelector('#reviewRejectSelected');
    if (rejectBtn) rejectBtn.disabled = true;
    let rejected = 0;
    try {
      for (const id of selectedIds) {
        if (appState.reviewAccepting.has(id)) continue;
        appState.reviewAccepting.add(id);
        applyAcceptStates();
        try {
          await api(`/api/v1/review-items/${id}/reject`, {method:'POST'});
          appState.reviewSelection.delete(id);
          rejected += 1;
        } finally {
          appState.reviewAccepting.delete(id);
        }
      }
      applyAcceptStates();
      toast(`Rejected ${rejected} item${rejected === 1 ? '' : 's'}`);
      await appState.refreshCounts();
      showReview();
    } catch (error) {
      applyAcceptStates();
      toast(error.message, true);
      await appState.refreshCounts().catch(() => {});
      showReview();
    }
  };
  document.querySelector('#reviewRecheck').onclick = () => recheckReviewItems([...appState.reviewSelection]);
  document.querySelectorAll('[data-review-reject]').forEach(node => node.onclick = () => reviewAction(Number(node.dataset.reviewReject), 'reject'));
  document.querySelectorAll('[data-review-reimport]').forEach(node => node.onclick = () => recheckReviewItems([Number(node.dataset.reviewReimport)]));
  document.querySelectorAll('[data-review-log]').forEach(node => node.onclick = () => openReviewSearchLog(Number(node.dataset.reviewLog), `Search results · review #${node.dataset.reviewLog}`));
  document.querySelectorAll('[data-accept-metadata]').forEach(node => node.onclick = async () => { try { await api(`/api/v1/metadata-suggestions/${node.dataset.acceptMetadata}/accept`,{method:'POST'}); toast('Metadata applied'); showReview(); } catch(error) { toast(error.message,true); } });
  document.querySelectorAll('[data-reject-metadata]').forEach(node => node.onclick = async () => { try { await api(`/api/v1/metadata-suggestions/${node.dataset.rejectMetadata}/reject`,{method:'POST'}); toast('Metadata ignored'); showReview(); } catch(error) { toast(error.message,true); } });
  const openReviewCard = id => {
    const item = byId.get(Number(id));
    if (!item) return null;
    const index = candidateIds.indexOf(item.id);
    const prevId = index > 0 ? candidateIds[index - 1] : null;
    const nextId = index >= 0 && index < candidateIds.length - 1 ? candidateIds[index + 1] : null;
    openMediaLightbox({
      contentUrl: item.content_url,
      type: item.type,
      title: item.original_name,
      candidates: item.source_candidates || [],
      reviewId: item.id,
      onPrevReview: prevId != null ? () => openReviewCard(prevId) : null,
      onNextReview: nextId != null ? () => openReviewCard(nextId) : null,
      onAdvanceReview: () => (nextId != null ? byId.get(nextId) || null : null),
    });
    return item;
  };
  document.querySelectorAll('[data-open-review]').forEach(node => node.onclick = event => {
    if (event.target.closest('.review-card-select')) return;
    openReviewCard(Number(node.dataset.openReview));
  });
  document.querySelectorAll('[data-open-review-content]').forEach(node => node.onclick = event => {
    if (event.target.closest('.review-card-select')) return;
    openMediaLightbox({contentUrl:node.dataset.openReviewContent, type:node.dataset.reviewType || 'image', title:node.dataset.reviewTitle || 'Preview'});
  });
  document.querySelectorAll('.review-card-preview img[data-video-fallback]').forEach(img => {
    img.onerror = () => {
      const item = {content_url: img.dataset.videoFallback};
      img.insertAdjacentHTML('afterend', `<video src="${esc(item.content_url)}" preload="metadata" muted playsinline></video>`);
      img.remove();
    };
  });
  appState.meta.textContent = `${data.page.total} awaiting review`;
  updateSelectionUi(); applySearchStates(); applyAcceptStates(); await appState.refreshCounts();
}

// A recheck that is running or waiting in the queue gets a visible state and a
// locked button, so one card can never start the same search twice.
export function applySearchStates() {
  document.querySelectorAll('.review-card[data-review-id]').forEach(card => {
    const id = Number(card.dataset.reviewId);
    const active = appState.reviewSearchActive.has(id);
    const queued = !active && appState.reviewSearchQueue.includes(id);
    card.classList.toggle('review-card-searching', active);
    card.classList.toggle('review-card-queued', queued);
    const button = card.querySelector('[data-review-reimport]');
    if (!button) return;
    button.disabled = active || queued;
    if (active) button.title = 'Search in progress...';
    else if (queued) button.title = 'Waiting in the search queue';
  });
  const bulk = document.querySelector('#reviewRecheck');
  if (bulk) {
    const selectedCount = document.querySelectorAll('[data-review-select]:checked').length;
    const busy = appState.reviewSearching || appState.reviewSearchQueue.length > 0;
    bulk.disabled = busy || selectedCount === 0;
    bulk.innerHTML = busy
      ? `<i data-lucide="refresh-cw" class="spin"></i>${appState.reviewSearchQueue.length ? `Queued (${appState.reviewSearchQueue.length})` : 'Rechecking...'}`
      : `<i data-lucide="refresh-cw"></i>Recheck selected${selectedCount ? ` (${selectedCount})` : ''}`;
  }
  const rejectBulk = document.querySelector('#reviewRejectSelected');
  if (rejectBulk) {
    const selectedCount = document.querySelectorAll('[data-review-select]:checked').length;
    rejectBulk.disabled = selectedCount === 0;
    rejectBulk.innerHTML = `<i data-lucide="trash-2"></i>Reject selected${selectedCount ? ` (${selectedCount})` : ''}`;
  }
  icons();
}

// Accepting a source can download/encode for a few seconds.  Every card that
// is being applied gets a busy badge and locked controls, and the open
// comparison view shows the same progress instead of looking frozen.
export function applyAcceptStates() {
  document.querySelectorAll('.review-card[data-review-id]').forEach(card => {
    const id = Number(card.dataset.reviewId);
    const accepting = appState.reviewAccepting.has(id);
    card.classList.toggle('review-card-accepting', accepting);
    card.querySelectorAll('button').forEach(button => { button.disabled = accepting; });
    const preview = card.querySelector('.review-card-preview');
    if (preview) {
      let badge = preview.querySelector('.review-card-accepting-badge');
      if (accepting && !badge) {
        badge = document.createElement('span');
        badge.className = 'review-card-accepting-badge';
        badge.innerHTML = '<i data-lucide="refresh-cw" class="spin"></i>Applying source…';
        preview.appendChild(badge);
      } else if (!accepting && badge) {
        badge.remove();
      }
    }
  });
  const lightbox = document.querySelector('.media-lightbox');
  if (!lightbox) return;
  const busy = appState.reviewAccepting.size > 0;
  lightbox.querySelectorAll('.use-lightbox-candidate, .accept-lightbox-item, .manual-lightbox-source, .reject-lightbox-item').forEach(button => {
    button.disabled = busy;
  });
  const progress = lightbox.querySelector('.media-lightbox-progress');
  if (progress) progress.hidden = !busy;
  icons();
}

export function rememberLocalSearches(ids, result) {
  // Keep the card locked for this session even if the API response did not
  // carry the search summary (for example right after an app update).
  const items = Array.isArray(result.items) ? result.items : [];
  ids.forEach(id => {
    const entry = items.find(item => Number(item.review_item_id) === Number(id)) || {};
    const previous = appState.reviewLocalSearches.get(Number(id)) || {count: 0};
    appState.reviewLocalSearches.set(Number(id), {
      count: Number(previous.count || 0) + 1,
      last_outcome: entry.status || 'unavailable',
      last_message: entry.message || null,
      last_details: {
        provider_diagnostics: entry.provider_diagnostics || [],
        provider_errors: entry.provider_errors || [],
        candidate_count: entry.candidate_count || 0,
      },
      last_at: new Date().toISOString(),
    });
  });
}

export function recheckReviewItems(ids) {
  const unique = [...new Set(ids.map(Number).filter(id => id > 0))]
    .filter(id => !appState.reviewSearchActive.has(id) && !appState.reviewSearchQueue.includes(id));
  if (!unique.length) {
    toast(ids.some(id => Number(id) > 0) ? 'This card is already being searched' : 'Select at least one item', true);
    return;
  }
  const queuedBehind = appState.reviewSearching || appState.reviewSearchQueue.length > 0;
  appState.reviewSearchQueue.push(...unique);
  unique.forEach(id => appState.reviewSelection.delete(id));
  document.querySelectorAll('[data-review-select]').forEach(node => {
    node.checked = appState.reviewSelection.has(Number(node.dataset.reviewSelect));
  });
  if (queuedBehind) toast(`Added to the search queue (${appState.reviewSearchQueue.length})`);
  else if (unique.length > 1) toast(`Searching ${unique.length} cards`);
  applySearchStates();
  drainReviewSearchQueue();
}

export async function drainReviewSearchQueue() {
  if (appState.reviewSearching) return;
  appState.reviewSearching = true;
  applySearchStates();
  try {
    while (appState.reviewSearchQueue.length) {
      const batch = [...new Set(appState.reviewSearchQueue.splice(0, appState.reviewSearchQueue.length))];
      appState.reviewSearchActive = new Set(batch);
      applySearchStates();
      let result = {};
      try {
        const job = await runJob(() => api('/api/v1/review-items/reimport',{method:'POST',body:JSON.stringify({review_item_ids:batch})}));
        result = job.result || {};
        const unavailable = Number(result.unavailable || 0);
        const candidates = Number(result.candidates || 0);
        toast(`Recheck complete: ${Number(result.accepted || 0)} resolved${candidates ? `, ${candidates} source${candidates === 1 ? '' : 's'} to confirm` : ''}, ${Number(result.no_source || 0)} still without a source${unavailable ? `, ${unavailable} unavailable` : ''}`);
      } catch (error) {
        toast(error.message, true);
      }
      rememberLocalSearches(batch, result);
      appState.reviewSearchActive = new Set();
      await appState.refreshCounts().catch(() => {});
      if (appState.currentView === 'review') await showReview();
      applySearchStates();
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    appState.reviewSearching = false;
    appState.reviewSearchActive = new Set();
    applySearchStates();
  }
}

export async function reviewAction(id, action) {
  id = Number(id);
  if (appState.reviewAccepting.has(id)) return;
  appState.reviewAccepting.add(id);
  applyAcceptStates();
  try {
    await api(`/api/v1/review-items/${id}/${action}`,{method:'POST'});
    appState.reviewSelection.delete(id);
    toast(action === 'accept' ? 'File accepted' : 'File rejected');
    await appState.refreshCounts();
    showReview();
  } catch (error) {
    toast(error.message,true);
  } finally {
    appState.reviewAccepting.delete(id);
    applyAcceptStates();
  }
}

export function openMediaInLibrary(mediaId) {
  appState.selectedMedia=null;
  appState.librarySearch=`id:${mediaId}`;
  appState.libraryOffset=0;
  saveViewState('library',{search:appState.librarySearch,offset:0,mediaType:'',selectedMediaId:mediaId,scrollTop:0});
  appState.navigate('library');
}

export function duplicateSideHtml(side, other) {
  const sidePixels = (side.width && side.height) ? (side.width * side.height) : 0;
  const otherPixels = (other.width && other.height) ? (other.width * other.height) : 0;
  const badges = [];
  if (sidePixels && otherPixels && (side.width * side.height) > (other.width * other.height)) {
    badges.push('<span class="badge good">Higher resolution</span>');
  }
  if ((side.file_size || 0) > (other.file_size || 0)) {
    badges.push('<span class="badge">Larger file</span>');
  }
  return `<figure class="duplicate-side"><img src="${esc(side.thumbnail_url)}" alt="Media #${side.id}" data-open-duplicate="${esc(side.content_url)}" data-duplicate-type="${esc(side.type || 'image')}" data-duplicate-title="Media #${side.id}" title="Open full size"><figcaption class="duplicate-meta"><div class="duplicate-meta-info"><strong>Media #${side.id}</strong>${side.author ? `<span class="duplicate-author">${esc(side.author)}</span>` : ''}<small>${side.width || '?'}×${side.height || '?'} · ${appState.formatBytes(side.file_size)}</small>${badges.length ? `<div class="duplicate-badges">${badges.join('')}</div>` : ''}</div><a class="icon-btn open-duplicate-library" href="${libraryHref(side.id)}" target="${libraryTarget()}" rel="noopener" title="Open in Library" aria-label="Open in Library"><i data-lucide="images"></i></a></figcaption></figure>`;
}

