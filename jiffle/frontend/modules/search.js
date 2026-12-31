// Tag chips, tag editing, search autocomplete, and token highlighting.
import {api} from '../api.js';
import {parseLibrarySearch, toggleSearchTerm, withAuthorFilter} from '../library_search.js';
import {applySearchTokenSuggestion, normalizeTagInput, searchTokenSuggestionQuery, suggestionQuery} from '../tag_input.js';
import {loadShelvesCatalog, nextDefaultShelfColor, shelfDotsHtml, shelfToken} from './core.js';
import {toast} from './diagnostics.js';
import {showLibrary} from './library.js';
import {esc, icons} from './preferences.js';
import {attachShelfCombo, resolveOrCreateShelf, shelfComboHtml} from './shelves.js';
import {appState} from './state.js';
import {renderSearchBackdrop} from './ui-helpers.js';

// Tag chips, tag input, search autocomplete, and search highlighting.
export function tagHtml(tag, manual = false) {
  const parsed = parseLibrarySearch(appState.librarySearch);
  const tagLower = String(tag ?? '').toLowerCase();
  const included = parsed.includedTags.some(t => t.toLowerCase() === tagLower);
  const excluded = parsed.excludedTags.some(t => t.toLowerCase() === tagLower);
  const state = included ? ' included' : excluded ? ' excluded' : '';
  const remove = manual ? `<button type="button" class="tag-remove" data-remove-tag="${esc(tag)}" title="Remove tag"><i data-lucide="x"></i></button>` : '';
  return `<span class="tag tag-filter${state}${manual ? ' manual' : ''}" data-include-tag="${esc(tag)}" role="button" tabindex="0" title="${manual ? 'Manual tag - click to add to search' : 'Add to search'}">${esc(tag)}${remove}<button type="button" class="tag-exclude" data-exclude-tag="${esc(tag)}" title="Exclude from search"><i data-lucide="circle-minus"></i></button></span>`;
}

export function authorHtml(author) {
  if (!author) return '<span class="muted-value">Unknown author</span>';
  const selectedAuthors = parseLibrarySearch(appState.librarySearch).authors;
  return author.split(',').map(value => value.trim()).filter(Boolean).map(value => {
    const selected = selectedAuthors.some(a => a.toLowerCase() === value.toLowerCase()) ? ' included' : '';
    return `<button type="button" class="tag tag-filter author-filter${selected}" data-include-author="${esc(value)}" title="Search by author">${esc(value)}</button>`;
  }).join('');
}

export function bindAuthorFilters(container = document) {
  container.querySelectorAll('[data-include-author]').forEach(node => {
    node.onclick = () => applyAuthorFilter(node.dataset.includeAuthor);
  });
}

export function applyAuthorFilter(author) {
  const input = document.querySelector('#search');
  if (!input) return;
  appState.librarySearch = withAuthorFilter(input.value.trim(), author);
  input.value = appState.librarySearch;
  renderSearchBackdrop(input, document.querySelector('#searchBackdrop'));
  appState.libraryOffset = 0;
  if (appState.reloadLibrary) appState.reloadLibrary(); else showLibrary();
}

export function appendSearchTerm(term) {
  const input = document.querySelector('#search');
  if (!input) return;
  appState.librarySearch = toggleSearchTerm(input.value.trim(), term);
  input.value = appState.librarySearch;
  renderSearchBackdrop(input, document.querySelector('#searchBackdrop'));
  appState.libraryOffset = 0;
  if (appState.reloadLibrary) appState.reloadLibrary(); else showLibrary();
}

