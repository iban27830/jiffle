// Review cards, lightbox, and search-log helpers.
import {api} from '../api.js';
import {formatDateTime} from '../time.js';
import {diagnosticRowsHtml, historyDiagnostics, reviewCardVerdictBadge, sourceOutcomeLabel, sourceVerdictBadges, toast} from './diagnostics.js';
import {runJob} from './jobs.js';
import {esc, icons, safeHref} from './preferences.js';
import {applyAcceptStates, showReview} from './review.js';
import {appState} from './state.js';

// Review queue cards, lightbox, and search-log helpers.
export const reviewReasonLabels = {
  source_required: 'Needs a source', source_candidates: 'Choose a source',
  metadata_update: 'Metadata update', previously_deleted: 'Previously deleted',
};
export function reviewReasonLabel(reason) {
  return reviewReasonLabels[reason] || String(reason || 'Review').replaceAll('_', ' ').replace(/^./, character => character.toUpperCase());
}

export const reviewSearchLabels = {
  no_source: 'Checked · no source', candidates: 'Checked · candidates',
  unavailable: 'Checked · error',
};
export function reviewSearchLabel(search) {
  const label = reviewSearchLabels[search.last_outcome] || 'Checked';
  return Number(search.count) > 1 ? `${label} ×${Number(search.count)}` : label;
}
export function reviewSearchTitle(search) {
  const diagnostics = historyDiagnostics(search.last_details || {});
  const parts = [sourceOutcomeLabel(search.last_outcome, diagnostics)];
  if (search.last_message) parts.push(search.last_message);
  if (search.last_at) parts.push(formatDateTime(search.last_at));
  return parts.join(' · ');
}

export function warnIfReviewSearchApiIsOutdated(items) {
  // A running backend from before the update does not return the per-card
  // search summary, so the persistent lock cannot work until it restarts.
  if (appState.reviewSearchApiWarned) return;
  const candidates = items.filter(item => item.kind !== 'metadata');
  if (!candidates.length || candidates.some(item => Object.prototype.hasOwnProperty.call(item, 'search'))) return;
  appState.reviewSearchApiWarned = true;
  toast('Restart Jiffle to finish the update: the Review search log is not available in this session', true);
}

