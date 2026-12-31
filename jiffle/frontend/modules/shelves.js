// Shelf picker and shelf CRUD helpers.
import {api} from '../api.js';
import {loadShelvesCatalog, nextDefaultShelfColor, shelfToken} from './core.js';
import {toast} from './diagnostics.js';
import {esc, icons} from './preferences.js';
import {renderShelvesSection, updateCardShelfDotsInDom} from './search.js';
import {appState} from './state.js';
import {findShelfByName, renderSearchBackdrop} from './ui-helpers.js';

// Shelf picker, shelf chips, and shelf CRUD helpers.
export function shelfComboHtml({idPrefix, placeholder = 'Shelf...', value = '', color = '', title = 'Select an existing shelf or type a new name', actionsHtml = ''}) {
  const initialColor = color || nextDefaultShelfColor();
  const hasActions = Boolean(actionsHtml);
  return `<div id="${idPrefix}Combo" class="shelf-combo${hasActions ? ' has-inline-actions' : ''}"><label class="shelf-combo-color" title="Shelf color (click to change)"><span id="${idPrefix}ColorDot" class="shelf-dot-inline" style="--shelf-color:${esc(initialColor)}"></span><input id="${idPrefix}Color" type="color" class="shelf-color-input" value="${esc(initialColor)}"></label><input id="${idPrefix}Input" type="text" class="control shelf-combo-input" placeholder="${esc(placeholder)}" value="${esc(value)}" maxlength="80" autocomplete="off" spellcheck="false" title="${esc(title)}">${hasActions ? `<div class="shelf-combo-actions">${actionsHtml}</div>` : ''}<div id="${idPrefix}Suggest" class="tag-suggest shelf-combo-suggest" hidden></div></div>`;
}

export async function resolveOrCreateShelf(rawName, color) {
  const name = String(rawName ?? '').trim();
  if (!name) return null;
  const existing = findShelfByName(name);
  if (existing) return {shelf: existing, created: false};
  const res = await api('/api/v1/shelves', {
    method: 'POST',
    body: JSON.stringify({name, color: color || nextDefaultShelfColor()}),
  });
  await loadShelvesCatalog();
  const resolved = appState.shelvesCatalog.find(s => Number(s.id) === Number(res.shelf.id)) || res.shelf;
  return {shelf: resolved, created: Boolean(res.created)};
}

export async function confirmAndDeleteShelf(shelfId, shelfName, onAfterDelete) {
  if (!confirm(`Delete shelf "${shelfName}" and remove it from all media items?`)) return false;
  try {
    await api(`/api/v1/shelves/${shelfId}`, {method: 'DELETE'});
    await loadShelvesCatalog();
    if (appState.selectedMedia && Array.isArray(appState.selectedMedia.shelves)) {
      appState.selectedMedia.shelves = appState.selectedMedia.shelves.filter(s => Number(s.id) !== Number(shelfId));
      renderShelvesSection(appState.selectedMedia);
      updateCardShelfDotsInDom(appState.selectedMedia.id, appState.selectedMedia.shelves);
    }
    document.querySelectorAll('#gallery .media-card').forEach(card => {
      card.querySelectorAll('.shelf-dot').forEach(d => {
        if (d.title === `Shelf: ${shelfName}`) d.remove();
      });
      const dotsWrap = card.querySelector('.shelf-dots');
      if (dotsWrap && !dotsWrap.children.length) dotsWrap.remove();
    });
    if (appState.currentView === 'library') appState.reloadLibrary?.();
    appState.syncLibraryShelfSelects?.();
    onAfterDelete?.();
    toast(`Deleted shelf: ${shelfName}`);
    return true;
  } catch (error) {
    toast(error.message, true);
    return false;
  }
}