export function shelvesSectionHtml(media) {
  const mediaShelves = Array.isArray(media.shelves) ? media.shelves : [];
  const parsed = parseLibrarySearch(appState.librarySearch);
  const chips = mediaShelves.length
    ? mediaShelves.map(s => {
      const token = shelfToken(s);
      const tokenLower = token.toLowerCase();
      const nameLower = String(s.name || '').toLowerCase();
      const included = parsed.shelves.some(val => val.toLowerCase() === tokenLower || val.toLowerCase() === nameLower);
      const excluded = parsed.excludedShelves.some(val => val.toLowerCase() === tokenLower || val.toLowerCase() === nameLower);
      const state = included ? ' included' : excluded ? ' excluded' : '';
      return `<span class="tag tag-filter shelf-chip${state}" style="--shelf-color:${esc(s.color)}" data-shelf-token="${esc(token)}" data-shelf-id="${s.id}" role="button" tabindex="0" title="${esc(`Filter by shelf:${token} (Shift+click to exclude)`)}"><label class="shelf-chip-color" title="Change shelf color"><span class="shelf-dot-inline" style="--shelf-color:${esc(s.color)}"></span><input type="color" class="shelf-chip-color-picker" data-patch-shelf-color="${s.id}" value="${esc(s.color)}"></label><span class="shelf-chip-name">${esc(s.name)}</span><button type="button" class="tag-remove shelf-chip-remove" data-remove-media-shelf="${s.id}" title="Remove from shelf"><i data-lucide="x"></i></button></span>`;
    }).join('')
    : '<span class="muted-value">No shelves</span>';
  return `<div class="field shelves-section"><label title="Personal shelves with custom colors">Shelves</label><div class="tags shelf-chips">${chips}</div><div class="shelf-inspector-controls"><div class="shelf-inspector-row">${shelfComboHtml({idPrefix: 'inspectorShelf', placeholder: 'Shelf...', title: 'Select an existing shelf or type a new name'})}<button id="inspectorAddShelfBtn" type="button" class="icon-btn" title="Add to shelf (creates shelf if new)"><i data-lucide="plus"></i></button></div></div></div>`;
}

export function updateCardShelfDotsInDom(mediaId, shelves) {
  const cardPreview = document.querySelector(`.media-card[data-id="${mediaId}"] .media-card-preview`);
  if (!cardPreview) return;
  cardPreview.querySelector('.shelf-dots')?.remove();
  const dotsHtml = shelfDotsHtml(shelves);
  if (dotsHtml) cardPreview.insertAdjacentHTML('beforeend', dotsHtml);
}



export function renderShelvesSection(media) {
  const pane = document.querySelector('#inspector');
  const section = pane?.querySelector('.shelves-section');
  if (!pane || !section) return;
  section.outerHTML = shelvesSectionHtml(media);
  bindShelvesSection(pane, media);
  icons();
}