export function reviewCardHtml(item) {
  const reason = `<span class="review-card-reason">${esc(reviewReasonLabel(item.reason))}</span>`;
  const kindMarker = item.type === 'video' ? '<span class="media-kind-marker">Video</span>' : '';
  const videoFallbackAttr = item.type === 'video' ? ` data-video-fallback="${esc(item.content_url)}"` : '';
  if (item.kind === 'metadata') {
    return `<article class="media-card review-card" data-review-kind="metadata"><div class="review-card-preview" data-open-review-content="${esc(item.content_url)}" data-review-type="${esc(item.type || 'image')}" title="Open full size"><img loading="lazy" src="${esc(item.thumbnail_url)}" alt=""${videoFallbackAttr}>${reason}${kindMarker}</div><div class="review-card-actions"><button type="button" class="icon-btn" data-open-review-content="${esc(item.content_url)}" data-review-type="${esc(item.type || 'image')}" data-review-title="Media #${item.media_id}" title="Open full size"><i data-lucide="maximize-2"></i></button><button type="button" class="icon-btn good" data-accept-metadata="${item.suggestion_id}" title="Apply metadata"><i data-lucide="check"></i></button><button type="button" class="icon-btn danger" data-reject-metadata="${item.suggestion_id}" title="Ignore"><i data-lucide="trash-2"></i></button></div></article>`;
  }
  const selected = appState.reviewSelection.has(item.id) ? ' checked' : '';
  const candidateCount = (item.source_candidates || []).length;
  const accepting = appState.reviewAccepting.has(Number(item.id));
  // The server keeps the searched state; the local map covers a search that
  // just finished while an older backend has not been restarted yet.
  const search = (item.search && Number(item.search.count || 0) > 0)
    ? item.search
    : (appState.reviewLocalSearches.get(Number(item.id)) || {});
  const searched = Number(search.count || 0) > 0;
  const found = candidateCount > 0 || search.last_outcome === 'accepted';
  // Every card is searched once by its import, so the badges always describe
  // that search. Only a manual recheck gets the extra "rechecked" outline, so
  // the marker still means "a search was run again after the import". The
  // badges combine "found", "needs sign-in", "anonymous only", "source error",
  // and "nothing found", and name the affected providers, so a card can be
  // understood without opening the log. The recheck button stays enabled
  // because a source may have appeared since.
  const rechecked = searched && search.origin !== 'import';
  const diagnostics = historyDiagnostics(search.last_details || {});
  const cardBadge = searched
    ? reviewCardVerdictBadge({found, count:candidateCount, diagnostics, outcome:search.last_outcome})
    : (found ? reviewCardVerdictBadge({found, count:candidateCount}) : '');
  const verdictBadges = cardBadge
    ? `<span class="review-card-badges" title="${esc(reviewSearchTitle(search))}">${cardBadge}</span>`
    : '';
  const recheckTitle = found
    ? 'Search again - a new source may have appeared since'
    : 'Run the source search again';
  const recheck = `<button type="button" class="icon-btn" data-review-reimport="${item.id}" title="${esc(recheckTitle)}"><i data-lucide="refresh-cw"></i></button>`;
  // Every card can open its log: a card with no recheck still shows the search
  // the import itself ran, so the button is not limited to already-checked cards.
  const log = `<button type="button" class="icon-btn" data-review-log="${item.id}" title="View the search results for this card"><i data-lucide="scroll-text"></i></button>`;
  // A card stays visibly busy while its source is being applied, so a slow
  // accept cannot be mistaken for "nothing happened" and clicked again.
  const acceptingBadge = accepting ? '<span class="review-card-accepting-badge"><i data-lucide="refresh-cw" class="spin"></i>Applying source…</span>' : '';
  const cardClass = ['media-card', 'review-card', found ? 'review-card-source-found' : '', rechecked ? 'review-card-already-searched' : '', accepting ? 'review-card-accepting' : ''].filter(Boolean).join(' ');
  return `<article class="${cardClass}" data-review-kind="candidate" data-review-id="${item.id}"><div class="review-card-preview" data-open-review="${item.id}" title="Open full size"><img loading="lazy" src="${esc(item.thumbnail_url)}" alt=""${videoFallbackAttr}>${reason}${kindMarker}${verdictBadges}${acceptingBadge}<label class="review-card-select" title="Select for recheck"><input type="checkbox" data-review-select="${item.id}"${selected}></label></div><div class="review-card-actions"><button type="button" class="icon-btn" data-open-review="${item.id}" title="Open full size to choose a source"><i data-lucide="maximize-2"></i></button>${recheck}${log}<button type="button" class="icon-btn danger" data-review-reject="${item.id}" title="Reject"><i data-lucide="trash-2"></i></button></div></article>`;
}

export function lightboxCandidateMedia(candidate) {
  const source = candidate.content_url || candidate.thumbnail_url;
  if (candidate.media_type === 'video') {
    return `<video src="${esc(source)}" controls playsinline preload="metadata"></video>`;
  }
  return `<img src="${esc(source)}" alt="" loading="lazy">`;
}

export function candidateTagChips(values, extraClass = '') {
  const tags = (Array.isArray(values) ? values : []).map(value => String(value).trim()).filter(Boolean);
  if (!tags.length) return '';
  return `<div class="candidate-tag-list">${tags.map(tag => `<span class="candidate-tag${extraClass}">${esc(tag)}</span>`).join('')}</div>`;
}

