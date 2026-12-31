// Library view: search, filters, gallery, and inspector binding.
import {api} from '../api.js';
import {parseLibrarySearch} from '../library_search.js';
import {parseRoute} from '../ui_state.js';
import {loadShelvesCatalog, nextDefaultShelfColor, shelfDotsHtml} from './core.js';
import {toast} from './diagnostics.js';
import {bindInspectorResize, inspectMedia} from './inspector.js';
import {applyLibraryPrefs, button, editSummary, esc, icons, libraryPrefs, saveLibraryPrefs, searchHelpHtml} from './preferences.js';
import {appendSearchTerm, attachSearchAutocomplete, authorHtml, bindAuthorFilters, bindTagSection, renderShelvesSection, tagsSectionHtml, updateCardShelfDotsInDom} from './search.js';
import {attachShelfCombo, resolveOrCreateShelf, shelfComboHtml} from './shelves.js';
import {appState, restoreScrollState, saveViewState, viewState} from './state.js';
import {bindSearchBackdrop, findShelfByName, renderSearchBackdrop, setHeader} from './ui-helpers.js';

// Library view: search, filters, gallery, inspector binding.
export const MEDIA_TYPE_MODES = [
  {value: '', label: 'All media', icon: 'layers'},
  {value: 'image', label: 'Static images', icon: 'image'},
  {value: 'video', label: 'Videos', icon: 'film'},
  {value: 'animated', label: 'Animated / GIF', icon: 'sparkles'},
  {value: 'motion', label: 'Video + Animated (all moving)', icon: 'clapperboard'},
];

export const LIBRARY_SORT_MODES = [
  {value: 'newest', label: 'Newest first'},
  {value: 'oldest', label: 'Oldest first'},
  {value: 'resolution', label: 'Highest resolution'},
  {value: 'file_size', label: 'Largest file'},
  {value: 'least_used', label: 'Least used in collections'},
  {value: 'most_used', label: 'Most used in collections'},
  {value: 'shelf', label: 'By shelf'},
  {value: 'random', label: 'Random'},
];