export function bindShelvesSection(pane, media) {
  if (!pane || !media) return;
  pane.querySelectorAll('[data-shelf-token]').forEach(chip => {
    chip.onclick = event => {
      if (event.target.closest('.shelf-chip-color') || event.target.closest('[data-remove-media-shelf]')) return;
      const token = chip.dataset.shelfToken;
      appendSearchTerm(event.shiftKey ? `-shelf:${token}` : `shelf:${token}`);
    };
    chip.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') {
        if (event.target.closest('.shelf-chip-color') || event.target.closest('[data-remove-media-shelf]')) return;
        event.preventDefault();
        appendSearchTerm(`shelf:${chip.dataset.shelfToken}`);
      }
    };
  });
  pane.querySelectorAll('.shelf-chip-color').forEach(label => {
    label.onclick = event => event.stopPropagation();
  });
  pane.querySelectorAll('[data-patch-shelf-color]').forEach(picker => {
    picker.onchange = async event => {
      event.stopPropagation();
      const shelfId = Number(picker.dataset.patchShelfColor);
      const color = event.target.value;
      try {
        const res = await api(`/api/v1/shelves/${shelfId}`, {method: 'PATCH', body: JSON.stringify({color})});
        await loadShelvesCatalog();
        if (appState.selectedMedia && Number(appState.selectedMedia.id) === Number(media.id)) {
          appState.selectedMedia.shelves = (appState.selectedMedia.shelves || []).map(s => Number(s.id) === shelfId ? {...s, color: res.shelf.color} : s);
          renderShelvesSection(appState.selectedMedia);
          updateCardShelfDotsInDom(appState.selectedMedia.id, appState.selectedMedia.shelves);
        }
        appState.syncLibraryShelfSelects?.();
        renderSearchBackdrop(document.querySelector('#search'), document.querySelector('#searchBackdrop'));
        toast(`Updated color for ${res.shelf.name}`);
      } catch (error) { toast(error.message, true); }
    };
  });
  pane.querySelectorAll('[data-remove-media-shelf]').forEach(btn => {
    btn.onclick = async event => {
      event.stopPropagation();
      const shelfId = Number(btn.dataset.removeMediaShelf);
      try {
        const res = await api('/api/v1/shelves/items', {method: 'POST', body: JSON.stringify({media_ids: [media.id], shelf_ids: [shelfId], action: 'remove'})});
        if (Array.isArray(res.shelves)) appState.shelvesCatalog = res.shelves;
        const updatedShelves = res.media_shelves?.[String(media.id)] || [];
        if (appState.selectedMedia && Number(appState.selectedMedia.id) === Number(media.id)) {
          appState.selectedMedia.shelves = updatedShelves;
          renderShelvesSection(appState.selectedMedia);
        }
        updateCardShelfDotsInDom(media.id, updatedShelves);
        appState.syncLibraryShelfSelects?.();
        toast('Removed from shelf');
      } catch (error) { toast(error.message, true); }
    };
  });
  const assignedIds = new Set((media.shelves || []).map(s => Number(s.id)));
  const assignInspectorShelf = async () => {
    const name = inspectorCombo?.getName() || '';
    if (!name) { toast('Enter or select a shelf', true); inspectorCombo?.input.focus(); return; }
    const color = inspectorCombo?.getColor() || nextDefaultShelfColor();
    try {
      const resolved = await resolveOrCreateShelf(name, color);
      if (!resolved?.shelf) return;
      const res = await api('/api/v1/shelves/items', {method: 'POST', body: JSON.stringify({media_ids: [media.id], shelf_ids: [resolved.shelf.id], action: 'add'})});
      if (Array.isArray(res.shelves)) appState.shelvesCatalog = res.shelves;
      const updatedShelves = res.media_shelves?.[String(media.id)] || [];
      if (appState.selectedMedia && Number(appState.selectedMedia.id) === Number(media.id)) {
        appState.selectedMedia.shelves = updatedShelves;
        renderShelvesSection(appState.selectedMedia);
      }
      updateCardShelfDotsInDom(media.id, updatedShelves);
      appState.syncLibraryShelfSelects?.();
      if (res.added === 0 && res.already_present > 0) {
        toast(`Already on shelf: ${resolved.shelf.name}`, 'warn');
      } else {
        toast(`Assigned to shelf: ${resolved.shelf.name}`);
      }
    } catch (error) { toast(error.message, true); }
  };
  const inspectorCombo = attachShelfCombo(pane.querySelector('#inspectorShelfCombo'), {
    getExcludeIds: () => assignedIds,
    onPick: () => assignInspectorShelf(),
    onSubmit: () => assignInspectorShelf(),
  });
  const addBtn = pane.querySelector('#inspectorAddShelfBtn');
  if (addBtn) addBtn.onclick = assignInspectorShelf;
}

export function tagsSectionHtml(media) {
  const manual = new Set(media.manual_tags || []);
  const chips = media.tags.map(tag => tagHtml(tag, manual.has(tag))).join('') || 'No tags';
  return `<details class="tag-section field" open><summary><span>Tags</span><span class="badge">${media.tags.length}</span></summary>`
    + `<div class="tag-scroll"><div class="tags">${chips}</div></div>`
    + '<div class="tag-add"><input id="tagAddInput" class="control" placeholder="Add tag..." autocomplete="off" spellcheck="false" maxlength="200"><div id="tagSuggest" class="tag-suggest" hidden></div></div>'
    + '</details>';
}