export function lightboxCandidateInfo(candidate) {
  const metadata = candidate.source_metadata || {};
  const heading = [candidate.provider, metadata.remote_id ? `#${metadata.remote_id}` : ''].filter(Boolean).join(' ');
  // The side panel repeats every fact that helps tell similar candidates apart:
  // author, size, match quality, source domain, tags, and characters.
  const facts = [];
  if (candidate.width || candidate.height) facts.push(['Size', `${candidate.width || '?'}×${candidate.height || '?'}`]);
  if (candidate.file_size) facts.push(['File size', appState.formatBytes(candidate.file_size)]);
  if (candidate.match_method) facts.push(['Match', String(candidate.match_method).replaceAll('_', ' ')]);
  if (candidate.confidence != null) facts.push(['Confidence', `${Math.round(Number(candidate.confidence))}%`]);
  if (metadata.domain) facts.push(['Source', metadata.domain]);
  if (metadata.parent_id) facts.push(['Parent', String(metadata.parent_id)]);
  if (metadata.content_md5) facts.push(['MD5', String(metadata.content_md5)]);
  const factRows = facts.map(([label, value]) => `<div class="candidate-fact"><span>${esc(label)}</span><strong title="${esc(value)}">${esc(value)}</strong></div>`).join('');
  const tags = candidateTagChips(metadata.tags);
  const characters = candidateTagChips(metadata.character_tags, ' candidate-tag-character');
  // Every candidate keeps a link to the page it was taken from, so the match can be
  // checked in the original gallery before it is confirmed.
  const link = metadata.canonical_url
    ? `<a class="compare-source-link" href="${safeHref(metadata.canonical_url)}" target="_blank" rel="noopener" title="Open the page this candidate was taken from"><i data-lucide="external-link"></i>Open source${metadata.domain ? ` on ${esc(metadata.domain)}` : ''}</a>`
    : '';
  return `<div class="candidate-head"><strong>${esc(heading || 'Source candidate')}</strong><span class="candidate-author">${metadata.author ? esc(metadata.author) : 'Unknown author'}</span></div>` +
    (factRows ? `<div class="candidate-facts">${factRows}</div>` : '') +
    (tags ? `<section class="candidate-section"><span class="candidate-section-label">Tags</span><div class="candidate-tags-scroll">${tags}</div></section>` : '') +
    (characters ? `<section class="candidate-section"><span class="candidate-section-label">Characters</span><div class="candidate-tags-scroll">${characters}</div></section>` : '') +
    (link ? `<div class="candidate-footer">${link}</div>` : '');
}

// The accept response says whether the file merged into an existing library
// item or was queued for a duplicate decision, so the user is told what
// actually happened instead of a generic "applied".
export function acceptOutcomeMessage(result, fallback) {
  const outcome = result && result.outcome;
  if (outcome === 'merged') {
    const target = Number(result.duplicate_of ?? result.media_item_id);
    return Number.isInteger(target) && target > 0 ? `Already in library — merged into #${target}` : 'Already in library';
  }
  if (outcome === 'duplicate_pending') {
    const target = Number(result.duplicate_of);
    return Number.isInteger(target) && target > 0 ? `Added to Duplicates — possible duplicate of #${target}` : 'Added to Duplicates';
  }
  return fallback;
}