export async function showLibrary() {
  const epoch=appState.renderEpoch;
  try {
    const settings = await api('/api/v1/settings');
    if (epoch === appState.renderEpoch) appState.serverSearchDefaultMode = settings.search_default_mode === 'exact' ? 'exact' : 'contains';
  } catch {}
  if (epoch !== appState.renderEpoch) return;
  let loadSeq = 0;
  const libraryState = viewState('library');
  appState.librarySearch = libraryState.search ?? appState.librarySearch;
  appState.libraryOffset = Number(libraryState.offset ?? appState.libraryOffset);
  let selectedLibraryIds = new Set();
  let lastSelectedLibraryId = null;
  let currentLibraryItems = [];
  let currentMediaType = libraryState.mediaType || '';
  let currentSort = libraryState.sort || 'newest';
  const prefs = applyLibraryPrefs();
  setHeader('Library', '', button('Import', 'upload', 'primary'));
  appState.actions.querySelector('button').onclick = () => appState.navigate('import');
  const bulkActionsHtml = '<button id="bulkAddShelf" type="button" class="shelf-inline-action add" title="Add selected items to shelf (or create shelf if new)"><i data-lucide="plus"></i></button><button id="bulkRemoveShelf" type="button" class="shelf-inline-action remove" title="Remove selected items from shelf"><i data-lucide="minus"></i></button>';
  appState.workspace.innerHTML = `<div class="library-layout"><div class="library-main">
    <div class="toolbar">
      <div class="search-wrap has-leading-tools has-search-help"><button id="mediaTypeBtn" type="button" class="search-inline-btn" title="Media type: All media"><i data-lucide="layers"></i></button><div id="mediaTypeMenu" class="search-popover-menu media-type-popover" hidden>${MEDIA_TYPE_MODES.map(mode => `<button type="button" class="search-popover-item" data-media-type-value="${mode.value}"><span class="popover-item-label"><i data-lucide="${mode.icon}"></i><span>${esc(mode.label)}</span></span></button>`).join('')}</div><button id="librarySortBtn" type="button" class="search-inline-btn" title="Sort: Newest first"><i data-lucide="arrow-up-down"></i></button><div id="librarySortMenu" class="search-popover-menu" hidden>${LIBRARY_SORT_MODES.map(mode => `<button type="button" class="search-popover-item" data-sort-value="${mode.value}"><span>${esc(mode.label)}</span></button>`).join('')}</div><div id="searchBackdrop" class="search-backdrop" aria-hidden="true"></div><input id="search" class="control search has-backdrop" placeholder="Tag, author, domain, source, shelf:, or id:123" autocomplete="off" spellcheck="false"><button id="searchHelpBtn" type="button" class="icon-btn search-help-btn" title="Search syntax" aria-label="Search syntax"><i data-lucide="info"></i></button><button id="clearSearch" type="button" class="icon-btn" title="Clear search" ${appState.librarySearch ? '' : 'hidden'}><i data-lucide="x"></i></button><button id="searchBtn" type="button" class="icon-btn" title="Search"><i data-lucide="search"></i></button><div id="searchHelpPopover" class="search-help-popover" role="dialog" aria-label="Search syntax" hidden>${searchHelpHtml()}</div><div id="librarySearchSuggest" class="tag-suggest" hidden></div></div>
      <button id="selectAllLibraryPage" type="button" class="icon-btn" title="Select all items on this page"><i data-lucide="check-square"></i></button>
      ${shelfComboHtml({idPrefix: 'bulkShelf', placeholder: 'Shelf...', value: libraryState.bulkShelfName || '', title: 'Select an existing shelf or type a new name', actionsHtml: bulkActionsHtml})}
    </div>
    <div id="gallery" class="gallery"></div><div id="pager" class="pager"></div></div><div id="inspectorResize" class="inspector-resize" title="Resize panel"></div><aside id="inspector" class="inspector"><div class="empty">Select a file</div></aside></div>`;
  const searchInput = document.querySelector('#search');
  const searchBackdrop = document.querySelector('#searchBackdrop');
  searchInput.value = appState.librarySearch;
  bindSearchBackdrop(searchInput, searchBackdrop);

  const syncMediaTypeBtn = () => {
    const btn = document.querySelector('#mediaTypeBtn');
    const menu = document.querySelector('#mediaTypeMenu');
    if (!btn) return;
    const mode = MEDIA_TYPE_MODES.find(m => m.value === currentMediaType) || MEDIA_TYPE_MODES[0];
    btn.classList.toggle('active', Boolean(mode.value));
    btn.title = `Media type: ${mode.label}`;
    btn.innerHTML = `<i data-lucide="${mode.icon}"></i>`;
    menu?.querySelectorAll('.search-popover-item').forEach(node => {
      node.classList.toggle('active', node.dataset.mediaTypeValue === mode.value);
    });
    icons();
  };

  const syncSortBtn = () => {
    const btn = document.querySelector('#librarySortBtn');
    const menu = document.querySelector('#librarySortMenu');
    if (!btn) return;
    const mode = LIBRARY_SORT_MODES.find(m => m.value === currentSort) || LIBRARY_SORT_MODES[0];
    btn.classList.toggle('active', mode.value !== 'newest');
    btn.title = `Sort: ${mode.label}`;
    menu?.querySelectorAll('.search-popover-item').forEach(node => {
      node.classList.toggle('active', node.dataset.sortValue === mode.value);
    });
  };
  syncMediaTypeBtn();
  syncSortBtn();

  let bulkShelfCombo = null;

  const populateLibraryShelves = () => {
    bulkShelfCombo?.syncColor();
    renderSearchBackdrop(searchInput, searchBackdrop);
  };
  appState.syncLibraryShelfSelects = populateLibraryShelves;
  loadShelvesCatalog().then(() => { if (epoch === appState.renderEpoch && appState.currentView === 'library') populateLibraryShelves(); });

  const updateFooterStatus = () => {
    if (selectedLibraryIds.size > 0) {
      appState.statusText.innerHTML = `<span>Showing ${currentLibraryItems.length}</span> <span class="status-selected-badge">${selectedLibraryIds.size} selected</span>`;
    } else {
      appState.statusText.textContent = `Showing ${currentLibraryItems.length}`;
    }
  };

  const updateBulkSelectionUi = () => {
    const selectPageBtn = document.querySelector('#selectAllLibraryPage');
    document.querySelectorAll('#gallery .media-card').forEach(card => {
      const cid = Number(card.dataset.id);
      const checked = selectedLibraryIds.has(cid);
      card.classList.toggle('bulk-selected', checked);
      const check = card.querySelector('.card-select-check');
      if (check) check.classList.toggle('checked', checked);
    });
    if (selectPageBtn) {
      if (selectedLibraryIds.size > 0) {
        selectPageBtn.classList.add('active');
        selectPageBtn.innerHTML = '<i data-lucide="x-square"></i>';
        selectPageBtn.title = `${selectedLibraryIds.size} selected — click to clear selection (Shift+click to select full page)`;
      } else {
        selectPageBtn.classList.remove('active');
        selectPageBtn.innerHTML = '<i data-lucide="check-square"></i>';
        selectPageBtn.title = 'Select all items on this page';
      }
      icons();
    }
    updateFooterStatus();
  };

  const toggleLibraryCardSelection = (id, shiftKey = false) => {
    const pageIds = currentLibraryItems.map(item => Number(item.id));
    const shouldSelect = !selectedLibraryIds.has(id);
    if (shiftKey && lastSelectedLibraryId !== null && pageIds.includes(lastSelectedLibraryId) && pageIds.includes(id)) {
      const start = pageIds.indexOf(lastSelectedLibraryId);
      const end = pageIds.indexOf(id);
      for (let i = Math.min(start, end); i <= Math.max(start, end); i += 1) {
        if (shouldSelect) selectedLibraryIds.add(pageIds[i]);
        else selectedLibraryIds.delete(pageIds[i]);
      }
    } else if (shouldSelect) {
      selectedLibraryIds.add(id);
    } else {
      selectedLibraryIds.delete(id);
    }
    lastSelectedLibraryId = id;
    updateBulkSelectionUi();
  };

  const handleSelectPageOrClear = event => {
    const pageIds = currentLibraryItems.map(item => Number(item.id));
    if (selectedLibraryIds.size > 0 && !event?.shiftKey) {
      selectedLibraryIds.clear();
      lastSelectedLibraryId = null;
      updateBulkSelectionUi();
      return;
    }
    if (!pageIds.length) return;
    pageIds.forEach(id => selectedLibraryIds.add(id));
    updateBulkSelectionUi();
  };

  const applyBulkShelfUpdate = async (shelfId, action = 'add') => {
    const mediaIds = [...selectedLibraryIds];
    if (!mediaIds.length) { toast('Select at least one item', true); return; }
    if (!shelfId) { toast('Select or create a shelf first', true); return; }
    try {
      const res = await api('/api/v1/shelves/items', {
        method: 'POST',
        body: JSON.stringify({media_ids: mediaIds, shelf_ids: [Number(shelfId)], action}),
      });
      if (Array.isArray(res.shelves)) appState.shelvesCatalog = res.shelves;
      const mediaShelvesMap = res.media_shelves || {};
      currentLibraryItems.forEach(item => {
        if (Object.prototype.hasOwnProperty.call(mediaShelvesMap, String(item.id))) {
          item.shelves = mediaShelvesMap[String(item.id)];
          updateCardShelfDotsInDom(item.id, item.shelves);
        }
      });
      if (appState.selectedMedia && Object.prototype.hasOwnProperty.call(mediaShelvesMap, String(appState.selectedMedia.id))) {
        appState.selectedMedia.shelves = mediaShelvesMap[String(appState.selectedMedia.id)];
        renderShelvesSection(appState.selectedMedia);
      }
      populateLibraryShelves();
      if (action === 'add') {
        const added = Number(res.added ?? res.updated ?? 0);
        const already = Number(res.already_present ?? 0);
        if (added > 0 && already > 0) {
          toast(`Added ${added} to shelf (${already} already on shelf)`);
        } else if (added > 0) {
          toast(`Added ${added} item(s) to shelf`);
        } else {
          toast(already === 1 ? 'Already on this shelf' : `All ${already} selected items are already on this shelf`, 'warn');
        }
      } else {
        const removed = Number(res.removed ?? res.updated ?? 0);
        const absent = Number(res.already_absent ?? 0);
        if (removed > 0 && absent > 0) {
          toast(`Removed ${removed} from shelf (${absent} not on shelf)`);
        } else if (removed > 0) {
          toast(`Removed ${removed} item(s) from shelf`);
        } else {
          toast(absent === 1 ? 'Item is not on this shelf' : `None of the ${absent} selected items were on this shelf`, 'warn');
        }
      }
    } catch (error) { toast(error.message, true); }
  };

  const handleBulkAddShelf = async () => {
    const name = bulkShelfCombo?.getName() || '';
    if (!name) { toast('Enter or select a shelf', true); bulkShelfCombo?.input.focus(); return; }
    const color = bulkShelfCombo?.getColor() || nextDefaultShelfColor();
    try {
      const resolved = await resolveOrCreateShelf(name, color);
      if (!resolved?.shelf) return;
      bulkShelfCombo?.setName(resolved.shelf.name);
      saveViewState('library', {bulkShelfName: resolved.shelf.name});
      populateLibraryShelves();
      if (selectedLibraryIds.size > 0) {
        await applyBulkShelfUpdate(resolved.shelf.id, 'add');
      } else if (resolved.created) {
        toast(`Created shelf: ${resolved.shelf.name}`);
      } else {
        toast('Select at least one item', true);
      }
    } catch (error) { toast(error.message, true); }
  };

  const handleBulkRemoveShelf = async () => {
    const name = bulkShelfCombo?.getName() || '';
    if (!name) { toast('Enter or select a shelf', true); bulkShelfCombo?.input.focus(); return; }
    const shelf = findShelfByName(name);
    if (!shelf) { toast('Select an existing shelf', true); return; }
    await applyBulkShelfUpdate(shelf.id, 'remove');
  };

  bulkShelfCombo = attachShelfCombo(document.querySelector('#bulkShelfCombo'), {
    onChange: ({name}) => saveViewState('library', {bulkShelfName: name}),
    onPick: ({isCreateOption}) => { if (isCreateOption) handleBulkAddShelf(); },
    onSubmit: () => handleBulkAddShelf(),
  });

  const load = async () => {
    const seq = ++loadSeq;
    const pageSize = libraryPrefs().pageSize;
    appState.librarySearch = document.querySelector('#search').value.trim();
    renderSearchBackdrop(searchInput, searchBackdrop);
    const clearBtn = document.querySelector('#clearSearch');
    if (clearBtn) clearBtn.hidden = !document.querySelector('#search').value;
    const parsedSearch = parseLibrarySearch(appState.librarySearch);
    populateLibraryShelves();
    const selectedType = currentMediaType;
    const type = selectedType || (parsedSearch.types.length ? parsedSearch.types.at(-1) : '');
    const sort = currentSort || 'newest';
    const textFilter = parsedSearch.textTerms.length ? parsedSearch.textTerms.map(term => `&q=${encodeURIComponent(term)}`).join('') : '&q=';
    const authorFilter = `${parsedSearch.authors.map(author => `&author=${encodeURIComponent(author)}`).join('')}${parsedSearch.excludedAuthors.map(author => `&exclude_author=${encodeURIComponent(author)}`).join('')}`;
    const domainFilter = `${parsedSearch.domains.map(domain => `&domain=${encodeURIComponent(domain)}`).join('')}${parsedSearch.excludedDomains.map(domain => `&exclude_domain=${encodeURIComponent(domain)}`).join('')}`;
    const sourceFilter = `${parsedSearch.sources.map(source => `&source=${encodeURIComponent(source)}`).join('')}${parsedSearch.excludedSources.map(source => `&exclude_source=${encodeURIComponent(source)}`).join('')}`;
    const params = new URLSearchParams();
    parsedSearch.shelves.forEach(s => params.append('shelf', s));
    parsedSearch.excludedShelves.forEach(s => params.append('exclude_shelf', s));
    const shelfFilter = params.toString() ? `&${params.toString()}` : '';
    const idFilter = `${parsedSearch.mediaIds.map(id => `&id=${id}`).join('')}${parsedSearch.excludedMediaIds.map(id => `&exclude_id=${id}`).join('')}`;
    const parentFilter = (parsedSearch.parentIds || []).map(pid => `&parent=${encodeURIComponent(pid)}`).join('');
    const flagFilter = `${parsedSearch.hasFlags.map(flag => `&has=${encodeURIComponent(flag)}`).join('')}${parsedSearch.excludedFlags.map(flag => `&exclude_has=${encodeURIComponent(flag)}`).join('')}`;
    const orientationFilter = parsedSearch.orientations.map(orientation => `&orientation=${encodeURIComponent(orientation)}`).join('');
    const dimensionFilter = `${parsedSearch.minWidth != null ? `&min_width=${parsedSearch.minWidth}` : ''}${parsedSearch.maxWidth != null ? `&max_width=${parsedSearch.maxWidth}` : ''}${parsedSearch.minHeight != null ? `&min_height=${parsedSearch.minHeight}` : ''}${parsedSearch.maxHeight != null ? `&max_height=${parsedSearch.maxHeight}` : ''}`;
    const filterParams = new URLSearchParams();
    parsedSearch.includedTags.forEach((tag, index) => {
      filterParams.append('tag', tag);
      filterParams.append('tag_mode', parsedSearch.includedTagModes?.[index] || '');
    });
    parsedSearch.excludedTags.forEach((tag, index) => {
      filterParams.append('exclude_tag', tag);
      filterParams.append('exclude_tag_mode', parsedSearch.excludedTagModes?.[index] || '');
    });
    const filters = filterParams.toString() ? `&${filterParams.toString()}` : '';
    saveViewState('library', {search:appState.librarySearch, offset:appState.libraryOffset, mediaType:selectedType, sort});
    const currentRoute = parseRoute(location.hash);
    if((currentRoute.id && appState.librarySearch!==`id:${currentRoute.id}`) || ((currentRoute.params.has('q') || currentRoute.params.has('shelf')) && appState.librarySearch !== (currentRoute.params.get('q') || (currentRoute.params.get('shelf') ? `shelf:${currentRoute.params.get('shelf').trim().replace(/\s+/g, '_')}` : '')).trim()))history.replaceState(null,'','#library');
    const data = await api(`/api/v1/media?limit=${pageSize}&offset=${appState.libraryOffset}${textFilter}&type=${encodeURIComponent(type)}&sort=${encodeURIComponent(sort)}${authorFilter}${domainFilter}${sourceFilter}${shelfFilter}${idFilter}${parentFilter}${flagFilter}${orientationFilter}${dimensionFilter}${filters}`);
    if (epoch !== appState.renderEpoch || seq !== loadSeq || !document.querySelector('#gallery')) return;
    currentLibraryItems = data.items || [];
    appState.meta.textContent = `${data.page.total} files`;
    updateFooterStatus();
    document.querySelector('#gallery').innerHTML = data.items.length ? data.items.map(item => `<button class="media-card${selectedLibraryIds.has(item.id) ? ' bulk-selected' : ''}" data-id="${item.id}"><span class="media-card-preview"><img loading="lazy" src="${esc(item.thumbnail_url)}" alt=""><span class="card-select-check${selectedLibraryIds.has(item.id) ? ' checked' : ''}" data-select-id="${item.id}" title="Select item (Shift+click for range)"></span>${item.is_edited?`<span class="edited-marker" title="Edited: ${esc(editSummary(item.edit_operations))}"><i data-lucide="wand-sparkles"></i></span>`:''}${item.has_parent?`<span class="parent-marker" data-parent-media-id="${item.parent_media_id || ''}" data-parent-remote-id="${esc(item.parent_id || '')}" title="Has parent"><i data-lucide="corner-left-up"></i></span>`:''}${item.has_family?`<span class="family-marker" title="Relatives: ${item.relatives?.length || item.family_members?.length || 0}"><i data-lucide="users-round"></i></span>`:''}${item.derived_from_media_id?`<span class="fragment-marker" title="Fragment of Media #${item.derived_from_media_id}"><i data-lucide="scissors"></i></span>`:''}${item.type==='video'?'<span class="media-kind-marker" title="Video"><i data-lucide="film"></i>Video</span>':item.is_animated?'<span class="media-kind-marker" title="Animation"><i data-lucide="sparkles"></i>GIF</span>':''}${item.fragment_count?`<span class="fragment-count-marker" title="${item.fragment_count} fragment(s) - excluded from automatic collections"><i data-lucide="git-branch"></i>${item.fragment_count}</span>`:''}${shelfDotsHtml(item.shelves)}</span><span class="media-card-body"><strong>${esc(item.author || 'Unknown author')}</strong><small>${esc(item.domain || item.type)} · ${item.width || '?'}×${item.height || '?'}</small></span></button>`).join('') : '<div class="empty">The library is empty</div>';
    document.querySelectorAll('.media-card').forEach(card => {
      card.onclick = event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) {
          event.preventDefault();
          toggleLibraryCardSelection(Number(card.dataset.id), event.shiftKey);
          return;
        }
        inspectMedia(Number(card.dataset.id));
      };
    });
    document.querySelectorAll('.card-select-check').forEach(check => {
      check.onclick = event => {
        event.stopPropagation();
        event.preventDefault();
        toggleLibraryCardSelection(Number(check.dataset.selectId), event.shiftKey);
      };
    });
    document.querySelectorAll('.parent-marker').forEach(marker => marker.onclick = event => { event.stopPropagation(); const localId=Number(marker.dataset.parentMediaId||0); appendSearchTerm(localId ? `id:${localId}` : `parent:${marker.dataset.parentRemoteId}`); });
    if (appState.selectedMedia) document.querySelector(`.media-card[data-id="${appState.selectedMedia.id}"]`)?.classList.add('selected');
    updateBulkSelectionUi();
    const from = data.page.total ? appState.libraryOffset + 1 : 0;
    const to = Math.min(appState.libraryOffset + data.items.length, data.page.total);
    document.querySelector('#pager').innerHTML = `<span class="page-range">${from}-${to} of ${data.page.total}</span><label class="toolbar-count" title="Items per page"><span>Per page</span><select id="pageSize" class="control">${[20,40,60,100].map(size => `<option value="${size}" ${size === pageSize ? 'selected' : ''}>${size}</option>`).join('')}</select></label><button class="btn" id="prev" ${appState.libraryOffset === 0 ? 'disabled' : ''}><i data-lucide="chevron-left"></i>Previous</button><button class="btn" id="next" ${appState.libraryOffset + pageSize >= data.page.total ? 'disabled' : ''}>Next<i data-lucide="chevron-right"></i></button>`;
    document.querySelector('#pageSize').onchange = event => { saveLibraryPrefs({pageSize: Number(event.target.value)}); appState.libraryOffset = 0; load(); };
    document.querySelector('#prev').onclick = () => { appState.libraryOffset = Math.max(0, appState.libraryOffset - pageSize); load(); };
    document.querySelector('#next').onclick = () => { appState.libraryOffset += pageSize; load(); };
    if (appState.selectedMedia) {
      const authorContainer = document.querySelector('#inspector .author-tags');
      if (authorContainer) {
        authorContainer.innerHTML = authorHtml(appState.selectedMedia.author);
        bindAuthorFilters(authorContainer);
      }
      renderShelvesSection(appState.selectedMedia);
      const tagSection = document.querySelector('#inspector .tag-section');
      if (tagSection) {
        tagSection.outerHTML = tagsSectionHtml(appState.selectedMedia);
        bindTagSection(document.querySelector('#inspector'), appState.selectedMedia);
        icons();
      }
    }
    icons();
  };
  appState.reloadLibrary = load;
  const clearSearchBtn = document.querySelector('#clearSearch');
  searchInput.addEventListener('input', () => { clearSearchBtn.hidden = !searchInput.value; });
  clearSearchBtn.onclick = () => { searchInput.value = ''; renderSearchBackdrop(searchInput, searchBackdrop); clearSearchBtn.hidden = true; appState.libraryOffset = 0; load(); };
  attachSearchAutocomplete(searchInput, document.querySelector('#librarySearchSuggest'), () => { renderSearchBackdrop(searchInput, searchBackdrop); clearSearchBtn.hidden = !searchInput.value; appState.libraryOffset = 0; load(); });
  const searchHelpBtn = document.querySelector('#searchHelpBtn');
  const searchHelpPopover = document.querySelector('#searchHelpPopover');
  if (searchHelpBtn && searchHelpPopover) {
    searchHelpBtn.onclick = event => {
      event.stopPropagation();
      searchHelpPopover.hidden = !searchHelpPopover.hidden;
      searchHelpBtn.setAttribute('aria-expanded', String(!searchHelpPopover.hidden));
    };
    searchHelpPopover.onclick = event => event.stopPropagation();
    document.addEventListener('click', event => {
      if (!searchHelpPopover.hidden && !event.target.closest('#searchHelpPopover') && !event.target.closest('#searchHelpBtn')) {
        searchHelpPopover.hidden = true;
        searchHelpBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }
  document.querySelector('#searchBtn').onclick = () => { appState.libraryOffset = 0; load(); };
  searchInput.onkeydown = event => { if (event.key === 'Enter' && !event.defaultPrevented) { appState.libraryOffset = 0; load(); } };
  const mediaTypeBtn = document.querySelector('#mediaTypeBtn');
  const mediaTypeMenu = document.querySelector('#mediaTypeMenu');
  const sortBtn = document.querySelector('#librarySortBtn');
  const sortMenu = document.querySelector('#librarySortMenu');
  mediaTypeBtn.onclick = event => {
    event.stopPropagation();
    if (sortMenu) sortMenu.hidden = true;
    mediaTypeMenu.hidden = !mediaTypeMenu.hidden;
  };
  mediaTypeMenu.querySelectorAll('.search-popover-item').forEach(item => {
    item.onclick = event => {
      event.stopPropagation();
      currentMediaType = item.dataset.mediaTypeValue || '';
      mediaTypeMenu.hidden = true;
      syncMediaTypeBtn();
      appState.libraryOffset = 0;
      load();
    };
  });
  sortBtn.onclick = event => {
    event.stopPropagation();
    if (mediaTypeMenu) mediaTypeMenu.hidden = true;
    sortMenu.hidden = !sortMenu.hidden;
  };
  sortMenu.querySelectorAll('.search-popover-item').forEach(item => {
    item.onclick = event => {
      event.stopPropagation();
      currentSort = item.dataset.sortValue || 'newest';
      sortMenu.hidden = true;
      syncSortBtn();
      appState.libraryOffset = 0;
      load();
    };
  });
  document.addEventListener('click', event => {
    if (mediaTypeMenu && !mediaTypeMenu.hidden && !event.target.closest('#mediaTypeMenu') && !event.target.closest('#mediaTypeBtn')) {
      mediaTypeMenu.hidden = true;
    }
    if (sortMenu && !sortMenu.hidden && !event.target.closest('#librarySortMenu') && !event.target.closest('#librarySortBtn')) {
      sortMenu.hidden = true;
    }
  });
  document.querySelector('#selectAllLibraryPage').onclick = handleSelectPageOrClear;
  document.querySelector('#bulkAddShelf').onclick = handleBulkAddShelf;
  document.querySelector('#bulkRemoveShelf').onclick = handleBulkRemoveShelf;
  bindInspectorResize();
  icons(); await load();
  const selectedId = Number(libraryState.selectedMediaId || 0);
  if(epoch!==appState.renderEpoch)return;
  if (selectedId) { try { await inspectMedia(selectedId); } catch { saveViewState('library',{selectedMediaId:null}); } }
  restoreScrollState('library');
}