export function attachShelfCombo(comboNode, options = {}) {
  if (!comboNode) return null;
  const dotNode = comboNode.querySelector('.shelf-dot-inline');
  const colorInput = comboNode.querySelector('.shelf-color-input');
  const textInput = comboNode.querySelector('.shelf-combo-input');
  const input = textInput;
  const suggestNode = comboNode.querySelector('.shelf-combo-suggest');
  let items = [];
  let active = -1;

  const close = () => {
    if (!suggestNode) return;
    suggestNode.hidden = true;
    suggestNode.innerHTML = '';
    items = [];
    active = -1;
  };

  const syncColor = () => {
    const matched = findShelfByName(textInput.value);
    if (matched) {
      colorInput.value = matched.color;
      dotNode?.style.setProperty('--shelf-color', matched.color);
      if (dotNode) dotNode.title = `Shelf: ${matched.name}`;
    } else {
      if (!colorInput.dataset.userTouched) colorInput.value = nextDefaultShelfColor();
      dotNode?.style.setProperty('--shelf-color', colorInput.value);
      if (dotNode) dotNode.title = 'New shelf color';
    }
    options.onChange?.({shelf: matched, name: textInput.value.trim(), color: colorInput.value});
    return matched;
  };

  const pickItem = item => {
    close();
    textInput.value = item.name;
    if (item.shelf) delete colorInput.dataset.userTouched;
    syncColor();
    options.onPick?.({shelf: item.shelf, name: item.name, color: colorInput.value, isCreateOption: item.type === 'create'});
  };

  const renderList = () => {
    if (!items.length) { close(); return; }
    suggestNode.innerHTML = items.map((item, index) => {
      if (item.type === 'create') {
        return `<button type="button" class="tag-suggest-item shelf-create-option${index === active ? ' active' : ''}" data-create-shelf="${esc(item.name)}"><span><span class="shelf-dot-inline" style="--shelf-color:${esc(item.color)}"></span>+ Create "${esc(item.name)}"</span><small>new</small></button>`;
      }
      const s = item.shelf;
      return `<div class="tag-suggest-item shelf-suggest-row${index === active ? ' active' : ''}" data-shelf-id="${s.id}" data-shelf-name="${esc(s.name)}">
        <button type="button" class="shelf-suggest-pick" data-pick-shelf-index="${index}">
          <span class="shelf-dot-inline" style="--shelf-color:${esc(s.color)}"></span>
          <span>${esc(s.name)}</span>
        </button>
        <span class="shelf-suggest-meta">
          <small>${Number(s.item_count || 0)}</small>
          <button type="button" class="shelf-delete-btn" data-delete-shelf-id="${s.id}" data-delete-shelf-name="${esc(s.name)}" title="Delete shelf and remove from all media">
            <i data-lucide="x"></i>
          </button>
        </span>
      </div>`;
    }).join('');
    suggestNode.hidden = false;
    icons();
    suggestNode.querySelectorAll('.tag-suggest-item').forEach((node, index) => {
      node.onmousedown = event => {
        if (event.target.closest('.shelf-delete-btn')) return;
        event.preventDefault();
        pickItem(items[index]);
      };
    });
    suggestNode.querySelectorAll('.shelf-suggest-pick').forEach(btn => {
      btn.onclick = event => {
        event.preventDefault();
        const idx = Number(btn.dataset.pickShelfIndex);
        if (items[idx]) pickItem(items[idx]);
      };
    });
    suggestNode.querySelectorAll('.shelf-delete-btn').forEach(btn => {
      btn.onmousedown = event => {
        event.preventDefault();
        event.stopPropagation();
      };
      btn.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        const s = {id: Number(btn.dataset.deleteShelfId), name: btn.dataset.deleteShelfName};
        confirmAndDeleteShelf(s.id, s.name, () => {
          if (input.value.trim().toLowerCase() === s.name.toLowerCase()) input.value = '';
          syncColor();
          renderItems();
        });
      };
    });
  };

  const buildItems = (filterByTyped = true) => {
    const typed = textInput.value.trim();
    const typedLower = typed.toLowerCase();
    const typedSlug = typedLower.replace(/\s+/g, '_');
    const excludeIds = options.getExcludeIds?.() || null;
    const matchedExact = findShelfByName(typed);
    const available = appState.shelvesCatalog.filter(s => !excludeIds || !excludeIds.has(Number(s.id)));
    const filtered = (filterByTyped && typed)
      ? available.filter(s => String(s.name || '').toLowerCase().includes(typedLower) || shelfToken(s).toLowerCase().includes(typedSlug))
      : available;
    items = filtered.map(s => ({
      type: 'shelf',
      shelf: s,
      name: s.name,
      color: s.color,
      count: Number(s.item_count || 0),
    }));
    if (typed && !matchedExact) {
      items.push({
        type: 'create',
        shelf: null,
        name: typed,
        color: colorInput.value || nextDefaultShelfColor(),
      });
    }
    if (active >= items.length) active = -1;
    renderList();
  };
  const renderItems = () => buildItems(false);

  colorInput.onclick = event => event.stopPropagation();
  colorInput.oninput = event => {
    event.stopPropagation();
    colorInput.dataset.userTouched = '1';
    dotNode?.style.setProperty('--shelf-color', colorInput.value);
    if (!suggestNode.hidden) buildItems(true);
  };
  colorInput.onchange = async event => {
    event.stopPropagation();
    const matched = findShelfByName(textInput.value);
    if (matched) {
      try {
        const res = await api(`/api/v1/shelves/${matched.id}`, {method: 'PATCH', body: JSON.stringify({color: colorInput.value})});
        await loadShelvesCatalog();
        delete colorInput.dataset.userTouched;
        syncColor();
        document.querySelectorAll('#gallery .media-card').forEach(card => {
          card.querySelectorAll('.shelf-dot').forEach(d => {
            if (d.title === `Shelf: ${res.shelf.name}`) d.style.setProperty('--shelf-color', res.shelf.color);
          });
        });
        if (appState.selectedMedia && Array.isArray(appState.selectedMedia.shelves)) {
          appState.selectedMedia.shelves = appState.selectedMedia.shelves.map(s => Number(s.id) === Number(matched.id) ? {...s, color: res.shelf.color} : s);
          renderShelvesSection(appState.selectedMedia);
          updateCardShelfDotsInDom(appState.selectedMedia.id, appState.selectedMedia.shelves);
        }
        appState.syncLibraryShelfSelects?.();
        renderSearchBackdrop(document.querySelector('#search'), document.querySelector('#searchBackdrop'));
        toast(`Updated color for ${res.shelf.name}`);
      } catch (error) { toast(error.message, true); }
    }
    options.onColorChange?.({shelf: matched, color: colorInput.value});
  };

  textInput.onfocus = () => buildItems(false);
  textInput.onclick = () => { if (suggestNode.hidden) buildItems(false); };
  textInput.oninput = () => {
    syncColor();
    active = -1;
    buildItems(true);
  };
  textInput.onkeydown = event => {
    if (event.key === 'ArrowDown' && items.length) {
      event.preventDefault();
      active = (active + 1) % items.length;
      renderList();
    } else if (event.key === 'ArrowUp' && items.length) {
      event.preventDefault();
      active = (active - 1 + items.length) % items.length;
      renderList();
    } else if (event.key === 'Escape' && !suggestNode.hidden) {
      event.preventDefault();
      close();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (active >= 0 && items[active]) {
        pickItem(items[active]);
      } else {
        close();
        const matched = syncColor();
        options.onSubmit?.({shelf: matched, name: textInput.value.trim(), color: colorInput.value});
      }
    }
  };
  textInput.onblur = () => setTimeout(close, 140);

  syncColor();
  return {
    syncColor,
    getName: () => textInput.value.trim(),
    setName: val => {
      textInput.value = val ?? '';
      delete colorInput.dataset.userTouched;
      return syncColor();
    },
    getColor: () => colorInput.value,
    getShelf: () => findShelfByName(textInput.value),
    input: textInput,
    colorInput,
    close,
  };
}