export function openMediaLightbox({contentUrl, type = 'image', title = '', candidates = [], reviewId = null, onPrevReview = null, onNextReview = null, onAdvanceReview = null}) {
  appState.closeActiveLightbox?.();
  const media = type === 'video'
    ? `<video src="${esc(contentUrl)}" controls autoplay playsinline></video>`
    : `<img src="${esc(contentUrl)}" alt="">`;
  const reviewNav = (onPrevReview || onNextReview)
    ? '<button type="button" class="icon-btn prev-review-item" title="Previous review card"><i data-lucide="chevron-left"></i></button><button type="button" class="icon-btn next-review-item" title="Next review card"><i data-lucide="chevron-right"></i></button>'
    : '';
  const manual = reviewId ? `<button type="button" class="btn manual-lightbox-source"><i data-lucide="link"></i>Add source URL</button>` : '';
  const sourceForm = reviewId
    ? '<form class="lightbox-source-form" hidden><input class="control lightbox-source-input" type="url" placeholder="https://..." required><button type="submit" class="btn primary"><i data-lucide="check"></i>Apply source</button><button type="button" class="btn cancel-lightbox-source">Cancel</button></form>'
    : '';
  // A card with candidates opens as a side-by-side comparison: the staged file on the
  // left, the selected candidate in the middle, and its details on the right, switched
  // with the arrows or keyboard. Both image panes stay equal so neither is favoured.
  const compare = Boolean(reviewId && candidates.length);
  const body = compare
    ? `<div class="compare-grid"><section class="compare-pane compare-mine"><header><span>Your file</span></header><div class="compare-media">${media}</div></section><section class="compare-pane compare-candidate"><header><span>Source candidate</span><span class="compare-position"></span></header><div class="compare-media"><div class="compare-candidate-media"></div><button type="button" class="compare-nav compare-prev" title="Previous candidate"><i data-lucide="chevron-left"></i></button><button type="button" class="compare-nav compare-next" title="Next candidate"><i data-lucide="chevron-right"></i></button></div></section><aside class="compare-candidate-info" aria-label="Candidate details"></aside></div>`
    : `<div class="media-lightbox-body">${media}</div>`;
  // Accepting is only offered inside the opened preview so a card click can never
  // confirm a file without the source the user meant to keep.
  const actions = reviewId
    ? `<div class="media-lightbox-actions"><button type="button" class="btn danger reject-lightbox-item" title="Reject and delete this staged file"><i data-lucide="trash-2"></i>Reject</button><span class="media-lightbox-progress" hidden><i data-lucide="refresh-cw" class="spin"></i>Applying source…</span><button type="button" class="btn accept-lightbox-item" title="Keep the staged file and do not use any of the listed source candidates"><i data-lucide="check"></i>Accept without choosing a source</button>${compare ? '<button type="button" class="btn primary use-lightbox-candidate"><i data-lucide="check"></i>Use this source</button>' : ''}</div>`
    : '';
  const node = document.createElement('div');
  node.className = `media-lightbox${compare ? ' media-lightbox-compare' : ''}`;
  node.innerHTML = `<div class="media-lightbox-backdrop" data-close></div><figure class="media-lightbox-window"><div class="media-lightbox-head"><strong>${esc(title)}</strong>${reviewNav}${manual}<a class="icon-btn" href="${esc(contentUrl)}" target="_blank" rel="noopener" title="Open in a new tab"><i data-lucide="external-link"></i></a><button type="button" class="icon-btn" data-close title="Close"><i data-lucide="x"></i></button></div>${sourceForm}${body}${actions}</figure>`;
  document.body.appendChild(node);
  let index = 0;
  const close = () => { if (appState.closeActiveLightbox === close) appState.closeActiveLightbox = null; node.remove(); document.removeEventListener('keydown', onKey); };
  appState.closeActiveLightbox = close;
  const prevReviewBtn = node.querySelector('.prev-review-item');
  if (prevReviewBtn) {
    prevReviewBtn.disabled = !onPrevReview;
    prevReviewBtn.onclick = () => onPrevReview?.();
  }
  const nextReviewBtn = node.querySelector('.next-review-item');
  if (nextReviewBtn) {
    nextReviewBtn.disabled = !onNextReview;
    nextReviewBtn.onclick = () => onNextReview?.();
  }
  const openNextReviewItem = nextItem => {
    if (!nextItem) return;
    if (typeof nextItem === 'function') { nextItem(); return; }
    const nextTrigger = nextItem.id != null ? document.querySelector(`.review-card-preview[data-open-review="${nextItem.id}"], [data-open-review="${nextItem.id}"]`) : null;
    if (nextTrigger) {
      nextTrigger.click();
    } else {
      openMediaLightbox({
        contentUrl: nextItem.content_url || nextItem.contentUrl,
        type: nextItem.type || 'image',
        title: nextItem.original_name || nextItem.title || '',
        candidates: nextItem.source_candidates || nextItem.candidates || [],
        reviewId: nextItem.id ?? nextItem.reviewId ?? null,
        onPrevReview: nextItem.onPrevReview || null,
        onNextReview: nextItem.onNextReview || null,
        onAdvanceReview: nextItem.onAdvanceReview || null,
      });
    }
  };
  const useButton = node.querySelector('.use-lightbox-candidate');
  const showCandidate = () => {
    if (!compare) return;
    const candidate = candidates[index];
    node.querySelector('.compare-position').textContent = `${index + 1} / ${candidates.length}`;
    node.querySelector('.compare-candidate-media').innerHTML = lightboxCandidateMedia(candidate);
    node.querySelector('.compare-candidate-info').innerHTML = lightboxCandidateInfo(candidate);
    if (useButton) useButton.dataset.candidateId = candidate.id;
    node.querySelector('.compare-prev').disabled = candidates.length < 2;
    node.querySelector('.compare-next').disabled = candidates.length < 2;
    icons();
  };
  const step = delta => { if (!compare) return; index = (index + delta + candidates.length) % candidates.length; showCandidate(); };
  const onKey = event => {
    if (event.key === 'Escape') close();
    else if (event.target?.closest?.('input, textarea, select')) return;
    else if (compare && event.key === 'ArrowLeft') step(-1);
    else if (compare && event.key === 'ArrowRight') step(1);
    else if (!compare && event.key === 'ArrowLeft' && onPrevReview) onPrevReview();
    else if (!compare && event.key === 'ArrowRight' && onNextReview) onNextReview();
  };
  document.addEventListener('keydown', onKey);
  node.querySelectorAll('[data-close]').forEach(element => element.onclick = close);
  const sourceFormNode = node.querySelector('.lightbox-source-form');
  const sourceInputNode = node.querySelector('.lightbox-source-input');
  node.querySelectorAll('.manual-lightbox-source').forEach(element => element.onclick = () => {
    if (!sourceFormNode) return;
    sourceFormNode.hidden = !sourceFormNode.hidden;
    if (!sourceFormNode.hidden) sourceInputNode?.focus();
  });
  const cancelSourceBtn = node.querySelector('.cancel-lightbox-source');
  if (cancelSourceBtn && sourceFormNode) {
    cancelSourceBtn.onclick = () => {
      sourceFormNode.hidden = true;
      if (sourceInputNode) sourceInputNode.value = '';
    };
  }
  if (sourceFormNode) {
    sourceFormNode.onsubmit = async event => {
      event.preventDefault();
      const url = sourceInputNode ? sourceInputNode.value.trim() : '';
      if (!url) return;
      const id = Number(reviewId);
      if (appState.reviewAccepting.has(id)) return;
      const nextItem = onAdvanceReview ? onAdvanceReview() : null;
      appState.reviewAccepting.add(id);
      applyAcceptStates();
      let resolved = false;
      try {
        const job = await runJob(() => api(`/api/v1/review-items/${reviewId}/source`,{method:'POST',body:JSON.stringify({url})}));
        appState.reviewSelection.delete(id);
        resolved = true;
        toast(acceptOutcomeMessage(job && job.result, 'Source applied'));
      } catch(error) {
        toast(error.message,true);
      } finally {
        appState.reviewAccepting.delete(id);
        applyAcceptStates();
        if (resolved) {
          close();
          await appState.refreshCounts().catch(() => {});
          if (appState.currentView === 'review') await showReview();
          openNextReviewItem(nextItem);
        }
      }
    };
  }
  if (compare) {
    node.querySelector('.compare-prev').onclick = () => step(-1);
    node.querySelector('.compare-next').onclick = () => step(1);
    showCandidate();
  }
  // One in-flight accept per review item: the buttons lock and the card shows a
  // busy badge until the server finishes, so repeated clicks cannot queue
  // duplicate requests against an already-resolved review.
  const accept = async (url, successMessage) => {
    const id = Number(reviewId);
    if (appState.reviewAccepting.has(id)) return;
    const nextItem = onAdvanceReview ? onAdvanceReview() : null;
    appState.reviewAccepting.add(id);
    applyAcceptStates();
    let resolved = false;
    try {
      const result = await api(url, {method:'POST'});
      appState.reviewSelection.delete(id);
      resolved = true;
      toast(acceptOutcomeMessage(result, successMessage));
    } catch(error) {
      toast(error.message, true);
    } finally {
      appState.reviewAccepting.delete(id);
      applyAcceptStates();
      close();
      await appState.refreshCounts().catch(() => {});
      if (appState.currentView === 'review') await showReview();
      if (resolved) openNextReviewItem(nextItem);
    }
  };
  node.querySelectorAll('.use-lightbox-candidate').forEach(element => element.onclick = () => {
    const candidateId = element.dataset.candidateId;
    if (candidateId) accept(`/api/v1/review-items/${reviewId}/source-candidates/${candidateId}/accept`, 'Source selected');
  });
  node.querySelectorAll('.accept-lightbox-item').forEach(element => element.onclick = () => {
    if (candidates.length && !confirm(`This file has ${candidates.length} source candidate${candidates.length === 1 ? '' : 's'}. Accept it anyway without choosing one?`)) return;
    accept(`/api/v1/review-items/${reviewId}/accept`, 'File accepted');
  });
  node.querySelectorAll('.reject-lightbox-item').forEach(element => element.onclick = () => {
    accept(`/api/v1/review-items/${reviewId}/reject`, 'File rejected');
  });
  icons();
}