export function bindTagChips(container) {
  container.querySelectorAll('[data-include-tag]').forEach(node => {
    const include = () => appendSearchTerm(node.dataset.includeTag);
    node.onclick = event => { if (!event.target.closest('[data-exclude-tag]') && !event.target.closest('[data-remove-tag]')) include(); };
    node.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); include(); } };
  });
  container.querySelectorAll('[data-exclude-tag]').forEach(node => node.onclick = event => { event.stopPropagation(); appendSearchTerm(`-${node.dataset.excludeTag}`); });
  container.querySelectorAll('[data-remove-tag]').forEach(node => node.onclick = event => { event.stopPropagation(); removeMediaTag(node.dataset.removeTag); });
}

export function bindTagSection(pane, media) {
  bindTagChips(pane);
  attachTagInput(pane.querySelector('#tagAddInput'), pane.querySelector('#tagSuggest'), media.id);
}

export function renderTagSection(media) {
  const pane = document.querySelector('#inspector');
  const section = pane?.querySelector('.tag-section');
  if (!pane || !section) return;
  section.outerHTML = tagsSectionHtml(media);
  bindTagSection(pane, media);
  icons();
}

export function applyTagChange(media) {
  if (!appState.selectedMedia || Number(appState.selectedMedia.id) !== Number(media.id)) return;
  appState.selectedMedia = media;
  renderTagSection(media);
}

export async function addMediaTag(mediaId, rawTag, input, suggest) {
  const tag = normalizeTagInput(rawTag);
  if (!tag) { toast('Enter a valid tag', true); return; }
  try {
    const media = await api(`/api/v1/media/${mediaId}/tags`, {method:'POST', body: JSON.stringify({tag})});
    if (input) input.value = '';
    if (suggest) { suggest.hidden = true; suggest.innerHTML = ''; }
    applyTagChange(media);
    const added = media.tag_change?.added !== false;
    const label = media.tag_change?.tag || tag;
    toast(added ? `Added tag: ${label}` : `Already tagged: ${label}`, added ? false : 'warn');
  } catch (error) { toast(error.message, true); }
}

export async function removeMediaTag(tag) {
  if (!appState.selectedMedia) return;
  const mediaId = appState.selectedMedia.id;
  try {
    const media = await api(`/api/v1/media/${mediaId}/tags?tag=${encodeURIComponent(tag)}`, {method:'DELETE'});
    applyTagChange(media);
    toast(`Removed tag: ${tag}`);
  } catch (error) { toast(error.message, true); }
}



export const escapeHtml = esc;

export function attachTagInput(input, suggest, mediaId) {
  if (!input || !suggest) return;
  let items = [];
  let active = -1;
  let timer = null;
  const close = () => { clearTimeout(timer); suggest.hidden = true; suggest.innerHTML = ''; items = []; active = -1; };
  const pick = tag => { close(); addMediaTag(mediaId, tag, input, suggest); };
  const renderItems = () => {
    if (!items.length) { close(); return; }
    suggest.innerHTML = items.map((item, index) => {
      const label = item.matched_alias
        ? `${escapeHtml(item.tag)} <span class="muted">← ${escapeHtml(item.matched_alias)} (${Number(item.count || 0)})</span>`
        : escapeHtml(item.tag);
      return `<button type="button" class="tag-suggest-item${index === active ? ' active' : ''}" data-tag="${escapeHtml(item.tag)}" data-tag-suggest="${escapeHtml(item.tag)}"><span>${label}</span><small>${item.count}</small></button>`;
    }).join('');
    suggest.hidden = false;
    suggest.querySelectorAll('.tag-suggest-item').forEach((node, index) => { node.onmousedown = event => { event.preventDefault(); pick(items[index].tag); }; });
  };
  const request = async prefix => {
    const token = ++appState.tagSuggestToken;
    try {
      const data = await api(`/api/v1/tags?q=${encodeURIComponent(prefix)}&limit=20`);
      if (token !== appState.tagSuggestToken) return;
      items = data.items || []; active = -1; renderItems();
    } catch { close(); }
  };
  input.oninput = () => {
    const prefix = suggestionQuery(input.value);
    clearTimeout(timer);
    if (!prefix) { close(); return; }
    timer = setTimeout(() => request(prefix), 150);
  };
  input.onkeydown = event => {
    if (event.key === 'ArrowDown' && items.length) { event.preventDefault(); active = (active + 1) % items.length; renderItems(); }
    else if (event.key === 'ArrowUp' && items.length) { event.preventDefault(); active = (active - 1 + items.length) % items.length; renderItems(); }
    else if (event.key === 'Escape') { close(); }
    else if (event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation();
      if (active >= 0 && items[active]) pick(items[active].tag);
      else addMediaTag(mediaId, input.value, input, suggest);
    }
  };
  input.onblur = () => setTimeout(close, 120);
}

