// Browser preferences, font size, and library display settings.
const FONT_SIZE_KEY = 'jiffle-font-size';
const allowedFontSizes = [14, 16, 18, 20];
const LIBRARY_PREFS_KEY = 'jiffle-library-preferences';
const defaultLibraryPrefs = {pageSize: 40, cardSize: 'medium', showCardInfo: true, inspectorWidth: 320, openLibraryInNewTab: true};
function libraryPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(LIBRARY_PREFS_KEY) || '{}');
    return {...defaultLibraryPrefs, ...saved};
  } catch { return {...defaultLibraryPrefs}; }
}
function saveLibraryPrefs(changes) {
  const next = {...libraryPrefs(), ...changes};
  try { localStorage.setItem(LIBRARY_PREFS_KEY, JSON.stringify(next)); } catch {}
  return next;
}
function searchDefaultMode() {
  return serverSearchDefaultMode === 'exact' ? 'exact' : 'contains';
}
function searchHelpHtml() {
  const mode = searchDefaultMode();
  const examples = mode === 'exact'
    ? '<li><code>cat</code> — exact tag</li><li><code>~cat</code> — any tag containing it</li>'
    : '<li><code>cat</code> — any tag containing it</li><li><code>=cat</code> — exact tag</li>';
  return `<strong>Search syntax</strong><ul>${examples}<li><code>\\=cat</code>, <code>\\~cat</code> — literal leading symbol</li><li><code>-tag</code> — exclude</li><li><code>author:</code>, <code>shelf:</code> — filters</li></ul>`;
}
function applyLibraryPrefs() {
  const prefs = libraryPrefs();
  const cardWidths = {small: 130, medium: 175, large: 230};
  document.documentElement.style.setProperty('--gallery-card-min', `${cardWidths[prefs.cardSize] || cardWidths.medium}px`);
  document.documentElement.style.setProperty('--inspector-width', `${prefs.inspectorWidth}px`);
  document.documentElement.classList.toggle('hide-card-info', !prefs.showCardInfo);
  return prefs;
}
const REVIEW_PREFS_KEY = 'jiffle-review-preferences';
const REVIEW_PAGE_SIZES = [20, 40, 60, 100];
const REVIEW_FILTERS = [
  {value: 'all', label: 'All'},
  {value: 'source_found', label: 'Source found'},
  {value: 'needs_source', label: 'Needs source'},
];
const defaultReviewPrefs = {pageSize: 60, filter: 'all'};
function reviewPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(REVIEW_PREFS_KEY) || '{}');
    const pageSize = REVIEW_PAGE_SIZES.includes(Number(saved.pageSize)) ? Number(saved.pageSize) : defaultReviewPrefs.pageSize;
    const filter = REVIEW_FILTERS.some(item => item.value === saved.filter) ? saved.filter : defaultReviewPrefs.filter;
    return {...defaultReviewPrefs, ...saved, pageSize, filter};
  } catch { return {...defaultReviewPrefs}; }
}
function saveReviewPrefs(changes) {
  const next = {...reviewPrefs(), ...changes};
  try { localStorage.setItem(REVIEW_PREFS_KEY, JSON.stringify(next)); } catch {}
  return next;
}
function applyFontSize(value) {
  const size = allowedFontSizes.includes(Number(value)) ? Number(value) : 16;
  document.documentElement.style.setProperty('--base-font-size', `${size}px`);
  try { localStorage.setItem(FONT_SIZE_KEY, String(size)); } catch {}
  return size;
}
function savedFontSize() {
  try { return Number(localStorage.getItem(FONT_SIZE_KEY)) || 16; } catch { return 16; }
}
applyFontSize(savedFontSize());
applyLibraryPrefs();

const icons = () => window.lucide?.createIcons();
const button = (label, icon, extra = '') => `<button class="btn ${extra}"><i data-lucide="${icon}"></i>${label}</button>`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const safeHref = (value, fallback = '#') => { try { const parsed = new URL(String(value ?? '')); if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return esc(parsed.href); } catch {} return fallback; };
const operationName = operation => ({crop:'Crop',replace:'Replace',original:'Original',background_replace:'Background replacement'})[operation] || String(operation || 'Edit').replaceAll('_',' ').replace(/^./,c=>c.toUpperCase());
function editSummary(operations=[]) {
  const counts=new Map(); operations.forEach(operation=>counts.set(operation,(counts.get(operation)||0)+1));
  return [...counts].map(([operation,count])=>`${operationName(operation)}${count>1?` ×${count}`:''}`).join(' + ');
}

// The stage headings make it obvious that a provider is queried twice on
// purpose: once by hash (exact) and once by similarity (reverse image).