export function reviewAttemptHtml(attempt, latest = false) {
  const details = attempt.details || {};
  const diagnostics = historyDiagnostics(details);
  const candidateCount = Number(details.candidate_count || 0);
  const found = attempt.outcome === 'candidates' || attempt.outcome === 'accepted';
  const outcome = found
    ? (attempt.outcome === 'accepted' ? 'Source found and verified' : 'Source candidates found')
    : sourceOutcomeLabel(attempt.outcome, diagnostics);
  const badges = sourceVerdictBadges({found, count:candidateCount, diagnostics, outcome:attempt.outcome});
  const facts = [];
  if (candidateCount) facts.push(`${candidateCount} candidate${candidateCount === 1 ? '' : 's'} downloaded`);
  if (details.provider) facts.push(`Provider: ${details.provider}`);
  if (details.source_url) facts.push(details.source_url);
  const message = attempt.message ? `<p>${esc(attempt.message)}</p>` : '';
  const diagnosticsBlock = diagnostics.length
    ? `<details class="history-diagnostics"${latest ? ' open' : ''}><summary>Provider details (${diagnostics.length})</summary><ul>${diagnosticRowsHtml(diagnostics)}</ul></details>`
    : '';
  // Older rechecks stay collapsed so the newest answer is the one in view.
  return `<details class="review-log-entry"${latest ? ' open' : ''}><summary><strong>${esc(outcome)}</strong>${badges ? `<span class="source-badges">${badges}</span>` : ''}<time>${esc(formatDateTime(attempt.created_at))}</time></summary>${facts.length ? `<small>${esc(facts.join(' · '))}</small>` : ''}${message}${diagnosticsBlock}</details>`;
}