export function attachSearchAutocomplete(input, suggest, onPick) {
  if (!input || !suggest) return;
  let items = [];
  let active = -1;
  let timer = null;
  const close = () => { clearTimeout(timer); suggest.hidden = true; suggest.innerHTML = ''; items = []; active = -1; };
  const pick = tag => {
    close();
    input.value = applySearchTokenSuggestion(input.value, tag, input.selectionStart);
    input.focus();
    onPick?.(tag);
  };
  const renderItems = () => {
    if (!items.length) { close(); return; }
    const {negated} = searchTokenSuggestionQuery(input.value, input.selectionStart);
    suggest.innerHTML = items.map((item, index) => {
      const dot = item.kind === 'shelf' && item.color
        ? `<span class="shelf-dot-inline" style="--shelf-color:${esc(item.color)}"></span>`
        : '';
      const alreadyNeg = String(item.tag || '').startsWith('-');
      const prefixNeg = (negated && !alreadyNeg) ? '-' : '';
      const label = item.matched_alias
        ? `${escapeHtml(item.tag)} <span class="muted">← ${escapeHtml(item.matched_alias)} (${Number(item.count || 0)})</span>`
        : (item.kind === 'shelf' || item.kind === 'shelf_flag') && item.name && item.name !== String(item.tag).replace(/^shelf:/i, '')
          ? `${escapeHtml(item.tag)} <span class="muted">(${escapeHtml(item.name)})</span>`
          : escapeHtml(item.tag);
      return `<button type="button" class="tag-suggest-item${index === active ? ' active' : ''}" data-tag="${escapeHtml(item.tag)}" data-tag-suggest="${escapeHtml(item.tag)}"><span>${dot}${prefixNeg}${label}</span><small>${item.count}</small></button>`;
    }).join('');
    suggest.hidden = false;
    suggest.querySelectorAll('.tag-suggest-item').forEach((node, index) => {
      node.onmousedown = event => { event.preventDefault(); pick(items[index].tag); };
    });
  };
  const request = async prefix => {
    const token = ++appState.tagSuggestToken;
    try {
      const data = await api(`/api/v1/tags?q=${encodeURIComponent(prefix)}&limit=20`);
      if (token !== appState.tagSuggestToken) return;
      items = data.items || [];
      active = -1;
      renderItems();
    } catch { close(); }
  };
  input.addEventListener('input', () => {
    const {prefix} = searchTokenSuggestionQuery(input.value, input.selectionStart);
    clearTimeout(timer);
    if (!prefix) { close(); return; }
    timer = setTimeout(() => request(prefix), 150);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' && items.length) { event.preventDefault(); active = (active + 1) % items.length; renderItems(); }
    else if (event.key === 'ArrowUp' && items.length) { event.preventDefault(); active = (active - 1 + items.length) % items.length; renderItems(); }
    else if (event.key === 'Escape' && !suggest.hidden) { event.preventDefault(); close(); }
    else if (event.key === 'Enter') {
      if (active >= 0 && items[active]) {
        event.preventDefault();
        event.stopPropagation();
        pick(items[active].tag);
      } else {
        close();
      }
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
}

