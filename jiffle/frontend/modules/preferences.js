// Browser preferences, search help, and display settings.
import {appState} from './state.js';

export const FONT_SIZE_KEY = 'jiffle-font-size';
export const allowedFontSizes = [14, 16, 18, 20];
export const LIBRARY_PREFS_KEY = 'jiffle-library-preferences';
export const defaultLibraryPrefs = {pageSize: 40, cardSize: 'medium', showCardInfo: true, inspectorWidth: 320, openLibraryInNewTab: true};
export function libraryPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(LIBRARY_PREFS_KEY) || '{}');
    return {...defaultLibraryPrefs, ...saved};
  } catch { return {...defaultLibraryPrefs}; }
}
export function saveLibraryPrefs(changes) {
  const next = {...libraryPrefs(), ...changes};
  try { localStorage.setItem(LIBRARY_PREFS_KEY, JSON.stringify(next)); } catch {}
  return next;
}
export function searchDefaultMode() {
  return appState.serverSearchDefaultMode === 'exact' ? 'exact' : 'contains';
}
export function searchHelpHtml() {
  const mode = searchDefaultMode();
  const examples = mode === 'exact'
    ? '<li><code>cat</code> — exact tag</li><li><code>~cat</code> — any tag containing it</li>'
    : '<li><code>cat</code> — any tag containing it</li><li><code>=cat</code> — exact tag</li>';
  return `<strong>Search syntax</strong><ul>${examples}<li><code>\\=cat</code>, <code>\\~cat</code> — literal leading symbol</li><li><code>-tag</code> — exclude</li><li><code>author:</code>, <code>shelf:</code> — filters</li></ul>`;
}
export function applyLibraryPrefs() {
  const prefs = libraryPrefs();
  const cardWidths = {small: 130, medium: 175, large: 230};
  document.documentElement.style.setProperty('--gallery-card-min', `${cardWidths[prefs.cardSize] || cardWidths.medium}px`);
  document.documentElement.style.setProperty('--inspector-width', `${prefs.inspectorWidth}px`);
  document.documentElement.classList.toggle('hide-card-info', !prefs.showCardInfo);
  return prefs;
}
export const REVIEW_PREFS_KEY = 'jiffle-review-preferences';
export const REVIEW_PAGE_SIZES = [20, 40, 60, 100];
export const REVIEW_FILTERS = [
  {value: 'all', label: 'All'},
  {value: 'source_found', label: 'Source found'},
  {value: 'needs_source', label: 'Needs source'},
];
export const defaultReviewPrefs = {pageSize: 60, filter: 'all'};
export function reviewPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(REVIEW_PREFS_KEY) || '{}');
    const pageSize = REVIEW_PAGE_SIZES.includes(Number(saved.pageSize)) ? Number(saved.pageSize) : defaultReviewPrefs.pageSize;
    const filter = REVIEW_FILTERS.some(item => item.value === saved.filter) ? saved.filter : defaultReviewPrefs.filter;
    return {...defaultReviewPrefs, ...saved, pageSize, filter};
  } catch { return {...defaultReviewPrefs}; }
}
export function saveReviewPrefs(changes) {
  const next = {...reviewPrefs(), ...changes};
  try { localStorage.setItem(REVIEW_PREFS_KEY, JSON.stringify(next)); } catch {}
  return next;
}
export function applyFontSize(value) {
  const size = allowedFontSizes.includes(Number(value)) ? Number(value) : 16;
  document.documentElement.style.setProperty('--base-font-size', `${size}px`);
  try { localStorage.setItem(FONT_SIZE_KEY, String(size)); } catch {}
  return size;
}
export function savedFontSize() {
  try { return Number(localStorage.getItem(FONT_SIZE_KEY)) || 16; } catch { return 16; }
}
applyFontSize(savedFontSize());
applyLibraryPrefs();

export const icons = () => window.lucide?.createIcons();
export const button = (label, icon, extra = '') => `<button class="btn ${extra}"><i data-lucide="${icon}"></i>${label}</button>`;
export const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
export const safeHref = (value, fallback = '#') => { try { const parsed = new URL(String(value ?? '')); if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return esc(parsed.href); } catch {} return fallback; };
export const operationName = operation => ({crop:'Crop',replace:'Replace',original:'Original',background_replace:'Background replacement'})[operation] || String(operation || 'Edit').replaceAll('_',' ').replace(/^./,c=>c.toUpperCase());
export function editSummary(operations=[]) {
  const counts=new Map(); operations.forEach(operation=>counts.set(operation,(counts.get(operation)||0)+1));
  return [...counts].map(([operation,count])=>`${operationName(operation)}${count>1?` ×${count}`:''}`).join(' + ');
}

// The stage headings make it obvious that a provider is queried twice on
// purpose: once by hash (exact) and once by similarity (reverse image).