export function openReviewSearchLog(reviewId, title = 'Search results') {
  appState.closeActiveLightbox?.();
  const node = document.createElement('div');
  node.className = 'media-lightbox review-log-lightbox';
  node.innerHTML = `<div class="media-lightbox-backdrop" data-close></div><figure class="media-lightbox-window review-log-window"><div class="media-lightbox-head"><strong>${esc(title)}</strong><button type="button" class="icon-btn" data-close title="Close"><i data-lucide="x"></i></button></div><div class="review-log-body"><div class="empty">Loading...</div></div></figure>`;
  document.body.appendChild(node);
  const close = () => { if (appState.closeActiveLightbox === close) appState.closeActiveLightbox = null; node.remove(); document.removeEventListener('keydown', onKey); };
  appState.closeActiveLightbox = close;
  const onKey = event => { if (event.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  node.querySelectorAll('[data-close]').forEach(element => element.onclick = close);
  icons();
  api(`/api/v1/review-items/${reviewId}/search-log`).then(data => {
    if (!node.isConnected) return;
    const items = data.items || [];
    node.querySelector('.review-log-body').innerHTML = items.length
      ? items.map((item, index) => reviewAttemptHtml(item, index === items.length - 1)).join('')
      : '<div class="empty">No searches were recorded for this card.</div>';
    icons();
  }).catch(error => {
    if (!node.isConnected) return;
    node.querySelector('.review-log-body').innerHTML = `<div class="empty">${esc(error.message)}</div>`;
  });
}

