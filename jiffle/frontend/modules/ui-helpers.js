// Shared header, shelf lookup, and search-highlight helpers.
import {shelfToken} from './core.js';
import {esc, icons} from './preferences.js';
import {appState} from './state.js';

// Small shared UI helpers (header, toast, clipboard).
export function setHeader(name, detail = '', controls = '') {
  appState.title.textContent = name;
  appState.meta.textContent = detail;
  appState.actions.innerHTML = controls;
  icons();
}

export function findShelfByName(rawName) {
  const trimmed = String(rawName ?? '').trim().replace(/^"+|"+$/g, '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const slug = lower.replace(/\s+/g, '_');
  return appState.shelvesCatalog.find(s => {
    const nameLower = String(s.name || '').trim().toLowerCase();
    const tokLower = shelfToken(s).toLowerCase();
    return nameLower === lower || tokLower === lower || tokLower === slug;
  }) || null;
}

export function highlightSearchTokensHtml(value) {
  const text = String(value ?? '');
  if (!text) return '';
  const tokenRe = /(?:[^\s"]+|"[^"]*")+/g;
  let out = '';
  let lastIndex = 0;
  for (const match of text.matchAll(tokenRe)) {
    if (match.index > lastIndex) out += esc(text.slice(lastIndex, match.index));
    const token = match[0];
    let kindClass = 'is-tag';
    let styleAttr = '';
    if (token.startsWith('-') && token.length > 1) {
      kindClass = 'is-excluded';
    } else if (/^-?[=~]/.test(token) || /^-[=~]/.test(token)) {
      kindClass = 'is-operator';
    } else if (/^shelf:/i.test(token)) {
      kindClass = 'is-shelf';
      const rawShelf = token.slice(6).replace(/^"+|"+$/g, '').trim();
      const matched = findShelfByName(rawShelf);
      const color = matched?.color || '#0ea5e9';
      styleAttr = ` style="--shelf-color:${esc(color)}"`;
    } else if (/^(author|domain|source|id|parent|type|has|is|orientation|ratio|width|height|text):/i.test(token)) {
      kindClass = 'is-operator';
    }
    out += `<mark class="search-hl-token ${kindClass}"${styleAttr}>${esc(token)}</mark>`;
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) out += esc(text.slice(lastIndex));
  return out;
}

export function renderSearchBackdrop(inputNode, backdropNode) {
  if (!inputNode || !backdropNode) return;
  backdropNode.innerHTML = highlightSearchTokensHtml(inputNode.value);
  backdropNode.scrollLeft = inputNode.scrollLeft;
}

export function bindSearchBackdrop(inputNode, backdropNode) {
  if (!inputNode || !backdropNode) return;
  const sync = () => renderSearchBackdrop(inputNode, backdropNode);
  inputNode.addEventListener('input', sync);
  inputNode.addEventListener('scroll', () => { backdropNode.scrollLeft = inputNode.scrollLeft; });
  sync();
}

