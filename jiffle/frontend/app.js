// Shared imports, DOM references, and cross-view state.
import {parseRoute, libraryHref, editorDraftKey, imageDraftFields, pickImageDraft, restoreImageDraft, restoreTrimDraft, selectionRulesMatch} from './ui_state.js';
import {api, waitForJob as pollJob} from './api.js';
const waitForJob = (idOrUrl, onProgress) => pollJob(
  typeof idOrUrl === 'number' || /^\d+$/.test(String(idOrUrl)) ? `/api/v1/jobs/${idOrUrl}` : idOrUrl,
  onProgress,
);

import {parseLibrarySearch, withAuthorFilter, toggleSearchTerm} from './library_search.js';
import {droppedUrl, transferFilenameHint} from './import_drop.js';
import {drawCompositionPreview, drawForegroundPreview} from './background_preview.js';
import {formatDateTime, formatDuration} from './time.js';
import {segmentsPayload, validateSegment, describeSegment, segmentDurationMs, parseTimecode, formatTimecode} from './trim.js';
import {normalizeTagInput, suggestionQuery} from './tag_input.js';
import {searchTokenSuggestionQuery, applySearchTokenSuggestion} from './tag_input.js';
import {clampCropBox, dragCropBox} from './crop_box.js';

const workspace = document.querySelector('#workspace');
const title = document.querySelector('#viewTitle');
const meta = document.querySelector('#viewMeta');
const actions = document.querySelector('#headerActions');
const statusText = document.querySelector('#statusText');
const jobStatus = document.querySelector('#jobStatus');
let currentView = 'library';
let renderEpoch = 0;
let editorCounts = {crop: 0, background: 0, trim: 0};
const collectionDraftRequests = new Map();
let collectionRequestSequence = 0;
const exportingCollections = new Set();
const exportedCollections = new Set();
let libraryOffset = 0;
let reviewOffset = 0;
let reviewSearching = false;
let reviewSelection = new Set();
let reviewSearchQueue = [];
let reviewSearchActive = new Set();
const reviewAccepting = new Set();
let reviewSearchApiWarned = false;
const reviewLocalSearches = new Map();
let selectedMedia = null;
let includeTag = ''; let excludeTag = '';
let librarySearch = '';
let serverSearchDefaultMode = 'contains';
let reloadLibrary = null;
let shelvesCatalog = [];
let shelfPalette = ['#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#6366f1', '#84cc16', '#f97316'];
const shelfToken = shelfOrName => String(shelfOrName?.token || shelfOrName?.name || shelfOrName || '').trim().replace(/\s+/g, '_');
const nextDefaultShelfColor = () => shelfPalette[shelvesCatalog.length % shelfPalette.length] || '#0ea5e9';
async function loadShelvesCatalog() {
  try {
    const res = await api('/api/v1/shelves');
    if (Array.isArray(res?.items)) shelvesCatalog = res.items;
    if (Array.isArray(res?.palette) && res.palette.length) shelfPalette = res.palette;
  } catch {}
  return shelvesCatalog;
}
function shelfDotsHtml(shelves) {
  const list = Array.isArray(shelves) ? shelves.filter(s => s && s.name) : [];
  if (!list.length) return '';
  return `<span class="shelf-dots">${list.map(s => `<span class="shelf-dot" style="--shelf-color:${esc(s.color)}" title="${esc('Shelf: ' + s.name)}"></span>`).join('')}</span>`;
}
function openShelfInLibrary(tokenOrShelf) {
  const token = shelfToken(tokenOrShelf);
  if (!token) return;
  const query = `shelf:${token}`;
  const href = `#library?q=${encodeURIComponent(query)}`;
  if (libraryPrefs().openLibraryInNewTab) {
    window.open(href, '_blank', 'noopener');
  } else {
    selectedMedia = null;
    librarySearch = query;
    libraryOffset = 0;
    saveViewState('library', {search: librarySearch, offset: 0, mediaType: '', selectedMediaId: null, scrollTop: 0, galleryScrollTop: 0});
    navigate(`library?q=${encodeURIComponent(query)}`);
  }
}
let monitoredCropJob = null;
let monitoredBackgroundJob = null;
let monitoredSetJob = null;
let reloadBackgroundCandidates = null;
let closeActiveLightbox = null;
let cleanupEditorModalKey = () => {};
let cleanupImportPaste = () => {};

const UI_STATE_KEY = 'jiffle-session-state-v1';
let uiState = (() => { try { const parsed = JSON.parse(sessionStorage.getItem(UI_STATE_KEY) || '{}'); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; } })();
function viewState(view) { const state = uiState[view]; return state && typeof state === 'object' && !Array.isArray(state) ? state : {}; }
function saveViewState(view, changes) {
  const next = {...viewState(view), ...changes};
  if (view === 'editor' && next.editingMediaId && Number(next.editingMediaId)===Number(next.targetMediaId) && next.editingRevisionId && imageDraftFields.some(key => key in changes)) {
    const key = editorDraftKey(next.editingMediaId, next.editingRevisionId);
    next.imageDrafts = {...next.imageDrafts, [key]: pickImageDraft(next)};
  }
  uiState = {...uiState, [view]: next};
  try { sessionStorage.setItem(UI_STATE_KEY, JSON.stringify(uiState)); } catch {}
}
function saveScrollState() {
  if (!currentView) return;
  const changes = {scrollTop:workspace.scrollTop};
  if (currentView === 'library') changes.galleryScrollTop = document.querySelector('#gallery')?.scrollTop || 0;
  saveViewState(currentView, changes);
}
function restoreScrollState(view) {
  requestAnimationFrame(() => {
    workspace.scrollTop = Number(viewState(view).scrollTop || 0);
    if (view === 'library') {
      const gallery = document.querySelector('#gallery');
      if (gallery) gallery.scrollTop = Number(viewState(view).galleryScrollTop || 0);
    }
  });
}

function activateImageDraft(mediaId, revisionId, tool) {
  const previous = viewState('editor');
  const key=editorDraftKey(mediaId,revisionId);
  if(!previous.imageDrafts?.[key]&&Object.keys(previous.imageDrafts||{}).some(value=>value.startsWith(`${Number(mediaId)}:`))){
    toast('This version has a separate draft. Coordinates and masks from another version were not applied.');
  }
  const restored = restoreImageDraft(previous, mediaId, revisionId);
  const chosen = tool || restored.tool || 'crop';
  saveViewState('editor', {...restored, tool: chosen, backgroundOpen: chosen === 'background',
    targetMediaId: Number(mediaId), trimTarget: false, trimMediaId: null});
}
function libraryTarget() { return libraryPrefs().openLibraryInNewTab ? '_blank' : '_self'; }
function libraryLinkClick(event) {
  // Leave default anchor behavior intact, including middle/Ctrl/Cmd-click.
  event.currentTarget.target = libraryTarget();
  saveScrollState();
}
function openEditorForMedia(media, tool = null) {
  const trim = media.type === 'video' || Boolean(media.is_animated);
  const requested = tool || (trim ? 'trim' : '');
  saveViewState('editor', {targetMediaId: Number(media.id), analysisId: null, trimTarget: trim,
    trimMediaId: null, requestedTool: requested, fromQueue: false});
  navigate(`editor?media=${media.id}${requested ? `&tool=${requested}` : ''}`);
}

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
// Provider diagnostics and review verdict helpers.
const diagnosticStageHeadings = {
  metadata: 'Metadata',
  exact_search: 'Exact search (file hash)',
  exact_download: 'Candidate download',
  perceptual_search: 'Similarity search (reverse image)',
};
const diagnosticStatusLabels = {
  matched: 'matched', no_result: 'no result', network_error: 'network error',
  authorization_error: 'authorization required', unavailable: 'unavailable',
  timeout: 'timed out', skipped: 'skipped', not_configured: 'not configured',
  not_supported: 'not supported',
};
// Sources whose account credentials widen the search: they either need a login
// outright or answer fewer results while anonymous.  Used to explain an empty
// search instead of claiming that nothing exists anywhere.
const AUTH_CAPABLE_PROVIDERS = new Set(['danbooru','e621','e926','gelbooru','rule34','furaffinity']);
const ERROR_DIAGNOSTIC_STATUSES = new Set(['network_error','timeout','unavailable','skipped']);
const diagnosticStatusIcons = {
  matched: 'check-circle', no_result: 'minus-circle', network_error: 'triangle-alert',
  authorization_error: 'key-round', unavailable: 'triangle-alert',
  timeout: 'clock', skipped: 'circle-slash', not_configured: 'key-round',
  not_supported: 'circle-slash',
};
function diagnosticCapabilities(diagnostics) {
  const list = (Array.isArray(diagnostics) ? diagnostics : []).filter(item => item && item.stage);
  const authProviders = new Set();
  const limitedProviders = new Set();
  const errorProviders = new Set();
  const okProviders = new Set();
  let checked = 0;
  const checkedStatuses = new Set(['matched','no_result','not_configured','authorization_error','network_error','timeout','unavailable','skipped']);
  list.forEach(item => {
    const name = String(item.provider || 'unknown').toLowerCase();
    const status = String(item.status || '');
    const code = String(item.code || '');
    if (checkedStatuses.has(status)) checked += 1;
    if (status === 'matched' || status === 'no_result') okProviders.add(name);
    const authRelated = status === 'authorization_error' || status === 'not_configured'
      || /auth|credential|access_denied/i.test(code);
    if (authRelated) authProviders.add(name);
    else if (status === 'no_result' && item.anonymous && AUTH_CAPABLE_PROVIDERS.has(name)) limitedProviders.add(name);
    const isUnresolvedLink = code === 'import.source_link_unresolved';
    if (!isUnresolvedLink && (
      ERROR_DIAGNOSTIC_STATUSES.has(status)
      || status === 'authorization_error'
      || /candidate_unavailable|hash_mismatch/i.test(code)
    )) {
      errorProviders.add(name);
    }
  });
  return {authProviders, limitedProviders, errorProviders, okProviders, checked};
}
function sourceBadge(tone, icon, text, title) {
  return `<span class="source-badge source-badge-${tone}" title="${esc(title)}"><i data-lucide="${icon}"></i>${text ? `<span>${esc(text)}</span>` : ''}</span>`;
}
function providerLabel(providers) {
  // Naming the providers on the badge is what makes a partial search visible at
  // a glance: an icon alone leaves "another source was never checked" hidden
  // until the search log is opened.
  const names = [...providers];
  const shown = names.slice(0, 3).join(', ');
  return names.length > 3 ? `${shown} +${names.length - 3}` : shown;
}
function reviewCardVerdictBadge({found = false, count = 0, diagnostics = [], outcome = ''} = {}) {
  const caps = diagnosticCapabilities(diagnostics);
  const badges = [];
  if (found) {
    badges.push(sourceBadge('found', 'check-circle', count ? String(count) : '',
      count ? `Source found: ${count} candidate${count === 1 ? '' : 's'} to confirm` : 'Source found'));
  }
  if (caps.errorProviders.size || outcome === 'unavailable') {
    const label = caps.errorProviders.size
      ? `Search incomplete (${[...caps.errorProviders].join(', ')}) — recheck to retry remaining sources.`
      : 'Search could not be completed — recheck to retry.';
    badges.push(sourceBadge('error', 'triangle-alert', '', label));
  } else if (!found && (outcome === 'no_source' || caps.checked || caps.okProviders.size)) {
    badges.push(sourceBadge('none', 'search-x', '',
      'No source found: every configured source was checked.'));
  }
  return badges.join('');
}
function sourceVerdictBadges({found = false, count = 0, diagnostics = [], outcome = ''} = {}) {
  const caps = diagnosticCapabilities(diagnostics);
  const badges = [];
  if (found) {
    badges.push(sourceBadge('found', 'check-circle', count ? String(count) : '',
      count ? `Source found: ${count} candidate${count === 1 ? '' : 's'} to confirm` : 'Source found'));
  }
  if (caps.authProviders.size) {
    badges.push(sourceBadge('auth', 'key-round', providerLabel(caps.authProviders),
      `Not checked without authorization: ${[...caps.authProviders].join(', ')}. Add credentials in Settings to search them.`));
  } else if (caps.limitedProviders.size) {
    badges.push(sourceBadge('limited', 'shield-question', providerLabel(caps.limitedProviders),
      `Searched anonymously on ${[...caps.limitedProviders].join(', ')}; signing in may find more.`));
  }
  if (caps.errorProviders.size) {
    badges.push(sourceBadge('error', 'triangle-alert', providerLabel(caps.errorProviders),
      `Source error while checking: ${[...caps.errorProviders].join(', ')}. Open the search log for details.`));
  }
  const clean = !found && !caps.errorProviders.size;
  if (clean && (outcome === 'no_source' || caps.okProviders.size || (!caps.authProviders.size && !caps.limitedProviders.size && caps.checked))) {
    badges.push(sourceBadge('none', 'search-x', '',
      'No source found: every configured source was checked.'));
  }
  return badges.join('');
}
function sourceOutcomeLabel(outcome, diagnostics) {
  const caps = diagnosticCapabilities(diagnostics);
  if (outcome === 'accepted') return 'Source found and verified';
  if (outcome === 'candidates') {
    return caps.errorProviders.size
      ? `Source candidates found · ${providerLabel(caps.errorProviders)} did not finish`
      : 'Source candidates found';
  }
  if (outcome === 'unavailable') return 'Search could not be completed';
  const errors = caps.errorProviders.size > 0;
  if (errors) return `Checked, but ${providerLabel(caps.errorProviders)} did not finish`;
  if (caps.limitedProviders.size) return 'Not found anonymously';
  return 'No source found · every source checked';
}
function historyDiagnostics(details) {
  const diagnostics = Array.isArray(details.provider_diagnostics) ? details.provider_diagnostics.map(item => ({...item})) : [];
  if (diagnostics.length) return diagnostics;
  return (Array.isArray(details.provider_errors) ? details.provider_errors : []).map(error => ({
    stage: 'provider', provider: error.provider || 'unknown', status: /auth|credential|access/i.test(error.code || '') ? 'authorization_error' : /candidate_(unavailable|hash_mismatch)/i.test(error.code || '') ? 'unavailable' : 'network_error',
    candidate_count: 0, code: error.code, message: error.message, remote_id: error.remote_id,
  }));
}
function historyDiagnosticSummary(details, diagnostics) {
  const status = details.search_status || details.search_state || details.search_outcome || (diagnostics.some(item => item.status === 'authorization_error') ? 'authorization_error' : diagnostics.some(item => item.status === 'network_error') ? 'network_error' : diagnostics.some(item => item.status === 'unavailable') ? 'candidate_download_failed' : 'no_result');
  const caps = diagnosticCapabilities(diagnostics);
  const tbibDownload = diagnostics.some(item => String(item.provider || '').toLowerCase() === 'tbib' && item.stage === 'exact_download' && item.status === 'unavailable');
  const tbibNetwork = diagnostics.some(item => {
    if (String(item.provider || '').toLowerCase() !== 'tbib') return false;
    return ['network_error', 'timeout', 'skipped'].includes(item.status);
  });
  if (status === 'candidate_download_failed') {
    if (tbibDownload) return 'TBIB returned a post, but the file could not be downloaded';
    const count = Number(details.exact_candidates_checked || 0);
    return count ? `Found ${count} candidates, but none passed verification` : 'A source was found, but its file could not be downloaded';
  }
  if (status === 'authorization_error' || caps.authProviders.size) return 'Source requires authorization';
  if (status === 'network_error' || caps.errorProviders.size) return tbibNetwork ? 'TBIB unavailable over the network' : 'A source was unavailable over the network';
  if (status === 'resolved') return 'Source found and verified';
  if (caps.limitedProviders.size) return 'Exact source not found anonymously - sign in for more';
  return 'Exact source not found';
}
function historyDiagnosticsHtml(details, item) {
  if (item.event_type === 'import.pending') {
    return '<details class="history-diagnostics"><summary>Provider diagnostics</summary><p>Resolving providers...</p></details>';
  }
  const diagnostics = historyDiagnostics(details);
  if (item.event_type === 'import.failed' && !diagnostics.length) return '';
  if (!diagnostics.length && !details.search_status && !details.search_state && !details.search_outcome) return '';
  const summary = historyDiagnosticSummary(details, diagnostics);
  return `<details class="history-diagnostics"><summary>${esc(summary)}</summary><ul>${diagnosticRowsHtml(diagnostics)}</ul></details>`;
}

function diagnosticResultCount(item) {
  // A source that was never queried (unsupported, unconfigured, or skipped)
  // has no meaningful result count to show.
  if (['not_supported', 'not_configured', 'skipped'].includes(item.status)) return '';
  const raw = item.raw_count != null ? Number(item.raw_count) : null;
  const threshold = item.min_confidence != null ? Number(item.min_confidence) : null;
  if (raw != null && threshold != null && (raw > 0 || item.status === 'matched')) {
    // A similarity provider can answer with hits that all sit below the kept
    // threshold, so show both numbers instead of a single confusing count.
    const above = item.above_threshold != null ? Number(item.above_threshold) : 0;
    let text = ` · ${raw} found, ${above} at ≥${threshold}%`;
    const kept = Number(item.candidate_count || 0);
    if (kept) text += ` · ${kept} candidate${kept === 1 ? '' : 's'}`;
    return text;
  }
  if (item.candidate_count == null) return '';
  const count = Number(item.candidate_count);
  // Older rows recorded only the raw hit count, so name the kept threshold
  // instead of letting a below-threshold match look like a candidate.
  const hint = item.stage === 'perceptual_search' && item.status === 'matched'
    ? ' (only ≥80% similarity are kept)' : '';
  return ` · ${count} result${count === 1 ? '' : 's'}${hint}`;
}
function diagnosticRowHtml(row) {
  const status = row.already_checked && row.status === 'no_result'
    ? 'no result (already checked)'
    : (diagnosticStatusLabels[row.status] || row.status || 'unknown');
  const count = row.already_checked ? '' : diagnosticResultCount(row);
  const remote = row.remote_id ? ` · #${esc(row.remote_id)}` : '';
  const confidence = row.confidence != null ? ` · ${Math.round(Number(row.confidence))}%` : '';
  const author = row.author ? ` · by ${esc(row.author)}` : '';
  const technical = row.code ? ` <code>${esc(row.code)}</code>` : '';
  const message = row.message ? `: ${esc(row.message)}` : '';
  const sourceLink = row.source_url
    ? ` · <a href="${esc(row.source_url)}" target="_blank" rel="noopener noreferrer">${esc(row.source_url)}</a>`
    : '';
  const icon = diagnosticStatusIcons[row.status] || 'info';
  return `<li class="diagnostic-row diagnostic-${esc(row.status || 'unknown')}"><i class="diagnostic-icon" data-lucide="${icon}"></i><span><strong>${esc(row.provider || 'unknown')}</strong> · ${esc(status)}${count}${remote}${confidence}${author}${technical}${message}${sourceLink}</span></li>`;
}
function diagnosticRowsHtml(diagnostics) {
  if (!diagnostics.length) return '<li>No provider diagnostics were recorded.</li>';
  const order = ['metadata', 'exact_search', 'exact_download', 'perceptual_search'];
  const byStage = new Map();
  diagnostics.forEach(item => {
    const stage = item.stage || 'provider';
    if (!byStage.has(stage)) byStage.set(stage, []);
    byStage.get(stage).push(item);
  });
  const stages = [...byStage.keys()].sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia === -1 ? order.length : ia) - (ib === -1 ? order.length : ib);
  });
  return stages.map(stage => {
    const heading = diagnosticStageHeadings[stage] || stage;
    return `<li class="diagnostic-stage">${esc(heading)}</li>`
      + byStage.get(stage).map(diagnosticRowHtml).join('');
  }).join('');
}

function toast(message, variant = false) {
  const node = document.querySelector('#toast');
  const savebar = document.querySelector('.builder-savebar');
  node.style.bottom = savebar ? `${window.innerHeight-savebar.getBoundingClientRect().top+10}px` : '';
  node.textContent = message;
  const tone = variant === true ? ' error' : variant === 'warn' ? ' warn' : '';
  node.className = `toast visible${tone}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.className = 'toast', 2600);
}

async function copyTextToClipboard(value) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {}
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  let copied = false;
  try {
    textarea.select();
    copied = document.execCommand('copy');
  } catch {}
  textarea.remove();
  if (!copied) throw new Error('Clipboard access is unavailable.');
}

// Small shared UI helpers (header, toast, clipboard).
function setHeader(name, detail = '', controls = '') {
  title.textContent = name;
  meta.textContent = detail;
  actions.innerHTML = controls;
  icons();
}

function findShelfByName(rawName) {
  const trimmed = String(rawName ?? '').trim().replace(/^"+|"+$/g, '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const slug = lower.replace(/\s+/g, '_');
  return shelvesCatalog.find(s => {
    const nameLower = String(s.name || '').trim().toLowerCase();
    const tokLower = shelfToken(s).toLowerCase();
    return nameLower === lower || tokLower === lower || tokLower === slug;
  }) || null;
}

function highlightSearchTokensHtml(value) {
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

function renderSearchBackdrop(inputNode, backdropNode) {
  if (!inputNode || !backdropNode) return;
  backdropNode.innerHTML = highlightSearchTokensHtml(inputNode.value);
  backdropNode.scrollLeft = inputNode.scrollLeft;
}

function bindSearchBackdrop(inputNode, backdropNode) {
  if (!inputNode || !backdropNode) return;
  const sync = () => renderSearchBackdrop(inputNode, backdropNode);
  inputNode.addEventListener('input', sync);
  inputNode.addEventListener('scroll', () => { backdropNode.scrollLeft = inputNode.scrollLeft; });
  sync();
}

// Shelf picker, shelf chips, and shelf CRUD helpers.
function shelfComboHtml({idPrefix, placeholder = 'Shelf...', value = '', color = '', title = 'Select an existing shelf or type a new name', actionsHtml = ''}) {
  const initialColor = color || nextDefaultShelfColor();
  const hasActions = Boolean(actionsHtml);
  return `<div id="${idPrefix}Combo" class="shelf-combo${hasActions ? ' has-inline-actions' : ''}"><label class="shelf-combo-color" title="Shelf color (click to change)"><span id="${idPrefix}ColorDot" class="shelf-dot-inline" style="--shelf-color:${esc(initialColor)}"></span><input id="${idPrefix}Color" type="color" class="shelf-color-input" value="${esc(initialColor)}"></label><input id="${idPrefix}Input" type="text" class="control shelf-combo-input" placeholder="${esc(placeholder)}" value="${esc(value)}" maxlength="80" autocomplete="off" spellcheck="false" title="${esc(title)}">${hasActions ? `<div class="shelf-combo-actions">${actionsHtml}</div>` : ''}<div id="${idPrefix}Suggest" class="tag-suggest shelf-combo-suggest" hidden></div></div>`;
}

async function resolveOrCreateShelf(rawName, color) {
  const name = String(rawName ?? '').trim();
  if (!name) return null;
  const existing = findShelfByName(name);
  if (existing) return {shelf: existing, created: false};
  const res = await api('/api/v1/shelves', {
    method: 'POST',
    body: JSON.stringify({name, color: color || nextDefaultShelfColor()}),
  });
  await loadShelvesCatalog();
  const resolved = shelvesCatalog.find(s => Number(s.id) === Number(res.shelf.id)) || res.shelf;
  return {shelf: resolved, created: Boolean(res.created)};
}

async function confirmAndDeleteShelf(shelfId, shelfName, onAfterDelete) {
  if (!confirm(`Delete shelf "${shelfName}" and remove it from all media items?`)) return false;
  try {
    await api(`/api/v1/shelves/${shelfId}`, {method: 'DELETE'});
    await loadShelvesCatalog();
    if (selectedMedia && Array.isArray(selectedMedia.shelves)) {
      selectedMedia.shelves = selectedMedia.shelves.filter(s => Number(s.id) !== Number(shelfId));
      renderShelvesSection(selectedMedia);
      updateCardShelfDotsInDom(selectedMedia.id, selectedMedia.shelves);
    }
    document.querySelectorAll('#gallery .media-card').forEach(card => {
      card.querySelectorAll('.shelf-dot').forEach(d => {
        if (d.title === `Shelf: ${shelfName}`) d.remove();
      });
      const dotsWrap = card.querySelector('.shelf-dots');
      if (dotsWrap && !dotsWrap.children.length) dotsWrap.remove();
    });
    if (currentView === 'library') reloadLibrary?.();
    syncLibraryShelfSelects?.();
    onAfterDelete?.();
    toast(`Deleted shelf: ${shelfName}`);
    return true;
  } catch (error) {
    toast(error.message, true);
    return false;
  }
}

function attachShelfCombo(comboNode, options = {}) {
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
    const available = shelvesCatalog.filter(s => !excludeIds || !excludeIds.has(Number(s.id)));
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
        if (selectedMedia && Array.isArray(selectedMedia.shelves)) {
          selectedMedia.shelves = selectedMedia.shelves.map(s => Number(s.id) === Number(matched.id) ? {...s, color: res.shelf.color} : s);
          renderShelvesSection(selectedMedia);
          updateCardShelfDotsInDom(selectedMedia.id, selectedMedia.shelves);
        }
        syncLibraryShelfSelects?.();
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

// Tag chips, tag input, search autocomplete, and search highlighting.
function tagHtml(tag, manual = false) {
  const parsed = parseLibrarySearch(librarySearch);
  const tagLower = String(tag ?? '').toLowerCase();
  const included = parsed.includedTags.some(t => t.toLowerCase() === tagLower);
  const excluded = parsed.excludedTags.some(t => t.toLowerCase() === tagLower);
  const state = included ? ' included' : excluded ? ' excluded' : '';
  const remove = manual ? `<button type="button" class="tag-remove" data-remove-tag="${esc(tag)}" title="Remove tag"><i data-lucide="x"></i></button>` : '';
  return `<span class="tag tag-filter${state}${manual ? ' manual' : ''}" data-include-tag="${esc(tag)}" role="button" tabindex="0" title="${manual ? 'Manual tag - click to add to search' : 'Add to search'}">${esc(tag)}${remove}<button type="button" class="tag-exclude" data-exclude-tag="${esc(tag)}" title="Exclude from search"><i data-lucide="circle-minus"></i></button></span>`;
}

function authorHtml(author) {
  if (!author) return '<span class="muted-value">Unknown author</span>';
  const selectedAuthors = parseLibrarySearch(librarySearch).authors;
  return author.split(',').map(value => value.trim()).filter(Boolean).map(value => {
    const selected = selectedAuthors.some(a => a.toLowerCase() === value.toLowerCase()) ? ' included' : '';
    return `<button type="button" class="tag tag-filter author-filter${selected}" data-include-author="${esc(value)}" title="Search by author">${esc(value)}</button>`;
  }).join('');
}

function bindAuthorFilters(container = document) {
  container.querySelectorAll('[data-include-author]').forEach(node => {
    node.onclick = () => applyAuthorFilter(node.dataset.includeAuthor);
  });
}

function applyAuthorFilter(author) {
  const input = document.querySelector('#search');
  if (!input) return;
  librarySearch = withAuthorFilter(input.value.trim(), author);
  input.value = librarySearch;
  renderSearchBackdrop(input, document.querySelector('#searchBackdrop'));
  libraryOffset = 0;
  if (reloadLibrary) reloadLibrary(); else showLibrary();
}

function appendSearchTerm(term) {
  const input = document.querySelector('#search');
  if (!input) return;
  librarySearch = toggleSearchTerm(input.value.trim(), term);
  input.value = librarySearch;
  renderSearchBackdrop(input, document.querySelector('#searchBackdrop'));
  libraryOffset = 0;
  if (reloadLibrary) reloadLibrary(); else showLibrary();
}

function shelvesSectionHtml(media) {
  const mediaShelves = Array.isArray(media.shelves) ? media.shelves : [];
  const parsed = parseLibrarySearch(librarySearch);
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

function updateCardShelfDotsInDom(mediaId, shelves) {
  const cardPreview = document.querySelector(`.media-card[data-id="${mediaId}"] .media-card-preview`);
  if (!cardPreview) return;
  cardPreview.querySelector('.shelf-dots')?.remove();
  const dotsHtml = shelfDotsHtml(shelves);
  if (dotsHtml) cardPreview.insertAdjacentHTML('beforeend', dotsHtml);
}

let syncLibraryShelfSelects = null;

function renderShelvesSection(media) {
  const pane = document.querySelector('#inspector');
  const section = pane?.querySelector('.shelves-section');
  if (!pane || !section) return;
  section.outerHTML = shelvesSectionHtml(media);
  bindShelvesSection(pane, media);
  icons();
}

function bindShelvesSection(pane, media) {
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
        if (selectedMedia && Number(selectedMedia.id) === Number(media.id)) {
          selectedMedia.shelves = (selectedMedia.shelves || []).map(s => Number(s.id) === shelfId ? {...s, color: res.shelf.color} : s);
          renderShelvesSection(selectedMedia);
          updateCardShelfDotsInDom(selectedMedia.id, selectedMedia.shelves);
        }
        syncLibraryShelfSelects?.();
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
        if (Array.isArray(res.shelves)) shelvesCatalog = res.shelves;
        const updatedShelves = res.media_shelves?.[String(media.id)] || [];
        if (selectedMedia && Number(selectedMedia.id) === Number(media.id)) {
          selectedMedia.shelves = updatedShelves;
          renderShelvesSection(selectedMedia);
        }
        updateCardShelfDotsInDom(media.id, updatedShelves);
        syncLibraryShelfSelects?.();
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
      if (Array.isArray(res.shelves)) shelvesCatalog = res.shelves;
      const updatedShelves = res.media_shelves?.[String(media.id)] || [];
      if (selectedMedia && Number(selectedMedia.id) === Number(media.id)) {
        selectedMedia.shelves = updatedShelves;
        renderShelvesSection(selectedMedia);
      }
      updateCardShelfDotsInDom(media.id, updatedShelves);
      syncLibraryShelfSelects?.();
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

function tagsSectionHtml(media) {
  const manual = new Set(media.manual_tags || []);
  const chips = media.tags.map(tag => tagHtml(tag, manual.has(tag))).join('') || 'No tags';
  return `<details class="tag-section field" open><summary><span>Tags</span><span class="badge">${media.tags.length}</span></summary>`
    + `<div class="tag-scroll"><div class="tags">${chips}</div></div>`
    + '<div class="tag-add"><input id="tagAddInput" class="control" placeholder="Add tag..." autocomplete="off" spellcheck="false" maxlength="200"><div id="tagSuggest" class="tag-suggest" hidden></div></div>'
    + '</details>';
}

function bindTagChips(container) {
  container.querySelectorAll('[data-include-tag]').forEach(node => {
    const include = () => appendSearchTerm(node.dataset.includeTag);
    node.onclick = event => { if (!event.target.closest('[data-exclude-tag]') && !event.target.closest('[data-remove-tag]')) include(); };
    node.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); include(); } };
  });
  container.querySelectorAll('[data-exclude-tag]').forEach(node => node.onclick = event => { event.stopPropagation(); appendSearchTerm(`-${node.dataset.excludeTag}`); });
  container.querySelectorAll('[data-remove-tag]').forEach(node => node.onclick = event => { event.stopPropagation(); removeMediaTag(node.dataset.removeTag); });
}

function bindTagSection(pane, media) {
  bindTagChips(pane);
  attachTagInput(pane.querySelector('#tagAddInput'), pane.querySelector('#tagSuggest'), media.id);
}

function renderTagSection(media) {
  const pane = document.querySelector('#inspector');
  const section = pane?.querySelector('.tag-section');
  if (!pane || !section) return;
  section.outerHTML = tagsSectionHtml(media);
  bindTagSection(pane, media);
  icons();
}

function applyTagChange(media) {
  if (!selectedMedia || Number(selectedMedia.id) !== Number(media.id)) return;
  selectedMedia = media;
  renderTagSection(media);
}

async function addMediaTag(mediaId, rawTag, input, suggest) {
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

async function removeMediaTag(tag) {
  if (!selectedMedia) return;
  const mediaId = selectedMedia.id;
  try {
    const media = await api(`/api/v1/media/${mediaId}/tags?tag=${encodeURIComponent(tag)}`, {method:'DELETE'});
    applyTagChange(media);
    toast(`Removed tag: ${tag}`);
  } catch (error) { toast(error.message, true); }
}

let tagSuggestToken = 0;

const escapeHtml = esc;

function attachTagInput(input, suggest, mediaId) {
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
    const token = ++tagSuggestToken;
    try {
      const data = await api(`/api/v1/tags?q=${encodeURIComponent(prefix)}&limit=20`);
      if (token !== tagSuggestToken) return;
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

function attachSearchAutocomplete(input, suggest, onPick) {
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
    const token = ++tagSuggestToken;
    try {
      const data = await api(`/api/v1/tags?q=${encodeURIComponent(prefix)}&limit=20`);
      if (token !== tagSuggestToken) return;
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

// Background job polling and scan/import monitors.
async function runJob(start, onCreated) {
  const created = await start();
  onCreated?.(created);
  const job = await waitForJob(created.status_url, value => {
    if (value.type === 'source_set_import') renderSetStatus(value);
    else jobStatus.textContent = value.message || `${value.type}: ${value.progress}%`;
  });
  jobStatus.textContent = '';
  return job;
}

function renderSetStatus(current) {
  const partial = current.result || {};
  const processed = current.processed ?? partial.processed ?? 0;
  const total = current.total ?? partial.total ?? '?';
  const name = current.result?.set?.name || current.set?.name || 'e621 set';
  const stopping = Boolean(current.cancel_requested);
  const phase = {fetch_set: 'fetching set', importing_posts: 'importing posts', finalizing: 'finalizing'}[partial.phase] || 'importing posts';
  const elapsed = partial.elapsed_ms != null ? ` · ${formatDuration(partial.elapsed_ms)}` : '';
  const active = Array.isArray(partial.active_post_ids) && partial.active_post_ids.length
    ? ` · active: ${partial.active_post_ids.map(id => `#${esc(id)}`).join(', ')}` : '';
  const last = partial.last_completed_post_id ? ` · last: #${esc(partial.last_completed_post_id)}` : '';
  jobStatus.innerHTML = `<span>${esc(name)}: ${esc(phase)} · ${current.progress ?? 0}% · ${processed}/${total}${elapsed}${active}${last}${stopping ? ' · stopping after current post' : ''}</span><button id="stopSetImport" class="status-stop" title="Stop set import" ${stopping ? 'disabled' : ''}><i data-lucide="square"></i></button>`;
  const stop = document.querySelector('#stopSetImport');
  if (stop && !stopping) stop.onclick = async () => { stop.disabled = true; jobStatus.querySelector('span').textContent += ' · stopping after current post'; await api(`/api/v1/set-import-jobs/${current.id}/cancel`, {method:'POST'}); };
  icons();
}

async function monitorSetImport(job) {
  if (!job || monitoredSetJob === job.id) return;
  monitoredSetJob = job.id;
  try {
    let current = job;
    for (;;) {
      renderSetStatus(current);
      const state = await api(`/api/v1/jobs/${job.id}`);
      if (state.status === 'completed' || state.status === 'failed') break;
      current = state;
      await new Promise(resolve => setTimeout(resolve, 700));
    }
  } catch {}
  if (monitoredSetJob === job.id) { monitoredSetJob = null; jobStatus.textContent = ''; refreshCounts(); if (currentView === 'import') showImport(); }
}

async function restoreSetImportMonitor() {
  try {
    const active = await api('/api/v1/set-import-jobs/active');
    if (active.job) monitorSetImport(active.job);
  } catch {}
}

async function monitorCropScan(job) {
  if (!job || monitoredCropJob === job.id) return;
  monitoredCropJob = job.id;
  const render = current => {
    jobStatus.innerHTML = `<span>Crop scan: ${current.progress}% · ${current.scanned ?? 0}/${current.total ?? '?'} · ${current.candidates ?? 0} found</span><button id="stopCropScan" class="status-stop" title="Stop crop scan"><i data-lucide="square"></i></button>`;
    const stop=document.querySelector('#stopCropScan'); stop.disabled=Boolean(current.cancel_requested); stop.onclick=async()=>{stop.disabled=true;await api(`/api/v1/crop-scan-jobs/${current.id}/cancel`,{method:'POST'})}; icons();
  };
  try {
    let current=job;
    for (;;) {
      render(current);
      await new Promise(resolve=>setTimeout(resolve,700));
      const active=await api('/api/v1/crop-scan-jobs/active');
      if(!active.job)break; current=active.job;
    }
  } catch {}
  if(monitoredCropJob===job.id){monitoredCropJob=null;jobStatus.textContent='';refreshCounts();}
}

async function restoreCropScanMonitor(){try{const active=await api('/api/v1/crop-scan-jobs/active');if(active.job)monitorCropScan(active.job)}catch{}}

async function monitorBackgroundScan(job) {
  if (!job || monitoredBackgroundJob === job.id) return;
  monitoredBackgroundJob = job.id;
  const render = current => {
    jobStatus.innerHTML = `<span>Background scan: ${current.progress ?? 0}% · ${current.scanned ?? 0}/${current.total ?? '?'} · ${current.candidates ?? 0} found</span><button id="stopBackgroundScan" class="status-stop" title="Stop background scan"><i data-lucide="square"></i></button>`;
    const stop=document.querySelector('#stopBackgroundScan');
    stop.disabled=Boolean(current.cancel_requested);
    stop.onclick=async()=>{stop.disabled=true;await api(`/api/v1/background-scan-jobs/${current.id}/cancel`,{method:'POST'})};
    icons();
  };
  try {
    let current=job;
    for (;;) {
      render(current);
      await new Promise(resolve=>setTimeout(resolve,700));
      const active=await api('/api/v1/background-scan-jobs/active');
      if(!active.job)break;
      current=active.job;
    }
  } catch {}
  if(monitoredBackgroundJob===job.id){
    monitoredBackgroundJob=null;
    jobStatus.textContent='';
    if(reloadBackgroundCandidates)reloadBackgroundCandidates();
  }
}

async function restoreBackgroundScanMonitor(){try{const active=await api('/api/v1/background-scan-jobs/active');if(active.job)monitorBackgroundScan(active.job)}catch{}}

// Library view: search, filters, gallery, inspector binding.
const MEDIA_TYPE_MODES = [
  {value: '', label: 'All media', icon: 'layers'},
  {value: 'image', label: 'Static images', icon: 'image'},
  {value: 'video', label: 'Videos', icon: 'film'},
  {value: 'animated', label: 'Animated / GIF', icon: 'sparkles'},
  {value: 'motion', label: 'Video + Animated (all moving)', icon: 'clapperboard'},
];

const LIBRARY_SORT_MODES = [
  {value: 'newest', label: 'Newest first'},
  {value: 'oldest', label: 'Oldest first'},
  {value: 'resolution', label: 'Highest resolution'},
  {value: 'file_size', label: 'Largest file'},
  {value: 'least_used', label: 'Least used in collections'},
  {value: 'most_used', label: 'Most used in collections'},
  {value: 'shelf', label: 'By shelf'},
  {value: 'random', label: 'Random'},
];

async function showLibrary() {
  const epoch=renderEpoch;
  try {
    const settings = await api('/api/v1/settings');
    if (epoch === renderEpoch) serverSearchDefaultMode = settings.search_default_mode === 'exact' ? 'exact' : 'contains';
  } catch {}
  if (epoch !== renderEpoch) return;
  let loadSeq = 0;
  const state = viewState('library');
  librarySearch = state.search ?? librarySearch;
  libraryOffset = Number(state.offset ?? libraryOffset);
  let selectedLibraryIds = new Set();
  let lastSelectedLibraryId = null;
  let currentLibraryItems = [];
  let currentMediaType = state.mediaType || '';
  let currentSort = state.sort || 'newest';
  const prefs = applyLibraryPrefs();
  setHeader('Library', '', button('Import', 'upload', 'primary'));
  actions.querySelector('button').onclick = () => navigate('import');
  const bulkActionsHtml = '<button id="bulkAddShelf" type="button" class="shelf-inline-action add" title="Add selected items to shelf (or create shelf if new)"><i data-lucide="plus"></i></button><button id="bulkRemoveShelf" type="button" class="shelf-inline-action remove" title="Remove selected items from shelf"><i data-lucide="minus"></i></button>';
  workspace.innerHTML = `<div class="library-layout"><div class="library-main">
    <div class="toolbar">
      <div class="search-wrap has-leading-tools has-search-help"><button id="mediaTypeBtn" type="button" class="search-inline-btn" title="Media type: All media"><i data-lucide="layers"></i></button><div id="mediaTypeMenu" class="search-popover-menu media-type-popover" hidden>${MEDIA_TYPE_MODES.map(mode => `<button type="button" class="search-popover-item" data-media-type-value="${mode.value}"><span class="popover-item-label"><i data-lucide="${mode.icon}"></i><span>${esc(mode.label)}</span></span></button>`).join('')}</div><button id="librarySortBtn" type="button" class="search-inline-btn" title="Sort: Newest first"><i data-lucide="arrow-up-down"></i></button><div id="librarySortMenu" class="search-popover-menu" hidden>${LIBRARY_SORT_MODES.map(mode => `<button type="button" class="search-popover-item" data-sort-value="${mode.value}"><span>${esc(mode.label)}</span></button>`).join('')}</div><div id="searchBackdrop" class="search-backdrop" aria-hidden="true"></div><input id="search" class="control search has-backdrop" placeholder="Tag, author, domain, source, shelf:, or id:123" autocomplete="off" spellcheck="false"><button id="searchHelpBtn" type="button" class="icon-btn search-help-btn" title="Search syntax" aria-label="Search syntax"><i data-lucide="info"></i></button><button id="clearSearch" type="button" class="icon-btn" title="Clear search" ${librarySearch ? '' : 'hidden'}><i data-lucide="x"></i></button><button id="searchBtn" type="button" class="icon-btn" title="Search"><i data-lucide="search"></i></button><div id="searchHelpPopover" class="search-help-popover" role="dialog" aria-label="Search syntax" hidden>${searchHelpHtml()}</div><div id="librarySearchSuggest" class="tag-suggest" hidden></div></div>
      <button id="selectAllLibraryPage" type="button" class="icon-btn" title="Select all items on this page"><i data-lucide="check-square"></i></button>
      ${shelfComboHtml({idPrefix: 'bulkShelf', placeholder: 'Shelf...', value: state.bulkShelfName || '', title: 'Select an existing shelf or type a new name', actionsHtml: bulkActionsHtml})}
    </div>
    <div id="gallery" class="gallery"></div><div id="pager" class="pager"></div></div><div id="inspectorResize" class="inspector-resize" title="Resize panel"></div><aside id="inspector" class="inspector"><div class="empty">Select a file</div></aside></div>`;
  const searchInput = document.querySelector('#search');
  const searchBackdrop = document.querySelector('#searchBackdrop');
  searchInput.value = librarySearch;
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
  syncLibraryShelfSelects = populateLibraryShelves;
  loadShelvesCatalog().then(() => { if (epoch === renderEpoch && currentView === 'library') populateLibraryShelves(); });

  const updateFooterStatus = () => {
    if (selectedLibraryIds.size > 0) {
      statusText.innerHTML = `<span>Showing ${currentLibraryItems.length}</span> <span class="status-selected-badge">${selectedLibraryIds.size} selected</span>`;
    } else {
      statusText.textContent = `Showing ${currentLibraryItems.length}`;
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
      if (Array.isArray(res.shelves)) shelvesCatalog = res.shelves;
      const mediaShelvesMap = res.media_shelves || {};
      currentLibraryItems.forEach(item => {
        if (Object.prototype.hasOwnProperty.call(mediaShelvesMap, String(item.id))) {
          item.shelves = mediaShelvesMap[String(item.id)];
          updateCardShelfDotsInDom(item.id, item.shelves);
        }
      });
      if (selectedMedia && Object.prototype.hasOwnProperty.call(mediaShelvesMap, String(selectedMedia.id))) {
        selectedMedia.shelves = mediaShelvesMap[String(selectedMedia.id)];
        renderShelvesSection(selectedMedia);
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
    librarySearch = document.querySelector('#search').value.trim();
    renderSearchBackdrop(searchInput, searchBackdrop);
    const clearBtn = document.querySelector('#clearSearch');
    if (clearBtn) clearBtn.hidden = !document.querySelector('#search').value;
    const parsedSearch = parseLibrarySearch(librarySearch);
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
    saveViewState('library', {search:librarySearch, offset:libraryOffset, mediaType:selectedType, sort});
    const currentRoute = parseRoute(location.hash);
    if((currentRoute.id && librarySearch!==`id:${currentRoute.id}`) || ((currentRoute.params.has('q') || currentRoute.params.has('shelf')) && librarySearch !== (currentRoute.params.get('q') || (currentRoute.params.get('shelf') ? `shelf:${currentRoute.params.get('shelf').trim().replace(/\s+/g, '_')}` : '')).trim()))history.replaceState(null,'','#library');
    const data = await api(`/api/v1/media?limit=${pageSize}&offset=${libraryOffset}${textFilter}&type=${encodeURIComponent(type)}&sort=${encodeURIComponent(sort)}${authorFilter}${domainFilter}${sourceFilter}${shelfFilter}${idFilter}${parentFilter}${flagFilter}${orientationFilter}${dimensionFilter}${filters}`);
    if (epoch !== renderEpoch || seq !== loadSeq || !document.querySelector('#gallery')) return;
    currentLibraryItems = data.items || [];
    meta.textContent = `${data.page.total} files`;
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
    if (selectedMedia) document.querySelector(`.media-card[data-id="${selectedMedia.id}"]`)?.classList.add('selected');
    updateBulkSelectionUi();
    const from = data.page.total ? libraryOffset + 1 : 0;
    const to = Math.min(libraryOffset + data.items.length, data.page.total);
    document.querySelector('#pager').innerHTML = `<span class="page-range">${from}-${to} of ${data.page.total}</span><label class="toolbar-count" title="Items per page"><span>Per page</span><select id="pageSize" class="control">${[20,40,60,100].map(size => `<option value="${size}" ${size === pageSize ? 'selected' : ''}>${size}</option>`).join('')}</select></label><button class="btn" id="prev" ${libraryOffset === 0 ? 'disabled' : ''}><i data-lucide="chevron-left"></i>Previous</button><button class="btn" id="next" ${libraryOffset + pageSize >= data.page.total ? 'disabled' : ''}>Next<i data-lucide="chevron-right"></i></button>`;
    document.querySelector('#pageSize').onchange = event => { saveLibraryPrefs({pageSize: Number(event.target.value)}); libraryOffset = 0; load(); };
    document.querySelector('#prev').onclick = () => { libraryOffset = Math.max(0, libraryOffset - pageSize); load(); };
    document.querySelector('#next').onclick = () => { libraryOffset += pageSize; load(); };
    if (selectedMedia) {
      const authorContainer = document.querySelector('#inspector .author-tags');
      if (authorContainer) {
        authorContainer.innerHTML = authorHtml(selectedMedia.author);
        bindAuthorFilters(authorContainer);
      }
      renderShelvesSection(selectedMedia);
      const tagSection = document.querySelector('#inspector .tag-section');
      if (tagSection) {
        tagSection.outerHTML = tagsSectionHtml(selectedMedia);
        bindTagSection(document.querySelector('#inspector'), selectedMedia);
        icons();
      }
    }
    icons();
  };
  reloadLibrary = load;
  const clearSearchBtn = document.querySelector('#clearSearch');
  searchInput.addEventListener('input', () => { clearSearchBtn.hidden = !searchInput.value; });
  clearSearchBtn.onclick = () => { searchInput.value = ''; renderSearchBackdrop(searchInput, searchBackdrop); clearSearchBtn.hidden = true; libraryOffset = 0; load(); };
  attachSearchAutocomplete(searchInput, document.querySelector('#librarySearchSuggest'), () => { renderSearchBackdrop(searchInput, searchBackdrop); clearSearchBtn.hidden = !searchInput.value; libraryOffset = 0; load(); });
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
  document.querySelector('#searchBtn').onclick = () => { libraryOffset = 0; load(); };
  searchInput.onkeydown = event => { if (event.key === 'Enter' && !event.defaultPrevented) { libraryOffset = 0; load(); } };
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
      libraryOffset = 0;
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
      libraryOffset = 0;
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
  const selectedId = Number(state.selectedMediaId || 0);
  if(epoch!==renderEpoch)return;
  if (selectedId) { try { await inspectMedia(selectedId); } catch { saveViewState('library',{selectedMediaId:null}); } }
  restoreScrollState('library');
}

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

// Import view and import history.
async function showImport() {
  const epoch=renderEpoch;
  setHeader('Import', 'Drop an image or paste a link');
  const [history] = await Promise.all([
    api('/api/v1/history?limit=100&entity_type=background_job'),
    loadShelvesCatalog(),
  ]);
  if(epoch!==renderEpoch||currentView!=='import')return;
  const importState = viewState('import');
  const historyLabels = {'import.pending':'Importing','import.accepted':'Imported','import.review':'Waiting for review','import.duplicate':'Already imported','import.rejected':'Review rejected','import.failed':'Import failed','import.set_completed':'Set imported','import.set_partial':'Set partially imported','import.set_cancelled':'Set import stopped'};
  const historyRows = history.items.map(item => renderHistoryRow(item, historyLabels)).join('');
  const initialShelf = shelvesCatalog.find(s => Number(s.id) === Number(importState.importShelfId)) || findShelfByName(importState.importShelfName) || null;
  const initialShelfName = initialShelf ? initialShelf.name : (importState.importShelfName || '');
  const initialShelfColor = initialShelf ? initialShelf.color : nextDefaultShelfColor();
  workspace.innerHTML = `<div class="page"><section id="dropImport" class="drop-import" tabindex="0"><i data-lucide="upload-cloud"></i><strong>Drop a file, image link, or post link here</strong><span>Paste an image, video, or URL into this window</span><input id="fileImport" type="file" accept="image/*,video/*" multiple hidden><button id="chooseImport" type="button" class="btn primary"><i data-lucide="file-up"></i>Choose file</button><input id="pasteImport" class="control" type="url" placeholder="https://..." aria-label="Image or post URL"><button id="submitUrlImport" type="button" class="btn"><i data-lucide="link"></i>Resolve and import</button><div class="import-shelf-controls"><label class="import-shelf-check" title="Assign all imported files in this batch (including already-imported duplicates) to the selected shelf"><input id="importUseShelf" type="checkbox" ${importState.importUseShelf ? 'checked' : ''}><span>Add to shelf</span></label><div id="importShelfBar" class="import-shelf-bar" ${importState.importUseShelf ? '' : 'hidden'}>${shelfComboHtml({idPrefix: 'importShelf', placeholder: 'Shelf...', value: initialShelfName, color: initialShelfColor, title: 'Select an existing shelf or type a new name'})}<button id="importCreateShelfBtn" type="button" class="icon-btn" title="Create or confirm shelf"><i data-lucide="plus"></i></button><button id="openImportShelfLibrary" type="button" class="icon-btn" title="Open selected shelf in Library"><i data-lucide="images"></i></button></div></div><div id="importResolveStatus" class="muted" aria-live="polite"></div></section><section class="import-history"><div class="page-head"><h2>Import history</h2><span class="badge">${history.page.total}</span></div><div class="item-list">${historyRows || '<div class="empty">History is empty</div>'}</div></section></div>`;
  const drop = document.querySelector('#dropImport'); const fileInput = document.querySelector('#fileImport');
  const useShelfInput = document.querySelector('#importUseShelf');
  const shelfBar = document.querySelector('#importShelfBar');
  const openShelfLibBtn = document.querySelector('#openImportShelfLibrary');
  const createShelfBtn = document.querySelector('#importCreateShelfBtn');
  let importShelfCombo = null;

  const syncImportShelfUi = () => {
    const useShelf = Boolean(useShelfInput?.checked);
    if (shelfBar) shelfBar.hidden = !useShelf;
    const activeShelf = importShelfCombo?.getShelf() || null;
    const name = importShelfCombo?.getName() || '';
    if (openShelfLibBtn) openShelfLibBtn.disabled = !activeShelf;
    saveViewState('import', {importUseShelf: useShelf, importShelfId: activeShelf ? Number(activeShelf.id) : null, importShelfName: name});
  };
  const confirmOrCreateImportShelf = async () => {
    const name = importShelfCombo?.getName() || '';
    if (!name) { toast('Enter a shelf name', true); importShelfCombo?.input.focus(); return null; }
    const color = importShelfCombo?.getColor() || nextDefaultShelfColor();
    try {
      const resolved = await resolveOrCreateShelf(name, color);
      if (!resolved?.shelf) return null;
      useShelfInput.checked = true;
      importShelfCombo?.setName(resolved.shelf.name);
      syncImportShelfUi();
      toast(resolved.created ? `Created shelf: ${resolved.shelf.name}` : `Selected shelf: ${resolved.shelf.name}`);
      return resolved.shelf;
    } catch (error) {
      toast(error.message, true);
      return null;
    }
  };
  importShelfCombo = attachShelfCombo(document.querySelector('#importShelfCombo'), {
    onChange: () => syncImportShelfUi(),
    onPick: ({shelf, isCreateOption}) => {
      if (isCreateOption || !shelf) {
        confirmOrCreateImportShelf();
      } else {
        useShelfInput.checked = true;
        syncImportShelfUi();
      }
    },
    onSubmit: () => confirmOrCreateImportShelf(),
  });
  syncImportShelfUi();
  useShelfInput.onchange = () => syncImportShelfUi();
  openShelfLibBtn.onclick = () => {
    const activeShelf = importShelfCombo?.getShelf();
    if (activeShelf) openShelfInLibrary(activeShelf);
  };
  createShelfBtn.onclick = () => confirmOrCreateImportShelf();
  const resolveImportShelfId = async () => {
    if (!useShelfInput?.checked) return null;
    const name = importShelfCombo?.getName() || '';
    if (!name) return null;
    try {
      const resolved = await resolveOrCreateShelf(name, importShelfCombo?.getColor() || nextDefaultShelfColor());
      if (resolved?.shelf) {
        importShelfCombo?.setName(resolved.shelf.name);
        syncImportShelfUi();
        return Number(resolved.shelf.id);
      }
    } catch (error) {
      toast(error.message, true);
    }
    return null;
  };
  const updateQueuedHistoryRow = (jobId, job) => {
    const row = document.querySelector(`.import-history .history-row[data-history-job-id="${jobId}"]`);
    if (!row || !job) return;
    if (job.status === 'pending' || job.status === 'running') {
      const msgNode = row.querySelector('.history-diagnostics p');
      if (msgNode && job.message) msgNode.textContent = job.message;
      return;
    }
    const outcome = job.status === 'completed' ? (job.result?.outcome || 'accepted') : 'failed';
    const eventType = outcome.startsWith('set_') ? `import.${outcome}` : `import.${outcome}`;
    const detailsObj = {
      ...(job.result?.resolution || {}),
      ...(job.result || {}),
      ...(job.error ? {code: job.error.code, message: job.error.message} : {}),
    };
    const temp = document.createElement('div');
    temp.innerHTML = renderHistoryRow({
      entity_id: jobId,
      event_type: eventType,
      details_json: JSON.stringify(detailsObj),
      created_at: job.finished_at || job.created_at || new Date().toISOString(),
    }, historyLabels);
    const replacement = temp.firstElementChild;
    if (replacement) {
      row.replaceWith(replacement);
      replacement.querySelectorAll('.open-import-media').forEach(node => node.onclick = libraryLinkClick);
      icons();
    }
  };
  const showQueued = created => {
    const ids = Array.isArray(created.job_ids) && created.job_ids.length ? created.job_ids : [created.job_id];
    const list = document.querySelector('.import-history .item-list');
    const empty = list?.querySelector('.empty');
    if (empty) empty.remove();
    if (list) {
      ids.forEach(jobId => {
        if (list.querySelector(`.history-row[data-history-job-id="${jobId}"]`)) return;
        list.insertAdjacentHTML('afterbegin', `<article class="history-row" data-history-job-id="${esc(jobId)}"><i data-lucide="loader-circle" class="spin"></i><div><strong>Importing</strong><small>Import #${jobId}</small><details class="history-diagnostics"><summary>Provider diagnostics</summary><p>Resolving providers...</p></details></div><time>now</time></article>`);
      });
    }
    const badge = document.querySelector('.import-history .badge');
    if (badge) badge.textContent = String(Number(badge.textContent) + ids.length);
    const status = document.querySelector('#importResolveStatus');
    if (status) status.textContent = ids.length > 1 ? `Resolving ${ids.length} imports...` : `Resolving import #${created.job_id}...`;
    icons();
  };
  const awaitImportJobs = async res => {
    showQueued(res);
    if (res.job_ids?.length > 1) {
      const total = res.job_ids.length;
      let done = 0;
      jobStatus.textContent = `Importing 1/${total}...`;
      const jobs = await Promise.all(res.job_ids.map(id => waitForJob(id, value => {
        updateQueuedHistoryRow(id, value);
        if (value.type === 'source_set_import') renderSetStatus(value);
        else jobStatus.textContent = `Importing ${Math.min(total, done + 1)}/${total}...`;
      }).catch(error => ({
        id,
        status: 'failed',
        error: {message: error?.message || 'Import failed'},
        result: {outcome: 'failed'},
      })).then(job => {
        done += 1;
        updateQueuedHistoryRow(id, job);
        jobStatus.textContent = `Importing ${done}/${total}...`;
        return job;
      })));
      jobStatus.textContent = '';
      const failedCount = jobs.filter(j => j?.status === 'failed' || j?.result?.outcome === 'failed').length;
      toast(
        failedCount > 0
          ? `Imported ${jobs.length - failedCount}/${jobs.length} files (${failedCount} failed)`
          : `Imported ${jobs.length} files`,
        failedCount === jobs.length,
      );
      return jobs;
    }
    const singleId = res.job_id;
    const job = await waitForJob(res.status_url || res.job_id, value => {
      if (singleId) updateQueuedHistoryRow(singleId, value);
      if (value.type === 'source_set_import') renderSetStatus(value);
      else jobStatus.textContent = value.message || `${value.type}: ${value.progress}%`;
    });
    if (singleId) updateQueuedHistoryRow(singleId, job);
    jobStatus.textContent = '';
    toast(`Import: ${job.result?.outcome || 'failed'}`);
    return [job];
  };
  const submitFiles = async (files, dataTransfer = null) => {
    const valid = [...(files || [])].filter(Boolean);
    if (!valid.length) return;
    try {
      const shelfId = await resolveImportShelfId();
      const allJobs = [];
      const chunkSize = 20;
      for (let offset = 0; offset < valid.length; offset += chunkSize) {
        const chunk = valid.slice(offset, offset + chunkSize);
        const form = new FormData();
        chunk.forEach(file => {
          const hintedName = valid.length === 1 ? transferFilenameHint(dataTransfer, file.name) : (file.name || '');
          if (hintedName && hintedName !== file.name) form.append('file', file, hintedName);
          else form.append('file', file);
        });
        if (shelfId) form.append('shelf_ids', shelfId);
        const res = await api('/api/v1/import-resolve-jobs', {method:'POST', body: form});
        const jobs = await awaitImportJobs(res);
        allJobs.push(...jobs);
      }
      if (shelfId) {
        const mediaIds = allJobs.map(j => Number(j?.result?.media_item_id || j?.result?.duplicate_of || 0)).filter(id => id > 0);
        if (mediaIds.length) {
          await api('/api/v1/shelves/items', {method: 'POST', body: JSON.stringify({media_ids: mediaIds, shelf_ids: [Number(shelfId)], action: 'add'})}).catch(() => {});
        }
      }
      refreshCounts();
      if (currentView === 'import') showImport();
    } catch (error) {
      jobStatus.textContent = '';
      toast(error.message, true);
      if (currentView === 'import') showImport();
    }
  };
  document.querySelector('#chooseImport').onclick = () => fileInput.click();
  fileInput.onchange = async () => { const files = [...(fileInput.files || [])]; fileInput.value = ''; await submitFiles(files); };
  const submitUrl = async rawUrl => {
    const urls = String(rawUrl ?? '').split(/[\r\n]+|\s+(?=https?:\/\/)/i).map(u => u.trim()).filter(Boolean);
    if (!urls.length) return;
    const normalized = urls.join('\n');
    const shelfId = await resolveImportShelfId();
    const payload = shelfId ? {url: normalized, shelf_ids: [Number(shelfId)]} : {url: normalized};
    try {
      const res = await api('/api/v1/import-resolve-jobs', {method:'POST', body:JSON.stringify(payload)});
      const jobs = await awaitImportJobs(res);
      if (shelfId) {
        const mediaIds = jobs.map(j => Number(j?.result?.media_item_id || j?.result?.duplicate_of || 0)).filter(id => id > 0);
        if (mediaIds.length) {
          await api('/api/v1/shelves/items', {method: 'POST', body: JSON.stringify({media_ids: mediaIds, shelf_ids: [Number(shelfId)], action: 'add'})}).catch(() => {});
        }
      }
      refreshCounts();
      if (currentView === 'import') showImport();
    } catch (error) {
      jobStatus.textContent = '';
      toast(error.message, true);
      if (currentView === 'import') showImport();
    }
  };
  drop.ondragover = event => { event.preventDefault(); drop.classList.add('dragging'); };
  drop.ondragleave = () => drop.classList.remove('dragging');
  drop.ondrop = async event => {
    event.preventDefault();
    drop.classList.remove('dragging');
    const dataTransfer = event.dataTransfer;
    const {files, folderName} = await extractDroppedFilesAndFolder(dataTransfer);
    if (folderName && useShelfInput?.checked && importShelfCombo && !importShelfCombo.getName()) {
      const existing = findShelfByName(folderName);
      importShelfCombo.setName(existing ? existing.name : folderName.trim().slice(0, 80));
      syncImportShelfUi();
    }
    if (files.length) await submitFiles(files, dataTransfer);
    else submitUrl(droppedUrl(dataTransfer));
  };
  const handlePaste = event => {
    if (event.defaultPrevented || currentView !== 'import') return;
    const files = [...(event.clipboardData?.files || [])].filter(item => item.type?.startsWith('image/') || item.type?.startsWith('video/'));
    if (files.length) { event.preventDefault(); submitFiles(files, event.clipboardData); return; }
    const rawText = event.clipboardData?.getData('text/plain')?.trim() || '';
    const multiUrls = rawText.split(/\r?\n/).map(line => line.trim()).filter(line => /^https?:\/\//i.test(line));
    if (event.target === document.querySelector('#pasteImport')) {
      if (multiUrls.length > 1) {
        event.preventDefault();
        const input = document.querySelector('#pasteImport');
        if (input) { input.value = multiUrls.join('\n'); input.focus(); }
      }
      return;
    }
    const url = multiUrls.length > 1 ? multiUrls.join('\n') : droppedUrl(event.clipboardData);
    if (url) {
      event.preventDefault();
      const input = document.querySelector('#pasteImport');
      if (input) { input.value = url; input.focus(); }
    }
  };
  drop.onpaste = handlePaste;
  cleanupImportPaste();
  cleanupImportPaste = () => window.removeEventListener('paste', handlePaste);
  window.addEventListener('paste', handlePaste);
  document.querySelector('#pasteImport').onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitUrl(event.currentTarget.value.trim());
    }
  };
  document.querySelector('#submitUrlImport').onclick = () => submitUrl(document.querySelector('#pasteImport').value.trim());
  document.querySelectorAll('.open-import-media').forEach(node => node.onclick = libraryLinkClick);
  const pendingHistoryIds = (history.items || [])
    .filter(item => item.event_type === 'import.pending' && Number(item.entity_id) > 0)
    .map(item => Number(item.entity_id));
  if (pendingHistoryIds.length) {
    pendingHistoryIds.forEach(jobId => {
      waitForJob(jobId, value => updateQueuedHistoryRow(jobId, value))
        .then(job => {
          updateQueuedHistoryRow(jobId, job);
          refreshCounts();
        })
        .catch(error => {
          updateQueuedHistoryRow(jobId, {
            id: jobId,
            status: 'failed',
            error: {message: error?.message || 'Import failed'},
            result: {outcome: 'failed'},
          });
        });
    });
  }
  icons(); restoreSetImportMonitor();
}

// Review queue cards, lightbox, and search-log helpers.
const reviewReasonLabels = {
  source_required: 'Needs a source', source_candidates: 'Choose a source',
  metadata_update: 'Metadata update', previously_deleted: 'Previously deleted',
};
function reviewReasonLabel(reason) {
  return reviewReasonLabels[reason] || String(reason || 'Review').replaceAll('_', ' ').replace(/^./, character => character.toUpperCase());
}

const reviewSearchLabels = {
  no_source: 'Checked · no source', candidates: 'Checked · candidates',
  unavailable: 'Checked · error',
};
function reviewSearchLabel(search) {
  const label = reviewSearchLabels[search.last_outcome] || 'Checked';
  return Number(search.count) > 1 ? `${label} ×${Number(search.count)}` : label;
}
function reviewSearchTitle(search) {
  const diagnostics = historyDiagnostics(search.last_details || {});
  const parts = [sourceOutcomeLabel(search.last_outcome, diagnostics)];
  if (search.last_message) parts.push(search.last_message);
  if (search.last_at) parts.push(formatDateTime(search.last_at));
  return parts.join(' · ');
}

function warnIfReviewSearchApiIsOutdated(items) {
  // A running backend from before the update does not return the per-card
  // search summary, so the persistent lock cannot work until it restarts.
  if (reviewSearchApiWarned) return;
  const candidates = items.filter(item => item.kind !== 'metadata');
  if (!candidates.length || candidates.some(item => Object.prototype.hasOwnProperty.call(item, 'search'))) return;
  reviewSearchApiWarned = true;
  toast('Restart Jiffle to finish the update: the Review search log is not available in this session', true);
}

function reviewCardHtml(item) {
  const reason = `<span class="review-card-reason">${esc(reviewReasonLabel(item.reason))}</span>`;
  const kindMarker = item.type === 'video' ? '<span class="media-kind-marker">Video</span>' : '';
  const videoFallbackAttr = item.type === 'video' ? ` data-video-fallback="${esc(item.content_url)}"` : '';
  if (item.kind === 'metadata') {
    return `<article class="media-card review-card" data-review-kind="metadata"><div class="review-card-preview" data-open-review-content="${esc(item.content_url)}" data-review-type="${esc(item.type || 'image')}" title="Open full size"><img loading="lazy" src="${esc(item.thumbnail_url)}" alt=""${videoFallbackAttr}>${reason}${kindMarker}</div><div class="review-card-actions"><button type="button" class="icon-btn" data-open-review-content="${esc(item.content_url)}" data-review-type="${esc(item.type || 'image')}" data-review-title="Media #${item.media_id}" title="Open full size"><i data-lucide="maximize-2"></i></button><button type="button" class="icon-btn good" data-accept-metadata="${item.suggestion_id}" title="Apply metadata"><i data-lucide="check"></i></button><button type="button" class="icon-btn danger" data-reject-metadata="${item.suggestion_id}" title="Ignore"><i data-lucide="trash-2"></i></button></div></article>`;
  }
  const selected = reviewSelection.has(item.id) ? ' checked' : '';
  const candidateCount = (item.source_candidates || []).length;
  const accepting = reviewAccepting.has(Number(item.id));
  // The server keeps the searched state; the local map covers a search that
  // just finished while an older backend has not been restarted yet.
  const search = (item.search && Number(item.search.count || 0) > 0)
    ? item.search
    : (reviewLocalSearches.get(Number(item.id)) || {});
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

function lightboxCandidateMedia(candidate) {
  const source = candidate.content_url || candidate.thumbnail_url;
  if (candidate.media_type === 'video') {
    return `<video src="${esc(source)}" controls playsinline preload="metadata"></video>`;
  }
  return `<img src="${esc(source)}" alt="" loading="lazy">`;
}

function candidateTagChips(values, extraClass = '') {
  const tags = (Array.isArray(values) ? values : []).map(value => String(value).trim()).filter(Boolean);
  if (!tags.length) return '';
  return `<div class="candidate-tag-list">${tags.map(tag => `<span class="candidate-tag${extraClass}">${esc(tag)}</span>`).join('')}</div>`;
}

function lightboxCandidateInfo(candidate) {
  const metadata = candidate.source_metadata || {};
  const heading = [candidate.provider, metadata.remote_id ? `#${metadata.remote_id}` : ''].filter(Boolean).join(' ');
  // The side panel repeats every fact that helps tell similar candidates apart:
  // author, size, match quality, source domain, tags, and characters.
  const facts = [];
  if (candidate.width || candidate.height) facts.push(['Size', `${candidate.width || '?'}×${candidate.height || '?'}`]);
  if (candidate.file_size) facts.push(['File size', formatBytes(candidate.file_size)]);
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
function acceptOutcomeMessage(result, fallback) {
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

function openMediaLightbox({contentUrl, type = 'image', title = '', candidates = [], reviewId = null, onPrevReview = null, onNextReview = null, onAdvanceReview = null}) {
  closeActiveLightbox?.();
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
  const close = () => { if (closeActiveLightbox === close) closeActiveLightbox = null; node.remove(); document.removeEventListener('keydown', onKey); };
  closeActiveLightbox = close;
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
      if (reviewAccepting.has(id)) return;
      const nextItem = onAdvanceReview ? onAdvanceReview() : null;
      reviewAccepting.add(id);
      applyAcceptStates();
      let resolved = false;
      try {
        const job = await runJob(() => api(`/api/v1/review-items/${reviewId}/source`,{method:'POST',body:JSON.stringify({url})}));
        reviewSelection.delete(id);
        resolved = true;
        toast(acceptOutcomeMessage(job && job.result, 'Source applied'));
      } catch(error) {
        toast(error.message,true);
      } finally {
        reviewAccepting.delete(id);
        applyAcceptStates();
        if (resolved) {
          close();
          await refreshCounts().catch(() => {});
          if (currentView === 'review') await showReview();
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
    if (reviewAccepting.has(id)) return;
    const nextItem = onAdvanceReview ? onAdvanceReview() : null;
    reviewAccepting.add(id);
    applyAcceptStates();
    let resolved = false;
    try {
      const result = await api(url, {method:'POST'});
      reviewSelection.delete(id);
      resolved = true;
      toast(acceptOutcomeMessage(result, successMessage));
    } catch(error) {
      toast(error.message, true);
    } finally {
      reviewAccepting.delete(id);
      applyAcceptStates();
      close();
      await refreshCounts().catch(() => {});
      if (currentView === 'review') await showReview();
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

function reviewAttemptHtml(attempt, latest = false) {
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

function openReviewSearchLog(reviewId, title = 'Search results') {
  closeActiveLightbox?.();
  const node = document.createElement('div');
  node.className = 'media-lightbox review-log-lightbox';
  node.innerHTML = `<div class="media-lightbox-backdrop" data-close></div><figure class="media-lightbox-window review-log-window"><div class="media-lightbox-head"><strong>${esc(title)}</strong><button type="button" class="icon-btn" data-close title="Close"><i data-lucide="x"></i></button></div><div class="review-log-body"><div class="empty">Loading...</div></div></figure>`;
  document.body.appendChild(node);
  const close = () => { if (closeActiveLightbox === close) closeActiveLightbox = null; node.remove(); document.removeEventListener('keydown', onKey); };
  closeActiveLightbox = close;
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

// Review queue view and actions.
async function showReview() {
  const epoch=renderEpoch;
  const prefs = reviewPrefs();
  const filter = prefs.filter;
  // ``reviewOffset`` is owned by navigate() and the pager buttons. Reading it back
  // from the saved view state on every render reset the pager to page one.
  const loadPage = offset => api(`/api/v1/review-items?limit=${prefs.pageSize}&offset=${offset}&filter=${encodeURIComponent(filter)}`);
  let data = await loadPage(reviewOffset);
  if(epoch!==renderEpoch)return;
  if (!data.items.length && data.page.total > 0 && reviewOffset > 0) {
    // The last page can become empty after items are resolved; step back to the new last page.
    reviewOffset = Math.max(0, (Math.ceil(data.page.total / prefs.pageSize) - 1) * prefs.pageSize);
    data = await loadPage(reviewOffset);
  }
  saveViewState('review', {offset: reviewOffset, filter});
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
  workspace.innerHTML = `<div class="page review-page"><div class="review-toolbar"><div class="review-filters" role="group" aria-label="Review category">${filters}</div>${summary ? `<div class="review-summary">${summary}</div>` : ''}<label class="toolbar-count" title="Items per page"><span>Per page</span><select id="reviewPageSize" class="control">${REVIEW_PAGE_SIZES.map(size => `<option value="${size}" ${size === prefs.pageSize ? 'selected' : ''}>${size}</option>`).join('')}</select></label></div><div class="gallery review-gallery">${items.length ? items.map(reviewCardHtml).join('') : `<div class="empty">${emptyText}</div>`}</div><div id="reviewPager" class="pager"></div></div>`;
  const from = data.page.total ? reviewOffset + 1 : 0;
  const to = Math.min(reviewOffset + items.length, data.page.total);
  document.querySelector('#reviewPager').innerHTML = `<span class="page-range">${from}-${to} of ${data.page.total}</span><button class="btn" id="reviewPrev" ${reviewOffset === 0 ? 'disabled' : ''}><i data-lucide="chevron-left"></i>Previous</button><button class="btn" id="reviewNext" ${reviewOffset + prefs.pageSize >= data.page.total ? 'disabled' : ''}>Next<i data-lucide="chevron-right"></i></button>`;
  document.querySelector('#reviewPageSize').onchange = event => { saveReviewPrefs({pageSize:Number(event.target.value)}); reviewOffset = 0; showReview(); };
  document.querySelectorAll('[data-review-filter]').forEach(node => node.onclick = () => { if (node.dataset.reviewFilter === filter) return; saveReviewPrefs({filter:node.dataset.reviewFilter}); reviewOffset = 0; showReview(); });
  document.querySelector('#reviewPrev').onclick = () => { reviewOffset = Math.max(0, reviewOffset - prefs.pageSize); showReview(); };
  document.querySelector('#reviewNext').onclick = () => { reviewOffset += prefs.pageSize; showReview(); };
  const updateSelectionUi = () => {
    document.querySelectorAll('[data-review-select]').forEach(node => node.checked = reviewSelection.has(Number(node.dataset.reviewSelect)));
    const selectedCount = candidateIds.filter(id => reviewSelection.has(id)).length;
    const rejectSelected = document.querySelector('#reviewRejectSelected');
    if (rejectSelected) {
      rejectSelected.disabled = selectedCount === 0;
      rejectSelected.innerHTML = `<i data-lucide="trash-2"></i>Reject selected${selectedCount ? ` (${selectedCount})` : ''}`;
    }
    const recheck = document.querySelector('#reviewRecheck');
    if (recheck) {
      const busy = reviewSearching || reviewSearchQueue.length > 0;
      recheck.disabled = busy || selectedCount === 0;
      recheck.innerHTML = busy
        ? `<i data-lucide="refresh-cw" class="spin"></i>${reviewSearchQueue.length ? `Queued (${reviewSearchQueue.length})` : 'Rechecking...'}`
        : `<i data-lucide="refresh-cw"></i>Recheck selected${selectedCount ? ` (${selectedCount})` : ''}`;
    }
    const selectAll = document.querySelector('#reviewSelectAll');
    if (selectAll) {
      const allSelected = candidateIds.length > 0 && candidateIds.every(id => reviewSelection.has(id));
      selectAll.classList.toggle('active', allSelected);
      selectAll.innerHTML = `<i data-lucide="check-square"></i>${allSelected ? 'Clear selection' : 'Select all on screen'}`;
    }
    icons();
  };
  document.querySelectorAll('[data-review-select]').forEach(node => node.onchange = event => { const id = Number(node.dataset.reviewSelect); if (event.target.checked) reviewSelection.add(id); else reviewSelection.delete(id); updateSelectionUi(); });
  document.querySelector('#reviewSelectAll').onclick = () => { const allSelected = candidateIds.length > 0 && candidateIds.every(id => reviewSelection.has(id)); candidateIds.forEach(id => { if (allSelected) reviewSelection.delete(id); else reviewSelection.add(id); }); updateSelectionUi(); };
  document.querySelector('#reviewRejectSelected').onclick = async () => {
    const selectedIds = candidateIds.filter(id => reviewSelection.has(id));
    const selectedCount = selectedIds.length;
    if (!selectedCount || !confirm(`Reject ${selectedCount} selected item(s)?`)) return;
    const rejectBtn = document.querySelector('#reviewRejectSelected');
    if (rejectBtn) rejectBtn.disabled = true;
    let rejected = 0;
    try {
      for (const id of selectedIds) {
        if (reviewAccepting.has(id)) continue;
        reviewAccepting.add(id);
        applyAcceptStates();
        try {
          await api(`/api/v1/review-items/${id}/reject`, {method:'POST'});
          reviewSelection.delete(id);
          rejected += 1;
        } finally {
          reviewAccepting.delete(id);
        }
      }
      applyAcceptStates();
      toast(`Rejected ${rejected} item${rejected === 1 ? '' : 's'}`);
      await refreshCounts();
      showReview();
    } catch (error) {
      applyAcceptStates();
      toast(error.message, true);
      await refreshCounts().catch(() => {});
      showReview();
    }
  };
  document.querySelector('#reviewRecheck').onclick = () => recheckReviewItems([...reviewSelection]);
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
  meta.textContent = `${data.page.total} awaiting review`;
  updateSelectionUi(); applySearchStates(); applyAcceptStates(); await refreshCounts();
}

// A recheck that is running or waiting in the queue gets a visible state and a
// locked button, so one card can never start the same search twice.
function applySearchStates() {
  document.querySelectorAll('.review-card[data-review-id]').forEach(card => {
    const id = Number(card.dataset.reviewId);
    const active = reviewSearchActive.has(id);
    const queued = !active && reviewSearchQueue.includes(id);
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
    const busy = reviewSearching || reviewSearchQueue.length > 0;
    bulk.disabled = busy || selectedCount === 0;
    bulk.innerHTML = busy
      ? `<i data-lucide="refresh-cw" class="spin"></i>${reviewSearchQueue.length ? `Queued (${reviewSearchQueue.length})` : 'Rechecking...'}`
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
function applyAcceptStates() {
  document.querySelectorAll('.review-card[data-review-id]').forEach(card => {
    const id = Number(card.dataset.reviewId);
    const accepting = reviewAccepting.has(id);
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
  const busy = reviewAccepting.size > 0;
  lightbox.querySelectorAll('.use-lightbox-candidate, .accept-lightbox-item, .manual-lightbox-source, .reject-lightbox-item').forEach(button => {
    button.disabled = busy;
  });
  const progress = lightbox.querySelector('.media-lightbox-progress');
  if (progress) progress.hidden = !busy;
  icons();
}

function rememberLocalSearches(ids, result) {
  // Keep the card locked for this session even if the API response did not
  // carry the search summary (for example right after an app update).
  const items = Array.isArray(result.items) ? result.items : [];
  ids.forEach(id => {
    const entry = items.find(item => Number(item.review_item_id) === Number(id)) || {};
    const previous = reviewLocalSearches.get(Number(id)) || {count: 0};
    reviewLocalSearches.set(Number(id), {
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

function recheckReviewItems(ids) {
  const unique = [...new Set(ids.map(Number).filter(id => id > 0))]
    .filter(id => !reviewSearchActive.has(id) && !reviewSearchQueue.includes(id));
  if (!unique.length) {
    toast(ids.some(id => Number(id) > 0) ? 'This card is already being searched' : 'Select at least one item', true);
    return;
  }
  const queuedBehind = reviewSearching || reviewSearchQueue.length > 0;
  reviewSearchQueue.push(...unique);
  unique.forEach(id => reviewSelection.delete(id));
  document.querySelectorAll('[data-review-select]').forEach(node => {
    node.checked = reviewSelection.has(Number(node.dataset.reviewSelect));
  });
  if (queuedBehind) toast(`Added to the search queue (${reviewSearchQueue.length})`);
  else if (unique.length > 1) toast(`Searching ${unique.length} cards`);
  applySearchStates();
  drainReviewSearchQueue();
}

async function drainReviewSearchQueue() {
  if (reviewSearching) return;
  reviewSearching = true;
  applySearchStates();
  try {
    while (reviewSearchQueue.length) {
      const batch = [...new Set(reviewSearchQueue.splice(0, reviewSearchQueue.length))];
      reviewSearchActive = new Set(batch);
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
      reviewSearchActive = new Set();
      await refreshCounts().catch(() => {});
      if (currentView === 'review') await showReview();
      applySearchStates();
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    reviewSearching = false;
    reviewSearchActive = new Set();
    applySearchStates();
  }
}

async function reviewAction(id, action) {
  id = Number(id);
  if (reviewAccepting.has(id)) return;
  reviewAccepting.add(id);
  applyAcceptStates();
  try {
    await api(`/api/v1/review-items/${id}/${action}`,{method:'POST'});
    reviewSelection.delete(id);
    toast(action === 'accept' ? 'File accepted' : 'File rejected');
    await refreshCounts();
    showReview();
  } catch (error) {
    toast(error.message,true);
  } finally {
    reviewAccepting.delete(id);
    applyAcceptStates();
  }
}

function openMediaInLibrary(mediaId) {
  selectedMedia=null;
  librarySearch=`id:${mediaId}`;
  libraryOffset=0;
  saveViewState('library',{search:librarySearch,offset:0,mediaType:'',selectedMediaId:mediaId,scrollTop:0});
  navigate('library');
}

function duplicateSideHtml(side, other) {
  const sidePixels = (side.width && side.height) ? (side.width * side.height) : 0;
  const otherPixels = (other.width && other.height) ? (other.width * other.height) : 0;
  const badges = [];
  if (sidePixels && otherPixels && (side.width * side.height) > (other.width * other.height)) {
    badges.push('<span class="badge good">Higher resolution</span>');
  }
  if ((side.file_size || 0) > (other.file_size || 0)) {
    badges.push('<span class="badge">Larger file</span>');
  }
  return `<figure class="duplicate-side"><img src="${esc(side.thumbnail_url)}" alt="Media #${side.id}" data-open-duplicate="${esc(side.content_url)}" data-duplicate-type="${esc(side.type || 'image')}" data-duplicate-title="Media #${side.id}" title="Open full size"><figcaption class="duplicate-meta"><div class="duplicate-meta-info"><strong>Media #${side.id}</strong>${side.author ? `<span class="duplicate-author">${esc(side.author)}</span>` : ''}<small>${side.width || '?'}×${side.height || '?'} · ${formatBytes(side.file_size)}</small>${badges.length ? `<div class="duplicate-badges">${badges.join('')}</div>` : ''}</div><a class="icon-btn open-duplicate-library" href="${libraryHref(side.id)}" target="${libraryTarget()}" rel="noopener" title="Open in Library" aria-label="Open in Library"><i data-lucide="images"></i></a></figcaption></figure>`;
}

// Duplicates view.
async function showDuplicates() {
  const epoch = renderEpoch;
  setHeader('Duplicates','');
  const duplicateState=viewState('duplicates');
  const threshold=Math.min(100,Math.max(70,Number(duplicateState.threshold)||90));
  const data = await api('/api/v1/duplicate-matches');
  if (epoch !== renderEpoch || currentView !== 'duplicates') return;
  meta.textContent = `${data.items.length} matches`;
  const duplicatesCount = document.querySelector('#duplicatesCount');
  if (duplicatesCount) duplicatesCount.textContent = data.items.length || '';
  workspace.innerHTML = `<div class="duplicates-toolbar"><label for="duplicateThreshold">Similarity threshold</label><input id="duplicateThreshold" type="range" min="70" max="100" step="1" value="${threshold}"><output id="duplicateThresholdValue" for="duplicateThreshold">${threshold}%</output><button id="scanDuplicates" class="btn primary"><i data-lucide="scan-search"></i>Scan</button></div><div class="page item-list">${data.items.length ? data.items.map(match => `<section class="panel"><div class="panel-head">Match ${match.confidence}%</div><div class="panel-body"><div class="compare">${duplicateSideHtml(match.left, match.right)}${duplicateSideHtml(match.right, match.left)}</div><div class="actions" style="margin-top:10px"><button class="btn resolve" data-id="${match.id}" data-keep="left">Keep left (#${match.left.id})</button><button class="btn resolve" data-id="${match.id}" data-keep="right">Keep right (#${match.right.id})</button><button class="btn family" data-id="${match.id}"><i data-lucide="users-round"></i>Family</button><button class="btn ignore" data-id="${match.id}">Ignore</button></div></div></section>`).join('') : '<div class="empty">No matches</div>'}</div>`;
  const slider=document.querySelector('#duplicateThreshold');
  slider.oninput=()=>{document.querySelector('#duplicateThresholdValue').value=`${slider.value}%`;saveViewState('duplicates',{threshold:Number(slider.value)});};
  document.querySelector('#scanDuplicates').onclick = async () => { try { await runJob(() => api('/api/v1/duplicate-scan-jobs',{method:'POST',body:JSON.stringify({threshold:Number(slider.value)})})); await refreshCounts(); showDuplicates(); } catch(error){toast(error.message,true);} };
  document.querySelectorAll('[data-open-duplicate]').forEach(node => node.onclick = () => openMediaLightbox({contentUrl: node.dataset.openDuplicate, type: node.dataset.duplicateType || 'image', title: node.dataset.duplicateTitle || 'Preview'}));
  document.querySelectorAll('.open-duplicate-library').forEach(node => node.onclick = libraryLinkClick);
  const runDuplicateAction = async (node, action) => {
    const buttons = [...(node.closest('.panel')?.querySelectorAll('button') || [node])];
    if (buttons.some(btn => btn.disabled)) return;
    buttons.forEach(btn => { btn.disabled = true; });
    try {
      await action();
      await refreshCounts();
      showDuplicates();
    } catch (error) {
      buttons.forEach(btn => { btn.disabled = false; });
      toast(error.message, true);
    }
  };
  document.querySelectorAll('.ignore').forEach(node => node.onclick = () => runDuplicateAction(node, () => api(`/api/v1/duplicate-matches/${node.dataset.id}/ignore`,{method:'POST'})));
  document.querySelectorAll('.resolve').forEach(node => node.onclick = () => runDuplicateAction(node, () => api(`/api/v1/duplicate-matches/${node.dataset.id}/resolve`,{method:'POST',body:JSON.stringify({keep:node.dataset.keep,merge_metadata:true})})));
  document.querySelectorAll('.family').forEach(node => node.onclick = () => runDuplicateAction(node, async () => { await api(`/api/v1/duplicate-matches/${node.dataset.id}/family`,{method:'POST'}); toast('Both files were added to the family'); }));
  icons();
}

// Editor view: crop, background removal, and trim workflows.
async function showEditor() {
  setHeader('Editor', 'Crop, backgrounds, and trimming');
  const editorState=viewState('editor');
  const editorEpoch=renderEpoch;
  let editorRenderSequence=0;
  let tabRenderSequence = 0;
  let cropSettings=await api('/api/v1/settings');
  if(editorEpoch!==renderEpoch)return;

  // The Editor used to stack three long lists on one page.  It is now split
  // into tabs with independent pagination so a long queue no longer pushes the
  // other sections off the screen.
  const EDITOR_PREFS_KEY='jiffle-editor-preferences';
  const EDITOR_PAGE_SIZES=[20,40,60,100];
  const editorPrefs=()=>{try{const saved=JSON.parse(localStorage.getItem(EDITOR_PREFS_KEY)||'{}');const pageSize=EDITOR_PAGE_SIZES.includes(Number(saved.pageSize))?Number(saved.pageSize):40;const preferred=viewState('editor').tab||saved.tab;const tab=['crop','background','trim'].includes(preferred)?preferred:'crop';return {...saved,pageSize,tab};}catch{return {pageSize:40,tab:'crop'};}};
  const saveEditorPrefs=changes=>{if(changes.tab)saveViewState('editor',{tab:changes.tab});try{const {tab,...preferences}={...editorPrefs(),...changes};localStorage.setItem(EDITOR_PREFS_KEY,JSON.stringify(preferences));}catch{}};
  const asPercent=value=>{const number=Number(value)||0;return number<=1?number*100:number};
  const colorCss=value=>{
    if(Array.isArray(value)&&value.length>=3)return `rgb(${value.slice(0,3).map(channel=>Math.max(0,Math.min(255,Number(channel)||0))).join(',')})`;
    return /^#[0-9a-f]{6}$/i.test(String(value||''))?String(value):'#dfe4e6';
  };
  const pageSizeControl=(pageSize,name)=>`<label class="toolbar-count" title="Items per page"><span>Per page</span><select class="control compact-control" data-page-size="${name}">${EDITOR_PAGE_SIZES.map(size=>`<option value="${size}" ${size===pageSize?'selected':''}>${size}</option>`).join('')}</select></label>`;
  const pagerHtml=(offset,total,pageSize,name)=>{const from=total?offset+1:0;const to=Math.min(offset+pageSize,total);return `<div class="pager"><span class="page-range">${from}-${to} of ${total}</span><button class="btn" data-page-prev="${name}" ${offset===0?'disabled':''}><i data-lucide="chevron-left"></i>Previous</button><button class="btn" data-page-next="${name}" ${offset+pageSize>=total?'disabled':''}>Next<i data-lucide="chevron-right"></i></button></div>`;};
  const bindEditorPager=(name,offset,pageSize,onOffset,onSize)=>{
    const prev=document.querySelector(`[data-page-prev="${name}"]`);const next=document.querySelector(`[data-page-next="${name}"]`);
    if(prev)prev.onclick=()=>onOffset(Math.max(0,offset-pageSize));
    if(next)next.onclick=()=>onOffset(offset+pageSize);
    const sizeSelect=document.querySelector(`[data-page-size="${name}"]`);
    if(sizeSelect)sizeSelect.onchange=event=>onSize(Number(event.target.value));
  };

  const renderCropTab=async()=>{
    const tabSeq = ++tabRenderSequence;
    const pane=document.querySelector('#editorPane');
    const pageSize=editorPrefs().pageSize;
    let status=viewState('editor').cropStatus||viewState('editor').status||'needs_attention';
    let offset=Math.max(0,Number(viewState('editor').cropOffset)||0);
    const load=()=>api(status==='needs_attention'?`/api/v1/crop-reviews?limit=${pageSize}&offset=${offset}`:`/api/v1/crop-analyses?status=${encodeURIComponent(status)}&limit=${pageSize}&offset=${offset}`);
    let data=await load();if(editorEpoch!==renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;let total=Number(data.total)||0;
    if(!data.items.length&&total>0&&offset>0){offset=Math.max(0,(Math.ceil(total/pageSize)-1)*pageSize);data=await load();if(editorEpoch!==renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;total=Number(data.total)||0;}
    saveViewState('editor',{cropStatus:status,cropOffset:offset});
    const items=data.items||[];
    pane.innerHTML=`<div class="editor-toolbar crop-toolbar">
      <label>Status <select id="cropStatus" class="control"><option value="needs_attention">Needs attention</option><option value="deferred">Deferred</option><option value="pending">Pending</option><option value="cropped">Cropped</option><option value="no_crop_needed">No crop needed</option><option value="failed">Failed</option><option value="all">All</option></select></label>
      <label>Preset <select id="cropPreset" class="control"><option value="14">Cautious</option><option value="20">Normal</option><option value="28">Sensitive</option></select></label>
      <label>Minimum area <input id="cropArea" class="control" type="number" min="1" max="50" value="10"></label>
      <label>Padding <input id="cropPadding" class="control" type="number" min="0" max="10" step=".5" value="2"></label>
      <label>Selected analysis <select id="cropSelectedMethod" class="control"><option value="local">Local</option><option value="vision">Vision model</option></select></label>
      <button id="scanSelected" class="btn"><i data-lucide="scan-line"></i>Selected</button>
      <button id="scanAll" class="btn primary"><i data-lucide="scan-search"></i>Find crop candidates</button>
      ${pageSizeControl(pageSize,'crop')}
    </div>
    <div class="page-head"><h2>Crop candidates</h2><span class="badge">${total}</span></div>
    <div class="item-list">${items.map(item=>`<article class="queue-item"><img src="${esc(item.thumbnail_url)}" alt=""><div><strong>Media #${item.media_id}</strong><small>${esc(item.error_message || item.status)}${item.confidence!=null?` · ${Number(item.confidence).toFixed(0)}% confidence`:""}${item.removed_area!=null?` · removes ${Number(item.removed_area).toFixed(1)}%`:""}</small></div><div class="actions"><a class="icon-btn open-library" data-media-id="${item.media_id}" title="Open in Library" href="${libraryHref(item.media_id)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a>${status==='needs_attention'?`<button class="btn open-crop-media" data-media-id="${item.media_id}"><i data-lucide="crop"></i>Review</button>`:item.status==='pending'?`<button class="btn open-crop" data-id="${item.id}"><i data-lucide="scan-line"></i>Review</button>`:`<button class="btn reset-crop" data-id="${item.id}"><i data-lucide="rotate-ccw"></i>Reopen review</button>`}</div></article>`).join('')||'<div class="empty">No items for this status</div>'}</div>
    ${pagerHtml(offset,total,pageSize,'crop')}`;
    const statusSelect=document.querySelector('#cropStatus');statusSelect.value=status;statusSelect.onchange=event=>{saveViewState('editor',{cropStatus:event.target.value,cropOffset:0});renderCropTab();};
    document.querySelector('#cropPreset').value=String(cropSettings.crop_background_tolerance);document.querySelector('#cropArea').value=String(cropSettings.crop_min_area_percent);document.querySelector('#cropPadding').value=String(cropSettings.crop_padding_percent);document.querySelector('#cropSelectedMethod').value=cropSettings.crop_selected_analysis;
    const persistCropSettings=async()=>{cropSettings=await api('/api/v1/settings',{method:'PATCH',body:JSON.stringify({crop_background_tolerance:Number(document.querySelector('#cropPreset').value),crop_min_area_percent:Number(document.querySelector('#cropArea').value),crop_padding_percent:Number(document.querySelector('#cropPadding').value),crop_selected_analysis:document.querySelector('#cropSelectedMethod').value})});toast('Crop settings saved')};
    ['cropPreset','cropArea','cropPadding','cropSelectedMethod'].forEach(id=>document.querySelector(`#${id}`).onchange=persistCropSettings);
    const options=()=>({min_area:Number(document.querySelector('#cropArea').value),padding:Number(document.querySelector('#cropPadding').value)/100,tolerance:Number(document.querySelector('#cropPreset').value)});
    document.querySelector('#scanSelected').onclick=async()=>{if(!selectedMedia){toast('Select an image in Library first',true);return}try{const method=document.querySelector('#cropSelectedMethod').value;const result=method==='vision'?await api(`/api/v1/media/${selectedMedia.id}/crop-vision-analysis`,{method:'POST'}):await api('/api/v1/crop-analyses',{method:'POST',body:JSON.stringify({media_id:selectedMedia.id,...options()})});if(result.id){openCrop(result.id)}else{toast('No removable margins found')}}catch(error){toast(error.message,true)}};
    document.querySelector('#scanAll').onclick=async()=>{try{const created=await api('/api/v1/crop-scan-jobs',{method:'POST',body:JSON.stringify(options())});monitorCropScan({id:created.job_id,status_url:created.status_url,progress:0,scanned:0,total:'?',candidates:0});toast('Crop scan started')}catch(error){toast(error.message,true)}};
    document.querySelectorAll('.open-library').forEach(n=>n.onclick=libraryLinkClick);
    document.querySelectorAll('.open-crop').forEach(n=>n.onclick=()=>{saveViewState('editor',{fromQueue:true});openCrop(Number(n.dataset.id));});
    document.querySelectorAll('.open-crop-media').forEach(n=>n.onclick=()=>{saveViewState('editor',{fromQueue:true});openMediaEditor(Number(n.dataset.mediaId),'crop');});
    document.querySelectorAll('.reset-crop').forEach(n=>n.onclick=async()=>{try{await api(`/api/v1/crop-analyses/${n.dataset.id}/reset`,{method:'POST'});renderCropTab()}catch(error){toast(error.message,true)}});
    bindEditorPager('crop',offset,pageSize,newOffset=>{saveViewState('editor',{cropOffset:newOffset});renderCropTab()},newSize=>{saveEditorPrefs({pageSize:newSize});saveViewState('editor',{cropOffset:0});renderCropTab()});
    refreshCounts();
    icons();
  };

  const renderBackgroundTab=async()=>{
    const tabSeq = ++tabRenderSequence;
    const pane=document.querySelector('#editorPane');
    const pageSize=editorPrefs().pageSize;
    const savedState=viewState('editor');
    const tolerance=Math.min(80,Math.max(5,Number(savedState.backgroundTolerance)||24));
    const minimumArea=Math.min(95,Math.max(5,Number(savedState.backgroundMinimumArea)||25));
    let offset=Math.max(0,Number(viewState('editor').backgroundOffset)||0);
    const load=()=>api(`/api/v1/background-candidates?tolerance=${tolerance}&min_background_percent=${minimumArea}&limit=${pageSize}&offset=${offset}`);
    let data=await load();if(editorEpoch!==renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;let total=Number(data.total)||0;
    if(!data.items.length&&total>0&&offset>0){offset=Math.max(0,(Math.ceil(total/pageSize)-1)*pageSize);data=await load();if(editorEpoch!==renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;total=Number(data.total)||0;}
    saveViewState('editor',{backgroundTolerance:tolerance,backgroundMinimumArea:minimumArea,backgroundOffset:offset});
    const items=data.items||[];
    pane.innerHTML=`<div class="background-scan-toolbar"><label>Edge tolerance <input id="backgroundTolerance" class="control" type="number" min="5" max="80" value="${tolerance}"></label><label>Minimum background, % <input id="backgroundMinimumArea" class="control" type="number" min="5" max="95" value="${minimumArea}"></label><button id="analyzeSelectedBackground" class="btn"><i data-lucide="scan-line"></i>Analyze selected</button><button id="scanBackgrounds" class="btn primary"><i data-lucide="scan-search"></i>Find background candidates</button>${pageSizeControl(pageSize,'background')}</div>
    <div class="page-head"><h2>Background candidates</h2><span class="badge">${total}</span></div>
    <div class="item-list background-candidate-list">${items.map(item=>`<article class="queue-item background-candidate"><img src="${esc(item.thumbnail_url)}" alt=""><div><strong>Media #${item.media_id}</strong><small><span class="background-color-swatch" style="background:${colorCss(item.background_color)}"></span>${asPercent(item.confidence).toFixed(0)}% confidence · ${asPercent(item.background_area_percent).toFixed(1)}% background</small></div><div class="actions"><a class="icon-btn open-background-library" data-media-id="${item.media_id}" title="Open in Library" href="${libraryHref(item.media_id)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a><button class="btn open-background-editor" data-media-id="${item.media_id}"><i data-lucide="image-plus"></i>Replace background</button></div></article>`).join('')||'<div class="empty">No background candidates</div>'}</div>
    ${pagerHtml(offset,total,pageSize,'background')}`;
    const saveBackgroundOptions=()=>{const values={tolerance:Number(document.querySelector('#backgroundTolerance').value),min_background_percent:Number(document.querySelector('#backgroundMinimumArea').value)};saveViewState('editor',{backgroundTolerance:values.tolerance,backgroundMinimumArea:values.min_background_percent,backgroundOffset:0});return values};
    ['backgroundTolerance','backgroundMinimumArea'].forEach(id=>document.querySelector(`#${id}`).onchange=()=>{saveBackgroundOptions();renderBackgroundTab()});
    document.querySelector('#analyzeSelectedBackground').onclick=async()=>{if(!selectedMedia||selectedMedia.type!=='image'){toast('Select an image in Library first',true);return}try{const result=await api(`/api/v1/media/${selectedMedia.id}/background-analysis`,{method:'POST',body:JSON.stringify(saveBackgroundOptions())});if(result.status==='candidate'){saveViewState('editor',{targetMediaId:selectedMedia.id,analysisId:null,backgroundOpen:true});await openMediaEditor(selectedMedia.id,'background')}else{toast('No replaceable background found')}}catch(error){toast(error.message,true)}};
    document.querySelector('#scanBackgrounds').onclick=async()=>{try{const created=await api('/api/v1/background-scan-jobs',{method:'POST',body:JSON.stringify(saveBackgroundOptions())});monitorBackgroundScan({id:created.job_id,status_url:created.status_url,progress:0,scanned:0,total:'?',candidates:0});toast('Background scan started')}catch(error){toast(error.message,true)}};
    document.querySelectorAll('.open-background-library').forEach(n=>n.onclick=libraryLinkClick);
    document.querySelectorAll('.open-background-editor').forEach(n=>n.onclick=()=>{saveViewState('editor',{targetMediaId:Number(n.dataset.mediaId),analysisId:null,backgroundOpen:true});openMediaEditor(Number(n.dataset.mediaId),'background')});
    bindEditorPager('background',offset,pageSize,newOffset=>{saveViewState('editor',{backgroundOffset:newOffset});renderBackgroundTab()},newSize=>{saveEditorPrefs({pageSize:newSize});saveViewState('editor',{backgroundOffset:0});renderBackgroundTab()});
    icons();
  };

  const renderTrimTab=async()=>{
    const tabSeq = ++tabRenderSequence;
    const pane=document.querySelector('#editorPane');
    const pageSize=editorPrefs().pageSize;
    const trimEnabled=Boolean(cropSettings.trim_review_enabled);
    let offset=Math.max(0,Number(viewState('editor').trimOffset)||0);
    const load=()=>api(`/api/v1/trim-reviews?status=pending&limit=${pageSize}&offset=${offset}`);
    let data=await load();if(editorEpoch!==renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;let total=Number(data.total)||0;
    if(!data.items.length&&total>0&&offset>0){offset=Math.max(0,(Math.ceil(total/pageSize)-1)*pageSize);data=await load();if(editorEpoch!==renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;total=Number(data.total)||0;}
    saveViewState('editor',{trimOffset:offset});
    const items=data.items||[];
    const cards=items.map(item=>{
      const kind=item.type==='video'?'Video':'Animation';
      const icon=item.type==='video'?'film':'image';
      return `<article class="media-card trim-card" data-trim-card="${item.media_id}">
        <div class="trim-card-preview" data-trim-open="${item.media_id}" title="Open the trim editor"><img loading="lazy" src="${esc(item.thumbnail_url)}" alt=""><span class="trim-card-kind"><i data-lucide="${icon}"></i>${kind}</span>${item.deferred?'<span class="trim-card-deferred" title="Moved to the end of the queue"><i data-lucide="clock"></i></span>':''}${item.fragment_count?`<span class="fragment-count-marker"><i data-lucide="scissors"></i>${item.fragment_count}</span>`:''}</div>
        <div class="trim-card-info"><strong>Media #${item.media_id}</strong><small>${item.width||'?'}×${item.height||'?'} · ${formatBytes(item.file_size)}</small></div>
        <div class="trim-card-actions"><a class="icon-btn" href="${esc(item.content_url)}" target="_blank" rel="noopener" title="Open the file in a new tab"><i data-lucide="maximize-2"></i></a><a type="button" class="icon-btn" data-trim-library="${item.media_id}" title="Open in Library" href="${libraryHref(item.media_id)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a><button type="button" class="icon-btn" data-trim-defer="${item.media_id}" title="Move to the end of the queue"><i data-lucide="arrow-down-to-line"></i></button><button type="button" class="btn" data-trim-approve="${item.media_id}"><i data-lucide="check"></i>Looks good</button><button type="button" class="btn primary" data-trim-open="${item.media_id}"><i data-lucide="scissors"></i>Trim</button></div>
      </article>`;
    }).join('');
    pane.innerHTML=`<div class="trim-scan-toolbar"><button id="scanTrims" class="btn primary" ${(trimEnabled||total)?'':'hidden'}><i data-lucide="scan-search"></i>Find videos and animations</button><span class="muted">${(trimEnabled||total)?'Approve a clip or split it into fragments. Fragments replace it in automatic collections.':'Enable "Review videos and animations for trimming" in Settings to build this queue.'}</span>${pageSizeControl(pageSize,'trim')}</div>
    <div class="page-head"><h2>Videos and animations to review</h2><span class="badge">${total}</span></div>
    <div class="gallery review-gallery trim-card-grid">${cards||'<div class="empty">Nothing to review</div>'}</div>
    ${pagerHtml(offset,total,pageSize,'trim')}`;
    const scanTrims=document.querySelector('#scanTrims');
    if(scanTrims)scanTrims.onclick=async()=>{try{await runJob(()=>api('/api/v1/trim-scan-jobs',{method:'POST'}));toast('Review scan finished');renderTrimTab()}catch(error){toast(error.message,true)}};
    document.querySelectorAll('[data-trim-open]').forEach(n=>n.onclick=()=>openTrim(Number(n.dataset.trimOpen)));
    document.querySelectorAll('[data-trim-library]').forEach(n=>n.onclick=libraryLinkClick);
    document.querySelectorAll('[data-trim-approve]').forEach(n=>n.onclick=async()=>{try{await api(`/api/v1/trim-reviews/${n.dataset.trimApprove}/approve`,{method:'POST'});toast('Marked as reviewed');await refreshCounts();renderTrimTab()}catch(error){toast(error.message,true)}});
    document.querySelectorAll('[data-trim-defer]').forEach(n=>n.onclick=async()=>{n.disabled=true;try{await api(`/api/v1/trim-reviews/${n.dataset.trimDefer}/defer`,{method:'POST'});toast('Moved to the end of the queue');renderTrimTab()}catch(error){toast(error.message,true);n.disabled=false}});
    bindEditorPager('trim',offset,pageSize,newOffset=>{saveViewState('editor',{trimOffset:newOffset});renderTrimTab()},newSize=>{saveEditorPrefs({pageSize:newSize});saveViewState('editor',{trimOffset:0});renderTrimTab()});
    document.querySelector('#trimCount').textContent=total||'';
    icons();
  };

  const imageToolTabs=(tool)=>`<div class="editor-tabs image-tool-tabs" role="tablist" aria-label="Image tools"><button type="button" role="tab" aria-selected="${tool==='crop'}" class="editor-tab tone-crop${tool==='crop'?' active':''}" data-image-tool="crop"><i data-lucide="crop"></i><span>Crop</span></button><button type="button" id="toggleBackgroundEditor" role="tab" aria-selected="${tool==='background'}" class="editor-tab tone-background${tool==='background'?' active':''}" data-image-tool="background"><i data-lucide="image-plus"></i><span>Background</span></button></div>`;
  const operationDetails=revision=>revision.operation==='crop'&&Array.isArray(revision.details?.box)?`Crop: ${revision.details.box.join(', ')}${revision.details.method?` · ${operationName(revision.details.method)} analysis`:''}`:operationName(revision.operation);
  const bindImageTools=mediaId=>document.querySelectorAll('[data-image-tool]').forEach(node=>node.onclick=()=>{
    if(node.dataset.imageTool!==viewState('editor').tool)openMediaEditor(mediaId,node.dataset.imageTool);
  });
  const writeEditorRoute=destination=>{
    if(editorEpoch!==renderEpoch||location.hash===destination)return;
    const current=parseRoute(location.hash);
    const initial=current.view==='editor'&&!current.mediaId&&!current.params.has('tab');
    const normalizing=current.mediaId===parseRoute(destination).mediaId&&!current.params.has('tool');
    history[initial||normalizing?'replaceState':'pushState'](null,'',destination);
  };
  const syncEditorRoute=(mediaId,tool)=>writeEditorRoute(`#editor?media=${mediaId}&tool=${tool}`);
  const render=async options=>{
    if(typeof options==='string')options={cropStatus:options};
    options=options||{};
    if(editorEpoch!==renderEpoch)return;
    ++editorRenderSequence;
    cleanupEditorModalKey();
    saveViewState('editor',{analysisId:null,targetMediaId:null,backgroundOpen:false,...(options.cropStatus?{cropStatus:options.cropStatus,status:options.cropStatus}:{})});
    const tab=options.tab||editorPrefs().tab;
    saveEditorPrefs({tab});
    writeEditorRoute(`#editor?tab=${tab}`);
    const tabs=[{value:'crop',label:'Crop',icon:'crop'},{value:'background',label:'Background',icon:'image-plus'},{value:'trim',label:'Videos & animations',icon:'scissors'}];
    workspace.innerHTML=`<div class="page editor-page"><div class="editor-tabs" role="tablist">${tabs.map(item=>`<button type="button" role="tab" class="editor-tab tone-${item.value}${item.value===tab?' active':''}" data-editor-tab="${item.value}"><i data-lucide="${item.icon}"></i><span>${item.label}</span><b class="editor-tab-count" data-editor-count="${item.value}">${editorCounts[item.value]||0}</b></button>`).join('')}</div><div id="editorPane"><div class="empty">Loading...</div></div></div>`;
    document.querySelectorAll('[data-editor-tab]').forEach(node=>node.onclick=()=>{if(node.dataset.editorTab!==tab){saveEditorPrefs({tab:node.dataset.editorTab});render()}});
    reloadBackgroundCandidates=()=>{if(currentView==='editor'&&!Number(viewState('editor').targetMediaId)&&editorPrefs().tab==='background')renderBackgroundTab()};
    paintEditorCounts();refreshCounts();
    if(tab==='background')await renderBackgroundTab();
    else if(tab==='trim')await renderTrimTab();
    else await renderCropTab();
  };
  const openMediaEditor = async (mediaId,requestedTool=null,autoCrop=true) => {
    const sequence=++editorRenderSequence;
    const [state,revisions,savedPreview]=await Promise.all([api(`/api/v1/media/${mediaId}/editor-state`),api(`/api/v1/media/${mediaId}/revisions`),api(`/api/v1/media/${mediaId}/background-preview`).catch(()=>({status:'none'}))]);
    if(editorEpoch!==renderEpoch||sequence!==editorRenderSequence)return;
    activateImageDraft(mediaId,state.active_revision_id,requestedTool||viewState('editor').requestedTool);
    saveViewState('editor',{requestedTool:null,analysisId:null});
    const chosenTool=viewState('editor').tool;
    const existing=state.analyses.find(item=>Number(item.revision_id)===Number(state.active_revision_id)&&['pending','deferred'].includes(item.status));
    if(chosenTool==='crop'){
      // Crop is a manual tool: reuse a pending proposal when one exists, and
      // otherwise start a free-form session from the whole image. It must not
      // depend on the automatic detector having found removable margins.
      if(existing&&state.crop_review?.status!=='passed')return openCrop(existing.id);
      if(autoCrop){
        try{
          const manual=await api(`/api/v1/media/${mediaId}/crop-manual-analysis`,{method:'POST'});
          if(editorEpoch!==renderEpoch||sequence!==editorRenderSequence)return;
          if(manual?.id)return openCrop(manual.id);
        }catch(error){toast(error.message,true);}
      }
    }
    syncEditorRoute(mediaId,chosenTool);
    const active=revisions.items.find(revision=>revision.active);
    const original=[...revisions.items].reverse().find(revision=>revision.operation==='original'&&!revision.parent_revision_id);
    const editorState=viewState('editor');
    const backgroundStateMatches=Number(editorState.backgroundMediaId)===Number(mediaId);
    const backgroundOpen=Boolean(editorState.backgroundOpen);
    const savedPreviewMode=backgroundStateMatches&&editorState.backgroundPreviewMode==='mask'?'mask':'cutout';
    const savedBlur=backgroundStateMatches?Number(editorState.backgroundBlur ?? 12):12;
    const savedAssetId=backgroundStateMatches?Number(editorState.backgroundAssetId || 0):0;
    workspace.innerHTML=`<div class="page editor-page">
      <div class="page-head"><button class="btn" id="backEditor"><i data-lucide="chevron-left"></i>Editor</button><a class="icon-btn" id="cropOpenLibrary" title="Open in Library" href="${libraryHref(mediaId)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a><h2>Media #${mediaId}</h2>${state.is_edited?`<span class="badge good">${esc(editSummary(state.edit_operations))}</span>`:'<span class="badge">Original</span>'}</div>
      ${imageToolTabs(chosenTool)}
      ${state.crop_review?.blocked?`<div class="crop-admission-notice"><strong>Crop review required before collections</strong><p>${esc(state.crop_review.error_message||"Review the current version and apply a crop or confirm No crop needed.")}</p></div>`:""}
      <div class="editor-version-compare" ${chosenTool==='background'?'hidden':''}><section><h3>Current version</h3><img src="${esc(active?.content_url||state.content_url)}" alt=""></section><section><h3>Original</h3><img src="${esc(original?.content_url||state.content_url)}" alt=""></section></div>
      <div class="actions editor-state-actions"><button class="btn primary" id="analyzeCurrent" ${chosenTool!=='crop'?'hidden':''}><i data-lucide="scan-line"></i>Analyze current</button><button class="btn" id="approveCurrentCrop" ${chosenTool!=='crop'?'hidden':''}><i data-lucide="check"></i>No crop needed</button><button class="btn danger" id="resetOriginal" ${state.is_edited?'':'disabled'}><i data-lucide="rotate-ccw"></i>Reset to original</button></div>
       <section id="backgroundPanel" class="background-panel" ${backgroundOpen?'':'hidden'}>
         <div class="background-panel-head"><div><h3>Background replacement</h3><span id="backgroundStatus" class="background-status">${savedPreview?.status==='ready'?'Preview ready':'Preview required'}</span></div><div class="actions"><button id="analyzeBackgroundCurrent" class="btn"><i data-lucide="scan-search"></i>Check candidate</button><button id="removeBackgroundPreview" class="btn primary"><i data-lucide="scan-eye"></i>${savedPreview?.status==='ready'?'Regenerate automatic mask':'Remove background / Preview'}</button></div></div>
         <div class="background-zoom-control"><label for="backgroundZoom">Zoom <output id="backgroundZoomValue" for="backgroundZoom">100%</output></label><input id="backgroundZoom" type="range" min="100" max="400" value="${Number(editorState.backgroundZoom || 100)}"></div>
         <div class="background-preview-comparison"><figure><figcaption>Source</figcaption><div id="backgroundSourcePane" class="background-zoom-pane"><img id="backgroundSourceImage" src="${esc(active?.content_url||state.content_url)}" alt=""></div></figure><figure class="transparent-preview"><figcaption>Removed background</figcaption><div id="backgroundPreviewPane" class="background-zoom-pane"><div id="backgroundPreviewResult" class="background-preview-placeholder"><canvas id="backgroundPreviewCanvas" aria-label="Removed background preview"></canvas><i data-lucide="image"></i></div></div></figure></div>
         <div class="background-preview-modes" role="group" aria-label="Preview mode"><span>Preview</span><button type="button" class="btn${savedPreviewMode==='cutout'?' primary':''}" data-preview-mode="cutout" aria-pressed="${savedPreviewMode==='cutout'}">Cutout</button><button type="button" class="btn${savedPreviewMode==='mask'?' primary':''}" data-preview-mode="mask" aria-pressed="${savedPreviewMode==='mask'}">Mask</button></div>
         <div id="backgroundAfterPreview" class="background-after-preview" ${savedPreview?.status==='ready'?'':'hidden'}>
           <div class="background-generation-note">The automatic mask is ready. Choose a background and apply the result.</div>
           <div class="background-selected-state"><span id="selectedBackgroundSummary">No background selected</span><button id="chooseBackground" class="btn" disabled><i data-lucide="images"></i>Choose background</button></div>
           <figure id="backgroundCompositionFigure" class="background-composition-figure" hidden><figcaption>Composition preview</figcaption><canvas id="backgroundCompositionCanvas" aria-label="Background composition preview"></canvas></figure>
           <div class="background-compose-controls"><label for="backgroundBlur">Blur <span><output id="backgroundBlurValue" for="backgroundBlur">${savedBlur}</output>%</span></label><input id="backgroundBlur" type="range" min="0" max="100" value="${savedBlur}" disabled><span class="background-save-note">The composition updates automatically. Apply creates a full-resolution PNG version.</span><button class="btn primary" id="applyBackground" disabled><i data-lucide="check"></i>Apply background</button></div>
           <div id="backgroundLibraryModal" class="background-modal" hidden role="dialog" aria-modal="true" aria-labelledby="backgroundLibraryTitle"><div class="background-modal-backdrop" data-close-background-modal></div><div class="background-modal-window"><div class="background-modal-head"><h3 id="backgroundLibraryTitle">Choose background</h3><button id="closeBackgroundModal" class="icon-btn" title="Close"><i data-lucide="x"></i></button></div><div class="background-library-toolbar"><label>Category <select id="backgroundCategoryFilter" class="control"><option value="">All backgrounds</option></select></label><label>Import category <input id="backgroundImportCategory" class="control" list="backgroundCategoryNames" maxlength="80" placeholder="Category"></label><datalist id="backgroundCategoryNames"></datalist><input id="backgroundFileInput" type="file" accept="image/*" hidden><button id="chooseBackgroundFile" class="btn"><i data-lucide="upload"></i>Import background</button></div><div id="backgroundLibrary" class="background-grid"><div class="empty">No backgrounds</div></div><div class="background-modal-actions"><button id="cancelBackground" class="btn">Cancel</button><button id="selectBackground" class="btn primary" disabled><i data-lucide="check"></i>Select background</button></div></div></div>
         </div>
       </section>
       <section class="revision-list"><h3>Versions</h3>${revisions.items.map(revision=>`<article class="${revision.in_active_chain?'active-chain':''}"><img src="${esc(revision.content_url)}" alt=""><span><strong>${esc(operationDetails(revision))}</strong><small>${revision.width}×${revision.height} · ${formatBytes(revision.file_size)}${revision.active?' · Active':''}</small></span><button class="btn restore-revision" data-id="${revision.id}" ${revision.active?'disabled':''}>${revision.active?'Active':'Restore'}</button></article>`).join('')}</section>
     </div>`;
    document.querySelector('#backEditor').onclick=()=>{saveViewState('editor',{targetMediaId:null,analysisId:null,backgroundOpen:false});render({tab:chosenTool})};
    document.querySelector('#cropOpenLibrary').onclick=libraryLinkClick;
    document.querySelector('#approveCurrentCrop').onclick=async()=>{if(!confirm('Confirm that the current image needs no crop?'))return;try{await api(`/api/v1/media/${mediaId}/crop-review/approve`,{method:'POST',body:JSON.stringify({revision_id:state.active_revision_id})});toast('Image approved');refreshCounts();await openMediaEditor(mediaId,'crop',false);}catch(error){toast(error.message,true);}};
    document.querySelector('#analyzeCurrent').onclick=async()=>{try{const method=cropSettings.crop_selected_analysis;const result=method==='vision'?await api(`/api/v1/media/${mediaId}/crop-vision-analysis`,{method:'POST'}):await api('/api/v1/crop-analyses',{method:'POST',body:JSON.stringify({media_id:mediaId,min_area:cropSettings.crop_min_area_percent,padding:cropSettings.crop_padding_percent/100,tolerance:cropSettings.crop_background_tolerance})});if(result.id)await openCrop(result.id);else toast('No removable margins found')}catch(error){toast(error.message,true)}};
    const backgroundStatus=document.querySelector('#backgroundStatus');
    const afterPreview=document.querySelector('#backgroundAfterPreview');
    const chooseBackground=document.querySelector('#chooseBackground');
    const modal=document.querySelector('#backgroundLibraryModal');
    const modalFilter=document.querySelector('#backgroundCategoryFilter');
    const categoryFilter=modalFilter;
    const categoryInput=document.querySelector('#backgroundImportCategory');
    const categoryNames=document.querySelector('#backgroundCategoryNames');
    const fileInput=document.querySelector('#backgroundFileInput');
    const chooseFile=document.querySelector('#chooseBackgroundFile');
    const selectBackground=document.querySelector('#selectBackground');
    const blur=document.querySelector('#backgroundBlur');
    const applyBackground=document.querySelector('#applyBackground');
    const previewModeButtons=[...document.querySelectorAll('[data-preview-mode]')];
    const zoom=document.querySelector('#backgroundZoom');
    const zoomValue=document.querySelector('#backgroundZoomValue');
    const sourcePane=document.querySelector('#backgroundSourcePane');
    const previewPane=document.querySelector('#backgroundPreviewPane');
    const foregroundCanvas=document.querySelector('#backgroundPreviewCanvas');
    const compositionFigure=document.querySelector('#backgroundCompositionFigure');
    const compositionCanvas=document.querySelector('#backgroundCompositionCanvas');
    const compositionResult=compositionCanvas;
    let preview=savedPreview?.status==='ready'?savedPreview:null;
    let selectedBackground=savedAssetId;
    let temporaryBackground=savedAssetId;
    let selectedBackgroundData=null;
    let selectedBackgroundImage=null;
    let foregroundImage=null;
    const compositionForegroundCanvas=document.createElement('canvas');
    let previewMode=savedPreviewMode;
    let localFrame=0;
    let compositionReady=false;
    let assetItems=[];
    const setBackgroundStatus=(message,type='')=>{backgroundStatus.textContent=message;backgroundStatus.className=`background-status${type?` ${type}`:''}`};
    const loadImage=url=>new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>reject(new Error('Preview image could not be loaded.'));image.src=url});
    const updateApply=()=>{applyBackground.disabled=!(preview&&selectedBackground);if(!compositionReady)applyBackground.disabled=true};
    const applyZoom=()=>{const scale=Math.max(100,Number(zoom.value)||100);zoomValue.value=`${scale}%`;[sourcePane,previewPane].forEach(pane=>{const image=pane?.querySelector('img,canvas');if(image)image.style.width=`${scale}%`});saveViewState('editor',{backgroundZoom:scale});};
    let syncingScroll=false;
    const syncScroll=(source,target)=>{if(syncingScroll)return;syncingScroll=true;target.scrollLeft=source.scrollLeft;target.scrollTop=source.scrollTop;saveViewState('editor',{backgroundScrollLeft:source.scrollLeft,backgroundScrollTop:source.scrollTop});requestAnimationFrame(()=>syncingScroll=false)};
    sourcePane.onscroll=()=>syncScroll(sourcePane,previewPane);previewPane.onscroll=()=>syncScroll(previewPane,sourcePane);zoom.oninput=applyZoom;
    const renderAssets=(data,category='')=>{
      const categories=data.categories||[]; assetItems=data.items||[];
      modalFilter.innerHTML=`<option value="">All backgrounds</option>${categories.map(item=>`<option value="${esc(item.name)}" ${item.name===category?'selected':''}>${esc(item.name)} (${item.count})</option>`).join('')}`;
      categoryNames.innerHTML=categories.map(item=>`<option value="${esc(item.name)}"></option>`).join('');
      if(!categoryInput.value&&categories.length)categoryInput.value=categories[0].name;
      chooseFile.disabled=!categoryInput.value.trim();
      document.querySelector('#backgroundLibrary').innerHTML=assetItems.length?assetItems.map(asset=>`<button type="button" class="background-choice${Number(asset.id)===temporaryBackground?' selected':''}" data-id="${asset.id}"><img src="${esc(asset.content_url)}" loading="lazy" alt=""><span><strong>${esc(asset.original_name)}</strong><small>${esc(asset.category)} · ${asset.width||'?'}×${asset.height||'?'}</small></span></button>`).join(''):'<div class="empty">No backgrounds in this category</div>';
      document.querySelectorAll('.background-choice').forEach(node=>node.onclick=()=>{temporaryBackground=Number(node.dataset.id);document.querySelectorAll('.background-choice').forEach(choice=>choice.classList.toggle('selected',choice===node));selectBackground.disabled=false});
      const matching=assetItems.find(asset=>Number(asset.id)===selectedBackground); if(matching)selectedBackgroundData=matching;
      selectBackground.disabled=!temporaryBackground;
    };
    const loadAssets=async(category='')=>{const [assets,categories]=await Promise.all([api(`/api/v1/background-assets${category?`?category=${encodeURIComponent(category)}`:''}`),api('/api/v1/background-assets/categories')]);renderAssets({...assets,categories:categories.items||[]},category)};
    const resolveSelectedBackground=async()=>{if(!selectedBackground)return;const data=await api('/api/v1/background-assets');selectedBackgroundData=(data.items||[]).find(asset=>Number(asset.id)===selectedBackground)||null;chooseBackground.disabled=!selectedBackgroundData;updateSelectedSummary()};
    const updateSelectedSummary=()=>{const node=document.querySelector('#selectedBackgroundSummary');node.textContent=selectedBackgroundData?`Selected background: ${selectedBackgroundData.original_name} · ${selectedBackgroundData.category}`:'No background selected';};
    const renderLocalPreview=async()=>{if(!preview||!foregroundImage)return;drawForegroundPreview(compositionForegroundCanvas.getContext('2d'),foregroundImage,0,preview.width,preview.height,0,'cutout');drawForegroundPreview(foregroundCanvas.getContext('2d'),foregroundImage,0,preview.width,preview.height,0,previewMode);if(selectedBackgroundData){if(!selectedBackgroundImage||selectedBackgroundImage.src!==selectedBackgroundData.content_url)selectedBackgroundImage=await loadImage(selectedBackgroundData.content_url);drawCompositionPreview(compositionResult.getContext('2d'),compositionForegroundCanvas,selectedBackgroundImage,Number(blur.value));compositionFigure.hidden=false;compositionReady=true}else{compositionFigure.hidden=true;compositionReady=false}applyZoom();updateApply();setBackgroundStatus(selectedBackgroundData?'Composition preview ready':'Preview ready · '+Number(preview.subject_coverage).toFixed(1)+'% subject','good')};
    const scheduleLocalPreview=()=>{if(!preview||localFrame)return;setBackgroundStatus('Updating preview...');localFrame=requestAnimationFrame(()=>{localFrame=0;renderLocalPreview().catch(error=>setBackgroundStatus(error.message,'error'))})};
    const prepareForeground=async()=>{if(!preview)return;foregroundImage=await loadImage(preview.content_url.split('?')[0]);afterPreview.hidden=false;categoryFilter.disabled=false;categoryInput.disabled=false;chooseBackground.disabled=false;blur.disabled=false;foregroundCanvas.nextElementSibling?.setAttribute('hidden','');await renderLocalPreview()};
    document.querySelector('#analyzeBackgroundCurrent').onclick=async()=>{const button=document.querySelector('#analyzeBackgroundCurrent');const saved=viewState('editor');const parameters={tolerance:Number(saved.backgroundTolerance)||24,min_background_percent:Number(saved.backgroundMinimumArea)||25};button.disabled=true;setBackgroundStatus('Analyzing background...');try{const result=await api(`/api/v1/media/${mediaId}/background-analysis`,{method:'POST',body:JSON.stringify(parameters)});if(result.status==='candidate'){const candidate=result.candidate;setBackgroundStatus(`Candidate · ${Number(candidate.background_area_percent).toFixed(1)}% background`,'good')}else setBackgroundStatus('No replaceable background found','warn')}catch(error){setBackgroundStatus(error.message,'error')}finally{button.disabled=false}};
    document.querySelector('#removeBackgroundPreview').onclick=async()=>{const button=document.querySelector('#removeBackgroundPreview');const previousPreview=preview;button.disabled=true;setBackgroundStatus(previousPreview?'Regenerating automatic mask...':'Preparing the automatic background removal...');try{preview=await api(`/api/v1/media/${mediaId}/background-preview`,{method:'POST',body:JSON.stringify({force:Boolean(previousPreview)})});button.innerHTML='<i data-lucide="scan-eye"></i>Regenerate automatic mask';const sameAsPrevious=Boolean(preview.same_as_previous);foregroundImage=null;selectedBackgroundImage=null;compositionReady=false;await resolveSelectedBackground().catch(()=>{});await prepareForeground();if(sameAsPrevious)setBackgroundStatus('The automatic model produced the same mask again.','warn')}catch(error){if(error.message&&preview!==previousPreview){setBackgroundStatus(error.message,'error');afterPreview.hidden=false;updateApply();}else{preview=previousPreview;if(previousPreview){afterPreview.hidden=false;setBackgroundStatus(error.message,'error');updateApply()}else{afterPreview.hidden=true;setBackgroundStatus(error.message,'error')}}}finally{button.disabled=false;icons()}};
    const onKey=event=>{if(event.key==='Escape'&&!modal.hidden)closeModal()};
    cleanupEditorModalKey();
    cleanupEditorModalKey=()=>document.removeEventListener('keydown',onKey);
    const openModal=async()=>{temporaryBackground=selectedBackground;modal.hidden=false;document.addEventListener('keydown',onKey);await loadAssets(modalFilter.value||'');document.querySelector('#selectBackground').focus()};
    const closeModal=()=>{document.removeEventListener('keydown',onKey);modal.hidden=true;chooseBackground.focus()};
    chooseBackground.onclick=openModal;document.querySelector('#closeBackgroundModal').onclick=closeModal;document.querySelector('#cancelBackground').onclick=closeModal;modal.querySelector('[data-close-background-modal]').onclick=closeModal;
    modalFilter.onchange=async()=>{try{await loadAssets(modalFilter.value)}catch(error){toast(error.message,true)}};
    categoryInput.oninput=()=>{chooseFile.disabled=!categoryInput.value.trim()};chooseFile.onclick=()=>fileInput.click();
    fileInput.onchange=async()=>{const file=fileInput.files?.[0],category=categoryInput.value.trim();if(!file)return;if(!category){toast('Choose a category before importing',true);fileInput.value='';return}chooseFile.disabled=true;try{const body=new FormData();body.append('file',file);body.append('category',category);await api('/api/v1/background-assets/import',{method:'POST',body});toast('Background imported');await loadAssets(category)}catch(error){toast(error.message,true)}finally{fileInput.value='';chooseFile.disabled=!categoryInput.value.trim()}};
    // A card only changes temporaryBackground; selection is committed here
    // (selectedBackground=Number(node.dataset.id)) after confirmation.
    selectBackground.onclick=async()=>{selectedBackground=temporaryBackground;selectedBackgroundData=assetItems.find(asset=>Number(asset.id)===selectedBackground)||selectedBackgroundData;selectedBackgroundImage=null;saveViewState('editor',{backgroundMediaId:mediaId,backgroundAssetId:selectedBackground});updateSelectedSummary();closeModal();scheduleLocalPreview()};
    // The server compose preview endpoint remains available for API clients and
    // older integrations.
    const legacyComposePreviewEndpoint=media=>`/api/v1/media/${media}/background-compose-preview`;
    blur.oninput=()=>{document.querySelector('#backgroundBlurValue').value=blur.value;saveViewState('editor',{backgroundBlur:Number(blur.value)});scheduleLocalPreview()};
    previewModeButtons.forEach(button=>button.onclick=()=>{previewMode=button.dataset.previewMode==='mask'?'mask':'cutout';previewModeButtons.forEach(item=>{const active=item.dataset.previewMode===previewMode;item.classList.toggle('primary',active);item.setAttribute('aria-pressed',String(active))});saveViewState('editor',{backgroundPreviewMode:previewMode});scheduleLocalPreview()});
    applyBackground.onclick=async()=>{if(!preview||!selectedBackground||!compositionReady)return;applyBackground.disabled=true;setBackgroundStatus('Saving and activating new version...');try{await api(`/api/v1/media/${mediaId}/background-compose`,{method:'POST',body:JSON.stringify({preview_id:preview.preview_id,background_id:selectedBackground,blur:Number(blur.value)})});toast('Background version created and activated');saveViewState('editor',{backgroundOpen:true});await openMediaEditor(mediaId,null,false)}catch(error){setBackgroundStatus(error.message,'error');updateApply()}};
    document.querySelector('#resetOriginal').onclick=async()=>{if(!confirm('Reset this image to the original version? Saved versions will remain available.'))return;try{await api(`/api/v1/media/${mediaId}/reset-to-original`,{method:'POST'});toast('Original restored');await openMediaEditor(mediaId,null,false)}catch(error){toast(error.message,true)}};
    updateSelectedSummary();
    if(preview){await resolveSelectedBackground().catch(()=>{});prepareForeground().catch(error=>setBackgroundStatus(error.message,'error'));}
    requestAnimationFrame(()=>{const saved=viewState('editor');sourcePane.scrollLeft=Number(saved.backgroundScrollLeft||0);sourcePane.scrollTop=Number(saved.backgroundScrollTop||0);previewPane.scrollLeft=sourcePane.scrollLeft;previewPane.scrollTop=sourcePane.scrollTop;applyZoom()});
    document.querySelectorAll('.restore-revision').forEach(node=>node.onclick=async()=>{if(!confirm('Restore this version?'))return;try{await api(`/api/v1/media/${mediaId}/revisions/${node.dataset.id}/activate`,{method:'POST'});toast('Version restored');await openMediaEditor(mediaId,null,false)}catch(error){toast(error.message,true)}}); bindImageTools(mediaId); icons();
  };
  const openCrop = async id => {
    const sequence=++editorRenderSequence;
    const item=await api(`/api/v1/crop-analyses/${id}`);
    const revisions=await api(`/api/v1/media/${item.media_id}/revisions`);
    if(editorEpoch!==renderEpoch||sequence!==editorRenderSequence)return;
    cleanupEditorModalKey();
    const active=revisions.items.find(revision=>revision.active);
    if(Number(active?.id)!==Number(item.revision_id))return openMediaEditor(item.media_id,'crop');
    activateImageDraft(item.media_id,item.revision_id,'crop');
    saveViewState('editor',{analysisId:id,targetMediaId:item.media_id,requestedTool:null});
    syncEditorRoute(item.media_id,'crop');
    const isManual=item.method==='manual';
    const methodLabel=isManual?'Manual crop':item.method;
    workspace.innerHTML=`<div class="page editor-page"><div class="page-head"><button class="btn" id="backEditor"><i data-lucide="chevron-left"></i>Editor</button><h2>Media #${item.media_id}</h2><span class="badge" id="proposalMethod">${esc(methodLabel)}</span></div>${imageToolTabs("crop")}<div class="crop-workspace"><div class="crop-source"><div class="crop-stage" id="cropStage"><img id="cropSource" src="${esc(item.content_url)}" alt=""><div id="cropBoxOverlay" class="crop-box-overlay" data-crop-drag="move">${['nw','n','ne','e','se','s','sw','w'].map(h=>`<span class="crop-handle crop-handle-${h}" data-crop-drag="${h}"></span>`).join('')}</div></div></div><canvas id="cropPreview"></canvas></div><div class="crop-controls">${['Left','Top','Right','Bottom'].map((name,index)=>`<label>${name}<input class="control crop-coordinate" data-index="${index}" type="number" value="${item.box[index]}"></label>`).join('')}<button id="resetCrop" class="icon-btn" title="${isManual?'Reset to full image':'Reset suggested crop'}"><i data-lucide="rotate-ccw"></i></button></div><div class="actions"><button class="btn" id="analyzeCrop"><i data-lucide="scan-line"></i>Analyze</button><button class="btn" id="visionCrop"><i data-lucide="scan-eye"></i>Vision model</button><button class="btn primary" id="applyCrop"><i data-lucide="check"></i>Apply crop</button><button class="btn" id="noCrop">No crop needed</button>${isManual?'':'<button class="btn" id="skipCrop">Skip</button>'}<button class="btn danger" id="resetCropOriginal" ${revisions.items.length > 1 ? '' : 'disabled'}><i data-lucide="rotate-ccw"></i>Reset to original</button></div><section class="revision-list"><h3>Versions</h3>${revisions.items.map(r=>`<article class="${r.in_active_chain?'active-chain':''}"><img src="${esc(r.content_url)}" alt=""><span><strong>${esc(operationDetails(r))}</strong><small>${r.width}×${r.height} · ${formatBytes(r.file_size)}${r.active?' · Active':''}</small></span><button class="btn restore-revision" data-id="${r.id}" ${r.active?'disabled':''}>${r.active?'Active':'Restore'}</button></article>`).join('')}</section></div>`;
    document.querySelector('#backEditor').insertAdjacentHTML('afterend',`<a class="icon-btn" id="cropOpenLibrary" title="Open in Library" href="${libraryHref(item.media_id)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a>`);
    document.querySelector('#cropOpenLibrary').onclick=libraryLinkClick;
    document.querySelector('#backEditor').onclick=()=>{saveViewState('editor',{analysisId:null,targetMediaId:null});render({tab:'crop'})};
    bindImageTools(item.media_id);
    const openNextPending = async () => {
      refreshCounts();
      if(!viewState('editor').fromQueue)return openMediaEditor(item.media_id,'crop',false);
      await render('needs_attention');
      const next = document.querySelector('.open-crop-media');
      if (next) await openMediaEditor(Number(next.dataset.mediaId),'crop');
    };
    document.querySelector('#noCrop').onclick=async()=>{try{await api(`/api/v1/media/${item.media_id}/crop-review/approve`,{method:'POST',body:JSON.stringify({revision_id:item.revision_id})});await openNextPending()}catch(error){toast(error.message,true)}};
    const skipCrop=document.querySelector('#skipCrop');
    if(skipCrop)skipCrop.onclick=async()=>{try{if(item.status==='pending')await api(`/api/v1/crop-analyses/${id}/deferred`,{method:'POST'});await render({tab:'crop',cropStatus:'needs_attention'});refreshCounts()}catch(error){toast(error.message,true)}};
    const sourcePane=document.querySelector('.crop-source'),cropStage=document.querySelector('#cropStage'),cropBoxOverlay=document.querySelector('#cropBoxOverlay'),source=document.querySelector('#cropSource'),canvas=document.querySelector('#cropPreview'),inputs=[...document.querySelectorAll('.crop-coordinate')];
    const savedState=viewState('editor'); const savedBox=Number(savedState.boxRevisionId)===Number(item.revision_id)?savedState.box:null;
    if(Array.isArray(savedBox)&&savedBox.length===4)inputs.forEach((n,i)=>n.value=savedBox[i]);
    const previewPane=document.createElement('div');previewPane.className='crop-preview-pane';canvas.replaceWith(previewPane);previewPane.append(canvas);
    document.querySelector('.crop-workspace').insertAdjacentHTML('beforebegin',`<label class="crop-zoom">Zoom <input id="cropZoom" type="range" min="100" max="400" value="${Number(viewState('editor').zoom || 100)}"><output id="cropZoomValue">100%</output></label>`);
    const box=()=>inputs.map(n=>Number(n.value));
    const applyZoom=()=>{if(!source.naturalWidth||!canvas.width)return;const factor=Number(document.querySelector('#cropZoom').value)/100;const base=Math.min(sourcePane.clientWidth/source.naturalWidth,previewPane.clientWidth/canvas.width,1);const scaledW=source.naturalWidth*base*factor,scaledH=source.naturalHeight*base*factor;source.style.maxWidth='none';source.style.maxHeight='none';source.style.width=`${scaledW}px`;source.style.height=`${scaledH}px`;if(cropStage){cropStage.style.width=`${scaledW}px`;cropStage.style.height=`${scaledH}px`;}canvas.style.width=`${canvas.width*base*factor}px`;canvas.style.height=`${canvas.height*base*factor}px`;document.querySelector('#cropZoomValue').value=`${Math.round(factor*100)}%`};
    const draw=()=>{if(!source.naturalWidth)return;const [l,t,r,b]=clampCropBox(box(),source.naturalWidth,source.naturalHeight);canvas.width=Math.max(1,r-l);canvas.height=Math.max(1,b-t);canvas.getContext('2d').drawImage(source,l,t,r-l,b-t,0,0,r-l,b-t);if(cropBoxOverlay&&source.naturalHeight){cropBoxOverlay.style.left=`${(l/source.naturalWidth)*100}%`;cropBoxOverlay.style.top=`${(t/source.naturalHeight)*100}%`;cropBoxOverlay.style.width=`${(Math.max(1,r-l)/source.naturalWidth)*100}%`;cropBoxOverlay.style.height=`${(Math.max(1,b-t)/source.naturalHeight)*100}%`;}saveViewState('editor',{box:box(),boxRevisionId:item.revision_id});applyZoom()}; source.onload=draw; inputs.forEach(n=>n.oninput=draw);document.querySelector('#cropZoom').oninput=()=>{saveViewState('editor',{zoom:Number(document.querySelector('#cropZoom').value)});applyZoom()};document.querySelector('#resetCrop').title=isManual?'Reset to full image':'Reset suggested crop';document.querySelector('#resetCrop').onclick=()=>{inputs.forEach((n,i)=>n.value=item.box[i]);draw()};
    let cropDrag=null;
    cropBoxOverlay.onpointerdown=event=>{if(event.button!==0||!source.naturalWidth||!source.naturalHeight)return;const target=event.target.closest('[data-crop-drag]');if(!target)return;event.preventDefault();event.stopPropagation();cropDrag={pointerId:event.pointerId,handle:target.dataset.cropDrag||'move',startX:event.clientX,startY:event.clientY,startBox:clampCropBox(box(),source.naturalWidth,source.naturalHeight)};try{cropBoxOverlay.setPointerCapture(event.pointerId)}catch{}};
    cropBoxOverlay.onpointermove=event=>{if(!cropDrag||event.pointerId!==cropDrag.pointerId)return;const rect=source.getBoundingClientRect();if(!rect.width||!rect.height)return;const dx=(event.clientX-cropDrag.startX)*(source.naturalWidth/rect.width),dy=(event.clientY-cropDrag.startY)*(source.naturalHeight/rect.height);const next=dragCropBox(cropDrag.startBox,cropDrag.handle,dx,dy,source.naturalWidth,source.naturalHeight);inputs.forEach((n,i)=>{n.value=next[i]});draw()};
    const endCropDrag=event=>{if(!cropDrag||event.pointerId!==cropDrag.pointerId)return;cropDrag=null;try{if(cropBoxOverlay.hasPointerCapture(event.pointerId))cropBoxOverlay.releasePointerCapture(event.pointerId)}catch{}};
    cropBoxOverlay.onpointerup=endCropDrag;cropBoxOverlay.onpointercancel=endCropDrag;
    let syncingPan=false;
    const syncPan=(from,to)=>{if(syncingPan)return;syncingPan=true;const maxX=Math.max(1,from.scrollWidth-from.clientWidth),maxY=Math.max(1,from.scrollHeight-from.clientHeight);to.scrollLeft=(from.scrollLeft/maxX)*Math.max(0,to.scrollWidth-to.clientWidth);to.scrollTop=(from.scrollTop/maxY)*Math.max(0,to.scrollHeight-to.clientHeight);syncingPan=false};
    const bindPan=(pane,other)=>{pane.onscroll=()=>{syncPan(pane,other);if(pane===sourcePane)saveViewState('editor',{cropScrollLeft:pane.scrollLeft,cropScrollTop:pane.scrollTop});};let start=null;pane.onpointerdown=event=>{if(event.button!==0)return;start={x:event.clientX,y:event.clientY,left:pane.scrollLeft,top:pane.scrollTop};pane.setPointerCapture(event.pointerId);pane.classList.add('panning')};pane.onpointermove=event=>{if(!start)return;pane.scrollLeft=start.left-(event.clientX-start.x);pane.scrollTop=start.top-(event.clientY-start.y)};pane.onpointerup=event=>{start=null;pane.classList.remove('panning');if(pane.hasPointerCapture(event.pointerId))pane.releasePointerCapture(event.pointerId)}};
    bindPan(sourcePane,previewPane);bindPan(previewPane,sourcePane);
    source.addEventListener('load',()=>requestAnimationFrame(()=>{sourcePane.scrollLeft=savedState.cropScrollLeft||0;sourcePane.scrollTop=savedState.cropScrollTop||0;}),{once:true});
    document.querySelector('#analyzeCrop').onclick=async()=>{try{const result=await api('/api/v1/crop-analyses',{method:'POST',body:JSON.stringify({media_id:item.media_id,min_area:cropSettings.crop_min_area_percent,padding:cropSettings.crop_padding_percent/100,tolerance:cropSettings.crop_background_tolerance})});if(result.id)await openCrop(result.id);else toast('No removable margins found')}catch(error){toast(error.message,true)}};
    document.querySelector('#visionCrop').onclick=async()=>{try{const proposal=await api(`/api/v1/media/${item.media_id}/crop-vision-analysis`,{method:'POST'});inputs.forEach((n,i)=>n.value=proposal.box[i]);document.querySelector('#proposalMethod').textContent='vision';draw();toast('Vision proposal loaded')}catch(error){toast(error.message,true)}};
    document.querySelector('#applyCrop').onclick=async()=>{if(!confirm('Apply this crop? The original is kept in version history.'))return;try{if(item.status!=='pending')await api(`/api/v1/crop-analyses/${id}/reset`,{method:'POST'});await api(`/api/v1/crop-analyses/${id}/apply`,{method:'POST',body:JSON.stringify({box:box()})});toast('Crop applied');await openNextPending()}catch(error){toast(error.message,true)}};
    document.querySelector('#resetCropOriginal').onclick=async()=>{if(!confirm('Reset this image to the original version? Saved versions will remain available.'))return;try{await api(`/api/v1/media/${item.media_id}/reset-to-original`,{method:'POST'});toast('Original restored');await openMediaEditor(item.media_id,'crop',false)}catch(error){toast(error.message,true)}};
    document.querySelectorAll('.restore-revision').forEach(n=>n.onclick=async()=>{if(!confirm('Restore this version?'))return;try{await api(`/api/v1/media/${item.media_id}/revisions/${n.dataset.id}/activate`,{method:'POST'});toast('Version restored');openMediaEditor(item.media_id,null,false)}catch(error){toast(error.message,true)}}); icons();
  };
  const openTrim = async mediaId => {
    const sequence=++editorRenderSequence;
    const state=await api(`/api/v1/media/${mediaId}/trim-state`);
    if(editorEpoch!==renderEpoch||sequence!==editorRenderSequence)return;
    cleanupEditorModalKey();
    const source=state.source; let durationMs=Number(state.duration_ms)||0;
    const editorKey=Number(source.id);
    const revisionKey=editorDraftKey(editorKey,source.active_revision_id);
    syncEditorRoute(editorKey,'trim');
    // Persist the open clip and the in-progress draft so a refresh reopens the
    // same trim editor with its segments and zoom instead of the Editor list.
    saveViewState('editor',{editingMediaId:null,editingRevisionId:null,targetMediaId:editorKey,trimTarget:true,trimMediaId:editorKey,analysisId:null,backgroundOpen:false,requestedTool:null});
    const draft=restoreTrimDraft(viewState('editor').trimDrafts,editorKey,source.active_revision_id);
    const serverRanges=new Map((state.segments||[]).map(segment=>[`${Number(segment.start_ms)}:${Number(segment.end_ms)}`,segment]));
    let segments=(draft&&Array.isArray(draft.segments))
      ?draft.segments.map(segment=>{const start=Number(segment.start_ms)||0,end=Number(segment.end_ms)||0;const server=serverRanges.get(`${start}:${end}`);return {start_ms:start,end_ms:end,state:server?'saved':'new',media_item_id:server?.media_item_id,index:server?.index};})
      :(state.segments||[]).map(segment=>({start_ms:Number(segment.start_ms),end_ms:Number(segment.end_ms),media_item_id:segment.media_item_id,index:segment.index,state:'saved'}));
    const isVideo=source.media_type==='video';
    // A pending clip with no fragments can be confirmed as-is from inside the
    // editor, without going back to the review list to use "Looks good".
    const canConfirmOriginal=!state.derived_from_media_id&&state.review_status==='pending'&&!(state.segments||[]).length;
    const MIN_RANGE_MS=200;
    let pendingStartMs=Math.max(0,Number(draft?.startMs)||0);
    let pendingEndMs=Math.max(pendingStartMs+MIN_RANGE_MS,Number(draft?.endMs)||Math.max(0,durationMs));
    let rangeTouched=Boolean(draft?.rangeTouched);
    const savedView=Array.isArray(draft?.view)&&draft.view.length===2?draft.view.map(Number):null;
    workspace.innerHTML=`<div class="page editor-page trim-editor-page">
      <div class="page-head"><button class="btn" id="backEditor"><i data-lucide="chevron-left"></i>Editor</button><a class="icon-btn" id="trimOpenLibrary" title="Open in Library" href="${libraryHref(source.id)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a><h2>Trim ${isVideo?'video':'animation'}</h2><span class="badge">Media #${source.id}</span>${state.derived_from_media_id?`<span class="badge">Part ${state.trim_index||'?'}</span>`:''}</div>
      <div class="trim-layout">
        <div class="trim-stage">
          <div class="trim-preview">${isVideo?`<video id="trimSource" src="${esc(source.content_url)}" controls preload="metadata" playsinline></video>`:`<img id="trimSource" src="${esc(source.content_url)}" alt="">`}</div>
          ${isVideo?`<div class="trim-timeline-wrap">
            <div class="trim-zoom-bar">
              <button type="button" class="icon-btn" id="trimZoomOut" title="Zoom out"><i data-lucide="zoom-out"></i></button>
              <input id="trimZoom" type="range" min="1" max="64" step="1" value="1" aria-label="Timeline zoom">
              <button type="button" class="icon-btn" id="trimZoomIn" title="Zoom in"><i data-lucide="zoom-in"></i></button>
              <span class="trim-zoom-value" id="trimZoomValue">1×</span>
              <button type="button" class="btn" id="trimFitAll">Fit all</button>
              <button type="button" class="btn" id="trimFitSelection">Fit selection</button>
              <button type="button" class="icon-btn" id="trimPanLeft" title="Pan left"><i data-lucide="chevron-left"></i></button>
              <button type="button" class="icon-btn" id="trimPanRight" title="Pan right"><i data-lucide="chevron-right"></i></button>
            </div>
            <div class="trim-timeline" id="trimTimeline"><div class="trim-ruler" id="trimRuler"></div><div class="trim-track" id="trimTrack"><div class="trim-band" id="trimBand"></div><div class="trim-segments-lane" id="trimSegmentsLane"></div><div class="trim-handle trim-handle-start" id="trimHandleStart" role="slider" tabindex="0" aria-label="Range start" aria-valuemin="0"></div><div class="trim-handle trim-handle-end" id="trimHandleEnd" role="slider" tabindex="0" aria-label="Range end" aria-valuemin="0"></div><div class="trim-playhead" id="trimPlayhead"></div></div></div>
            <p class="muted trim-zoom-hint">Scroll to zoom, Shift+drag or the arrows to move, drag the track to seek.</p>
          </div>`:''}
        </div>
        <div class="trim-controls">
          <p class="muted">${isVideo?'Drag the markers or park the player and use the buttons to mark a range, add it to the list, then repeat for every fragment. The original file stays in the library.':'Mark a range, add it to the list, then repeat for every fragment. The original file stays in the library.'}</p>
          <label for="trimStartTime">Start<input id="trimStartTime" class="control" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" value="0:00.0"></label>
          <label for="trimEndTime">End<input id="trimEndTime" class="control" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" value="0:00.0"></label>
          <p class="muted trim-time-hint">Time format: mm:ss.d or seconds.</p>
          <div class="actions trim-range-actions"><button type="button" class="btn" id="trimSetStart" ${isVideo?'':'disabled'}><i data-lucide="log-in"></i>Set start here</button><button type="button" class="btn" id="trimSetEnd" ${isVideo?'':'disabled'}><i data-lucide="log-out"></i>Set end here</button><button type="button" class="btn" id="trimJumpEnd" ${isVideo?'':'disabled'}><i data-lucide="skip-forward"></i>Jump to end</button></div>
          <div class="actions"><button type="button" class="btn" id="previewTrim" ${isVideo?'':'disabled'}><i data-lucide="play"></i>Preview range</button><button type="button" class="btn primary" id="addTrimSegment"><i data-lucide="plus"></i>Add segment</button></div>
        </div>
      </div>
      <section class="trim-segments"><div class="page-head"><h3>Fragments</h3><span class="badge" id="trimSegmentCount">0</span></div><div id="trimSegmentList" class="item-list"></div></section>
      <div class="actions trim-save-actions"><button class="btn primary" id="saveTrim"><i data-lucide="scissors"></i>Save fragments</button><button class="btn" id="keepTrimOriginal" hidden><i data-lucide="check"></i>Keep original, no trim</button><span class="muted">Existing fragments are updated in place; removed ones are deleted.</span></div>
    </div>`;
    const startTime=document.querySelector('#trimStartTime'),endTime=document.querySelector('#trimEndTime');
    const video=isVideo?document.querySelector('#trimSource'):null;
    const timeline=document.querySelector('#trimTimeline'),track=document.querySelector('#trimTrack');
    const band=document.querySelector('#trimBand'),handleStart=document.querySelector('#trimHandleStart'),handleEnd=document.querySelector('#trimHandleEnd');
    const playhead=document.querySelector('#trimPlayhead'),segmentsLane=document.querySelector('#trimSegmentsLane'),ruler=document.querySelector('#trimRuler');
    const maxMs=()=>durationMs||(video&&Number.isFinite(video.duration)?Math.round(video.duration*1000):0);
    const clampMs=value=>{const top=maxMs();const number=Math.max(0,Math.round(Number(value)||0));return top?Math.min(top,number):number;};
    let viewStartMs=0,viewEndMs=0;
    const minSpanMs=()=>Math.max(MIN_RANGE_MS,Math.round((maxMs()||MIN_RANGE_MS)/64));
    const viewPercent=value=>{const span=(viewEndMs-viewStartMs)||1;return Math.max(0,Math.min(100,(value-viewStartMs)/span*100));};
    const segmentStateLabel=state=>({saved:'Saved',encoding:'Encoding',queued:'Queued',error:'Failed',new:'Not saved'}[state]||'Not saved');
    const saveTrimDraft=()=>{
      const drafts={...(viewState('editor').trimDrafts||{})};
      delete drafts[String(editorKey)];
      drafts[revisionKey]={revisionId:source.active_revision_id,segments:segments.map(segment=>({start_ms:segment.start_ms,end_ms:segment.end_ms})),startMs:pendingStartMs,endMs:pendingEndMs,rangeTouched,view:[viewStartMs,viewEndMs]};
      saveViewState('editor',{trimDrafts:drafts});
    };
    const clearTrimDraft=()=>{const drafts={...(viewState('editor').trimDrafts||{})};delete drafts[String(editorKey)];delete drafts[revisionKey];saveViewState('editor',{trimDrafts:drafts});};
    const renderZoomValue=()=>{const top=maxMs();const span=(viewEndMs-viewStartMs)||1;const factor=top?Math.max(1,Math.round(top/span)):1;const zoomInput=document.querySelector('#trimZoom');if(zoomInput)zoomInput.value=String(Math.min(64,factor));const label=document.querySelector('#trimZoomValue');if(label)label.textContent=`${factor}×`;};
    const syncRangeUI=()=>{
      startTime.value=formatTimecode(pendingStartMs);endTime.value=formatTimecode(pendingEndMs);
      if(!timeline)return;
      const startPct=viewPercent(pendingStartMs),endPct=viewPercent(pendingEndMs);
      band.style.left=`${startPct}%`;band.style.width=`${Math.max(0,endPct-startPct)}%`;
      handleStart.style.left=`${startPct}%`;handleEnd.style.left=`${endPct}%`;
      handleStart.setAttribute('aria-valuemax',String(Math.max(0,pendingEndMs-MIN_RANGE_MS)));handleStart.setAttribute('aria-valuenow',String(pendingStartMs));handleStart.setAttribute('aria-valuetext',formatTimecode(pendingStartMs));
      handleEnd.setAttribute('aria-valuemin',String(pendingStartMs+MIN_RANGE_MS));handleEnd.setAttribute('aria-valuenow',String(pendingEndMs));handleEnd.setAttribute('aria-valuetext',formatTimecode(pendingEndMs));
      timeline.classList.toggle('disabled',!maxMs());
    };
    const renderPlayhead=()=>{
      if(!playhead||!video)return;
      const ms=video.currentTime*1000;const span=viewEndMs-viewStartMs;
      if(span>0&&(ms<viewStartMs||ms>viewEndMs))setView(ms-span*0.1,ms+span*0.9,{persist:false});
      playhead.style.left=`${viewPercent(ms)}%`;
    };
    const seekTo=value=>{if(!video)return;const top=maxMs();const seconds=Math.max(0,top?Math.min(top,value):value)/1000;try{video.currentTime=seconds}catch{}};
    const setStart=value=>{rangeTouched=true;pendingStartMs=Math.max(0,Math.min(clampMs(value),pendingEndMs-MIN_RANGE_MS));syncRangeUI();};
    const setEnd=value=>{rangeTouched=true;const top=maxMs();pendingEndMs=clampMs(Math.max(value,pendingStartMs+MIN_RANGE_MS));if(top&&pendingEndMs>top)pendingEndMs=top;if(pendingEndMs<pendingStartMs+MIN_RANGE_MS)pendingEndMs=pendingStartMs+MIN_RANGE_MS;syncRangeUI();};
    const tickStepMs=span=>{if(span<=5000)return 500;if(span<=15000)return 1000;if(span<=30000)return 2000;if(span<=60000)return 5000;if(span<=180000)return 15000;if(span<=600000)return 60000;return 300000;};
    const renderTimeline=()=>{
      if(!timeline){syncRangeUI();return}
      const top=maxMs();
      if(viewEndMs<=viewStartMs){viewStartMs=0;viewEndMs=top||1;}
      ruler.innerHTML='';
      const span=viewEndMs-viewStartMs;
      if(top){const step=tickStepMs(span);for(let ms=Math.ceil(viewStartMs/step)*step;ms<=viewEndMs;ms+=step){const tick=document.createElement('span');tick.className='trim-tick';tick.style.left=`${viewPercent(ms)}%`;tick.textContent=formatTimecode(ms).replace(/\.0$/,'');ruler.appendChild(tick)}}
      segmentsLane.innerHTML='';
      segments.forEach((segment,index)=>{const item=document.createElement('button');item.type='button';item.className=`trim-segment-band${segment.state?' trim-segment-band-'+segment.state:''}`;item.dataset.index=String(index);const left=viewPercent(Number(segment.start_ms)||0),right=viewPercent(Number(segment.end_ms)||0);item.style.left=`${left}%`;item.style.width=`${Math.max(0,right-left)}%`;item.title=`${describeSegment(segment,index+1)} · ${segmentStateLabel(segment.state)}`;item.onpointerdown=event=>event.stopPropagation();item.onclick=event=>{event.stopPropagation();pendingStartMs=clampMs(segment.start_ms);pendingEndMs=clampMs(segment.end_ms);if(pendingEndMs<pendingStartMs+MIN_RANGE_MS)pendingEndMs=pendingStartMs+MIN_RANGE_MS;rangeTouched=true;syncRangeUI();seekTo(pendingStartMs);saveTrimDraft()};segmentsLane.appendChild(item)});
      syncRangeUI();
    };
    const setView=(start,end,{persist=true}={})=>{
      const top=maxMs()||1;const minSpan=minSpanMs();
      const span=Math.max(minSpan,Math.min(top,Number(end)-Number(start)||top));
      const origin=Math.max(0,Math.min(top-span,Number(start)||0));
      viewStartMs=origin;viewEndMs=origin+span;
      renderTimeline();renderZoomValue();
      if(persist)saveTrimDraft();
    };
    const segmentStateIcon=state=>{if(state==='saved')return 'check-circle';if(state==='encoding')return 'loader-circle';if(state==='queued')return 'clock';if(state==='error')return 'triangle-alert';return 'circle-dashed';};
    const segmentStateHtml=(state,index)=>`<span class="trim-segment-state ${esc(state||'new')}" data-segment-state="${index}"><i data-lucide="${segmentStateIcon(state)}" class="${state==='encoding'?'spin':''}"></i>${esc(segmentStateLabel(state))}</span>`;
    const updateSegmentState=index=>{const node=document.querySelector(`[data-segment-state="${index}"]`);if(!node)return;const state=segments[index]?.state;node.outerHTML=segmentStateHtml(state,index);icons();};
    const build=()=>{
      const list=segments.map((segment,index)=>`<article class="trim-segment"><span><strong>${esc(describeSegment(segment,index+1))}</strong><small>${formatDuration(segmentDurationMs(segment))}</small></span>${segmentStateHtml(segment.state,index)}<div class="actions"><button type="button" class="btn trim-edit" data-index="${index}"><i data-lucide="pencil"></i>Edit</button><button type="button" class="icon-btn danger trim-remove" data-index="${index}" title="Remove"><i data-lucide="trash-2"></i></button></div></article>`).join('');
      document.querySelector('#trimSegmentList').innerHTML=list||'<div class="empty">No segments yet. Set a range and add it.</div>';
      document.querySelector('#trimSegmentCount').textContent=String(segments.length);
      const saveButton=document.querySelector('#saveTrim');
      saveButton.innerHTML=`<i data-lucide="scissors"></i>Save ${segments.length} fragment(s)`;
      saveButton.disabled=!segments.length;
      const keepButton=document.querySelector('#keepTrimOriginal');
      if(keepButton)keepButton.hidden=!canConfirmOriginal||segments.length>0;
      document.querySelectorAll('.trim-edit').forEach(n=>n.onclick=()=>{const index=Number(n.dataset.index);const segment=segments[index];segments.splice(index,1);pendingStartMs=clampMs(segment.start_ms);pendingEndMs=clampMs(segment.end_ms);if(pendingEndMs<pendingStartMs+MIN_RANGE_MS)pendingEndMs=pendingStartMs+MIN_RANGE_MS;rangeTouched=true;seekTo(pendingStartMs);build();saveTrimDraft()});
      document.querySelectorAll('.trim-remove').forEach(n=>n.onclick=()=>{segments.splice(Number(n.dataset.index),1);build();saveTrimDraft()});
      renderTimeline();if(video)renderPlayhead();icons();
    };
    startTime.oninput=()=>startTime.classList.remove('invalid');endTime.oninput=()=>endTime.classList.remove('invalid');
    startTime.onchange=()=>{const parsed=parseTimecode(startTime.value);if(parsed===null){startTime.classList.add('invalid');toast('Enter the start as mm:ss.d, for example 0:56.0.',true);startTime.value=formatTimecode(pendingStartMs);startTime.classList.remove('invalid');return}setStart(parsed);seekTo(pendingStartMs);saveTrimDraft()};
    endTime.onchange=()=>{const parsed=parseTimecode(endTime.value);if(parsed===null){endTime.classList.add('invalid');toast('Enter the end as mm:ss.d, for example 0:56.0.',true);endTime.value=formatTimecode(pendingEndMs);endTime.classList.remove('invalid');return}setEnd(parsed);seekTo(pendingEndMs);saveTrimDraft()};
    document.querySelector('#backEditor').onclick=()=>{saveTrimDraft();saveViewState('editor',{targetMediaId:null,trimTarget:false,trimMediaId:null});render()};
    document.querySelector('#trimOpenLibrary').onclick=libraryLinkClick;
    document.querySelector('#previewTrim').onclick=()=>{if(!video)return;rangeTouched=true;seekTo(pendingStartMs);const playing=video.play();if(playing&&playing.catch)playing.catch(()=>{})};
    document.querySelector('#trimSetStart').onclick=()=>{if(video){setStart(Math.round(video.currentTime*1000));saveTrimDraft()}};
    document.querySelector('#trimSetEnd').onclick=()=>{if(video){setEnd(Math.round(video.currentTime*1000));saveTrimDraft()}};
    document.querySelector('#trimJumpEnd').onclick=()=>{if(video){video.pause();seekTo(pendingEndMs)}};
    document.querySelector('#addTrimSegment').onclick=()=>{const check=validateSegment(segments,pendingStartMs,pendingEndMs,maxMs());if(!check.ok){toast(check.message,true);return}segments=[...segments,{start_ms:pendingStartMs,end_ms:pendingEndMs,state:'new'}].sort((a,b)=>Number(a.start_ms)-Number(b.start_ms)).map((segment,index)=>({...segment,index:index+1}));build();saveTrimDraft()};
    document.querySelector('#saveTrim').onclick=async()=>{
      if(!segments.length){toast('Add at least one segment',true);return}
      const button=document.querySelector('#saveTrim');button.disabled=true;
      segments.forEach(segment=>{if(segment.state!=='saved')segment.state='queued'});
      build();
      try{
        const created=await api(`/api/v1/media/${source.id}/trim-jobs`,{method:'POST',body:JSON.stringify({segments:segmentsPayload(segments)})});
        const job=await waitForJob(created.status_url,progress=>{const running=(progress?.result&&progress.result.segments)||[];running.forEach(entry=>{const index=Number(entry.index)-1;if(index>=0&&index<segments.length){segments[index].state=entry.status;updateSegmentState(index)}})});
        const result=job.result||{};
        segments.forEach((segment,index)=>{segment.state='saved';if(result.segments&&result.segments[index]&&result.segments[index].media_item_id)segment.media_item_id=result.segments[index].media_item_id;updateSegmentState(index)});
        toast(`${result.segment_count||segments.length} fragment(s) saved`);
        clearTrimDraft();
      }catch(error){segments.forEach((segment,index)=>{if(segment.state!=='saved')segment.state='error';updateSegmentState(index)});toast(error.message,true)}
      finally{button.disabled=!segments.length}
    };
    const keepOriginal=document.querySelector('#keepTrimOriginal');
    if(keepOriginal)keepOriginal.onclick=async()=>{keepOriginal.disabled=true;try{await api(`/api/v1/trim-reviews/${source.id}/approve`,{method:'POST'});toast('Original kept without trimming');clearTrimDraft();saveViewState('editor',{targetMediaId:null,trimTarget:false,trimMediaId:null});await render('pending')}catch(error){toast(error.message,true);keepOriginal.disabled=false}};
    if(video){
      const enforceRange=()=>{if(video.paused)return;const top=maxMs();if(!top)return;const time=video.currentTime*1000;if(time>pendingEndMs+30){video.pause();try{video.currentTime=Math.min(pendingEndMs,top)/1000}catch{}}};
      video.addEventListener('timeupdate',()=>{renderPlayhead();enforceRange()});
      video.addEventListener('seeked',renderPlayhead);
      video.addEventListener('play',()=>{const top=maxMs();if(!top)return;const time=video.currentTime*1000;if(time<pendingStartMs-30||time>=pendingEndMs-30)seekTo(pendingStartMs)});
      video.addEventListener('ended',renderPlayhead);
      video.addEventListener('loadedmetadata',()=>{if(!durationMs&&Number.isFinite(video.duration)&&video.duration>0){durationMs=Math.round(video.duration*1000);if(!rangeTouched)pendingEndMs=durationMs;renderTimeline()}renderPlayhead();if(!savedView)setView(0,maxMs(),{persist:false})});
      const msFromClientX=clientX=>{const rect=track.getBoundingClientRect();const span=viewEndMs-viewStartMs;return rect.width?clampMs(viewStartMs+(clientX-rect.left)/rect.width*span):0};
      let drag=null;
      const applyDrag=event=>{if(drag.kind==='pan'){const rect=track.getBoundingClientRect();if(!rect.width)return;const span=viewEndMs-viewStartMs;const delta=(event.clientX-drag.startX)/rect.width*span;setView(drag.startView-delta,drag.startView+span-delta,{persist:false});return}const value=msFromClientX(event.clientX);if(drag.kind==='start'){setStart(value);seekTo(pendingStartMs)}else if(drag.kind==='end'){setEnd(value);seekTo(pendingEndMs)}else{seekTo(value)}};
      const beginDrag=(kind,event)=>{if(!maxMs())return;event.preventDefault();drag={kind,pointerId:event.pointerId};if(kind==='pan'){drag.startX=event.clientX;drag.startView=viewStartMs}try{track.setPointerCapture(event.pointerId)}catch{}applyDrag(event)};
      track.addEventListener('pointerdown',event=>{if(event.target===handleStart||event.target===handleEnd||event.target.closest('.trim-segment-band'))return;beginDrag(event.shiftKey?'pan':'play',event)});
      track.addEventListener('wheel',event=>{if(!maxMs())return;event.preventDefault();const rect=track.getBoundingClientRect();if(!rect.width)return;const span=viewEndMs-viewStartMs;const ratio=(event.clientX-rect.left)/rect.width;const anchor=viewStartMs+ratio*span;const factor=event.deltaY<0?1/1.4:1.4;const nextSpan=Math.max(minSpanMs(),Math.min(maxMs(),span*factor));setView(anchor-ratio*nextSpan,anchor-ratio*nextSpan+nextSpan)},{passive:false});
      handleStart.addEventListener('pointerdown',event=>beginDrag('start',event));
      handleEnd.addEventListener('pointerdown',event=>beginDrag('end',event));
      track.addEventListener('pointermove',event=>{if(drag&&event.pointerId===drag.pointerId)applyDrag(event)});
      const finishDrag=event=>{if(drag&&event.pointerId===drag.pointerId){drag=null;saveTrimDraft()}};
      track.addEventListener('pointerup',finishDrag);track.addEventListener('pointercancel',finishDrag);
      const nudge=(kind,delta)=>{if(kind==='start'){setStart(pendingStartMs+delta);seekTo(pendingStartMs)}else{setEnd(pendingEndMs+delta);seekTo(pendingEndMs)}};
      handleStart.onkeydown=event=>{const step=event.shiftKey?1000:100;if(event.key==='ArrowLeft'){event.preventDefault();nudge('start',-step)}else if(event.key==='ArrowRight'){event.preventDefault();nudge('start',step)}else if(event.key==='Home'){event.preventDefault();setStart(0);seekTo(0)}else if(event.key==='End'){event.preventDefault();setStart(pendingEndMs-MIN_RANGE_MS);seekTo(pendingEndMs-MIN_RANGE_MS)}};
      handleEnd.onkeydown=event=>{const step=event.shiftKey?1000:100;if(event.key==='ArrowLeft'){event.preventDefault();nudge('end',-step)}else if(event.key==='ArrowRight'){event.preventDefault();nudge('end',step)}else if(event.key==='Home'){event.preventDefault();setEnd(pendingStartMs+MIN_RANGE_MS);seekTo(pendingStartMs+MIN_RANGE_MS)}else if(event.key==='End'){event.preventDefault();setEnd(maxMs());seekTo(maxMs())}};
      const wireZoomButton=(id,handler)=>{const node=document.querySelector(`#${id}`);if(node)node.onclick=handler};
      wireZoomButton('trimZoomIn',()=>{const center=(viewStartMs+viewEndMs)/2;const span=(viewEndMs-viewStartMs)/1.5;setView(center-span/2,center+span/2)});
      wireZoomButton('trimZoomOut',()=>{const center=(viewStartMs+viewEndMs)/2;const span=(viewEndMs-viewStartMs)*1.5;setView(center-span/2,center+span/2)});
      wireZoomButton('trimFitAll',()=>setView(0,maxMs()));
      wireZoomButton('trimFitSelection',()=>setView(pendingStartMs,Math.max(pendingEndMs,pendingStartMs+minSpanMs())));
      wireZoomButton('trimPanLeft',()=>{const span=viewEndMs-viewStartMs;setView(viewStartMs-span*0.3,viewEndMs-span*0.3)});
      wireZoomButton('trimPanRight',()=>{const span=viewEndMs-viewStartMs;setView(viewStartMs+span*0.3,viewEndMs+span*0.3)});
      const zoomInput=document.querySelector('#trimZoom');
      if(zoomInput)zoomInput.oninput=()=>{const factor=Math.max(1,Math.min(64,Number(zoomInput.value)||1));const center=(viewStartMs+viewEndMs)/2;const span=(maxMs()||1)/factor;setView(center-span/2,center+span/2)};
    }
    build();
    if(isVideo&&maxMs())setView(savedView?savedView[0]:0,savedView?savedView[1]:maxMs(),{persist:false});
  };
  const targetMediaId=Number(editorState.targetMediaId || 0);
  if(targetMediaId){
    try{
      const media=await api(`/api/v1/media/${targetMediaId}`);
      if(editorEpoch!==renderEpoch)return;
      if(media.type==='video'||media.is_animated){syncEditorRoute(targetMediaId,'trim');await openTrim(targetMediaId);return;}
      await openMediaEditor(targetMediaId,editorState.requestedTool==='trim'?null:editorState.requestedTool);return;
    }catch(error){if(editorEpoch!==renderEpoch)return;toast(error.message,true);saveViewState('editor',{targetMediaId:null,analysisId:null,trimTarget:false,trimMediaId:null});}
  }
  if(editorState.analysisId){try{await openCrop(Number(editorState.analysisId));return}catch{saveViewState('editor',{analysisId:null})}}
  await render(editorState.cropStatus || editorState.status ? {cropStatus: editorState.cropStatus || editorState.status} : undefined);
}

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

// Collections list, saved collection view, and builder.
async function showCollections() {
  const collectionState=viewState('collections');
  if(collectionState.screen==='builder')return showCollectionBuilder();
  if(collectionState.screen==='detail'&&collectionState.collectionId)return showSavedCollection(collectionState.collectionId);
  const epoch=renderEpoch;
  setHeader('Collections','',button('Create','plus','primary'));
  actions.querySelector('button').onclick = () => navigate('collections?screen=builder');
  const data = await api('/api/v1/collections');
  if(epoch!==renderEpoch)return;
  data.items.sort((left, right) => {
    const byDate = String(right.created_at || '').localeCompare(String(left.created_at || ''));
    return byDate || Number(right.id) - Number(left.id);
  });
  const prefs = (() => { try { const saved = JSON.parse(localStorage.getItem('jiffle.collection-prefs') || '{}'); return {pageSize: 20, view: 'list', ...(saved && typeof saved === 'object' ? saved : {})}; } catch { return {pageSize: 20, view: 'list'}; } })();
  let page = Number(collectionState.page || 1);
  const render = async () => {
    const query = (document.querySelector('#collectionSearch')?.value || '').trim().toLowerCase();
    const filtered = data.items.filter(item => {
      if (!query) return true;
      const fields = [
        item.name,
        item.preset_name,
        ...(item.included_tags || []),
        ...(item.excluded_tags || []),
        ...(item.authors || []),
      ];
      return fields.some(val => String(val || '').toLowerCase().includes(query));
    });
    const pageSize = Math.max(1, Number(document.querySelector('#collectionPageSize')?.value || prefs.pageSize));
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize)); page = Math.min(page, totalPages);
    const visible = filtered.slice((page-1)*pageSize, page*pageSize);
    saveViewState('collections',{search:document.querySelector('#collectionSearch')?.value || '',page});
    const smart = document.querySelector('#collectionView')?.value === 'cards';
    const warning = item => Number(item.author_warning_count) > 0 ? `<span class="badge warn" title="Author limit exceeded"><i data-lucide="triangle-alert"></i>${item.author_warning_count}</span>` : '';
    const body = smart ? visible.map(item => `<article class="smart-collection"><div class="smart-previews" data-cover-count="${Math.min(4, (item.cover_urls || []).length)}">${item.cover_urls.map(url => `<img src="${esc(url)}" loading="lazy" alt="">`).join('') || '<div class="empty">No files</div>'}</div><div class="smart-body"><strong>${esc(item.name)}</strong><small>${item.item_count} files · ${esc(formatDateTime(item.created_at || ''))}</small><div class="actions">${warning(item)}<button class="btn open" data-id="${item.id}"><i data-lucide="eye"></i>Open</button><button class="btn export" data-id="${item.id}"><i data-lucide="download"></i>Export</button><button class="icon-btn archive" data-id="${item.id}" title="Download ZIP"><i data-lucide="file-archive"></i></button><button class="icon-btn danger delete" data-id="${item.id}" title="Delete"><i data-lucide="trash-2"></i></button></div></div></article>`).join('') : visible.map(item => `<article class="collection-item"><i data-lucide="folder"></i><div><strong>${esc(item.name)}</strong><small>${item.item_count} files · created ${esc(formatDateTime(item.created_at || ''))}</small></div><div class="actions">${warning(item)}<button class="btn open" data-id="${item.id}"><i data-lucide="eye"></i>Open</button><button class="btn export" data-id="${item.id}"><i data-lucide="download"></i>Export</button><button class="icon-btn archive" data-id="${item.id}" title="Download ZIP"><i data-lucide="file-archive"></i></button><button class="icon-btn danger delete" data-id="${item.id}" title="Delete"><i data-lucide="trash-2"></i></button></div></article>`).join('');
    document.querySelector('#collectionResults').innerHTML = body || '<div class="empty">No collections found</div>';
    document.querySelector('#collectionPager').innerHTML = `<span>${filtered.length} collections</span><button class="icon-btn" id="collectionPrev" title="Previous" ${page===1?'disabled':''}><i data-lucide="chevron-left"></i></button><span>Page ${page} of ${totalPages}</span><button class="icon-btn" id="collectionNext" title="Next" ${page===totalPages?'disabled':''}><i data-lucide="chevron-right"></i></button>`;
    document.querySelector('#collectionPrev').onclick=()=>{page--;render()}; document.querySelector('#collectionNext').onclick=()=>{page++;render()};
    bindCollectionActions(); applyCollectionExportStates();
  };
  workspace.innerHTML = `<div class="page"><div class="collection-toolbar"><input id="collectionSearch" class="control" placeholder="Search by name"><select id="collectionPageSize" class="control"><option value="10">10 per page</option><option value="20">20 per page</option><option value="50">50 per page</option></select><select id="collectionView" class="control"><option value="list">List</option><option value="cards">Smart cards</option></select></div><div id="collectionResults" class="item-list"></div><div id="collectionPager" class="collection-pager"></div></div>`;
  document.querySelector('#collectionSearch').value=collectionState.search || ''; document.querySelector('#collectionPageSize').value=String(prefs.pageSize); document.querySelector('#collectionView').value=prefs.view;
  document.querySelector('#collectionSearch').oninput=()=>{page=1;render()}; document.querySelector('#collectionPageSize').onchange=event=>{prefs.pageSize=Number(event.target.value);try{localStorage.setItem('jiffle.collection-prefs',JSON.stringify(prefs));}catch{}page=1;render()}; document.querySelector('#collectionView').onchange=event=>{prefs.view=event.target.value;try{localStorage.setItem('jiffle.collection-prefs',JSON.stringify(prefs));}catch{}render()};
  await render();
  function bindCollectionActions(){
    document.querySelectorAll('.export').forEach(node=>node.onclick=()=>exportCollection(node.dataset.id));
    document.querySelectorAll('.delete').forEach(node=>node.onclick=async()=>{
      if(!confirm('Delete this collection? Library files are kept.'))return;
      try {
        await api(`/api/v1/collections/${node.dataset.id}`,{method:'DELETE'});
        if(currentView==='collections')await showCollections();
      } catch (error) {
        toast(error.message, true);
      }
    });
    document.querySelectorAll('.open').forEach(node=>node.onclick=()=>navigate(`collections?id=${node.dataset.id}`));
  }
}

const collectionSourceUrl = item => item.file_source_url || item.source_url || '';
async function copyCollectionSources(collection) {
  const links = collection.items.map(collectionSourceUrl);
  if(!links.some(Boolean)){toast('No source links are available.',true);return;}
  try{await copyTextToClipboard(links.join('\n'));toast(`Copied ${links.filter(Boolean).length} source links`);}catch(error){toast(error.message,true);}
}
async function showSavedCollection(id) {
  const epoch=renderEpoch;
  const c=await api(`/api/v1/collections/${id}`);
  if(epoch!==renderEpoch)return;
  setHeader('Collections');
  const collectionMedia=item=>`<figure class="collection-media">${item.media_type==='video'?`<video class="collection-preview" src="${esc(item.content_url)}" poster="${esc(item.thumbnail_url)}" controls preload="metadata"></video>`:`<a class="collection-preview-link" data-media-id="${item.id}" href="${esc(item.content_url)}" target="_blank" rel="noopener"><img class="collection-preview" src="${esc(item.thumbnail_url)}" loading="lazy" alt=""></a>`}<figcaption>${item.source_url?`<a href="${safeHref(item.source_url)}" target="_blank" rel="noopener">Source</a>`:'<span>Unknown source</span>'}<a class="icon-btn collection-library" data-media-id="${item.id}" href="${libraryHref(item.id)}" target="${libraryTarget()}" rel="noopener" title="Open in Library" aria-label="Open in Library"><i data-lucide="images"></i></a></figcaption></figure>`;
  workspace.innerHTML=`<div class="page collection-page"><div class="page-head"><button class="btn" id="backCollections"><i data-lucide="chevron-left"></i>Collections</button><h2>${esc(c.name)}</h2><span class="badge">${c.items.length}</span><button id="exportSavedCollection" data-id="${c.id}" type="button" class="btn"><i data-lucide="download"></i>Export</button><button class="btn archive" data-id="${c.id}" title="Download ZIP"><i data-lucide="file-archive"></i>ZIP</button><button id="copyCollectionSources" class="icon-btn" title="Copy image source links" aria-label="Copy image source links"><i data-lucide="copy"></i></button><button id="reuseCollectionRules" type="button" class="btn" title="Open these rules as a new draft in Collection Builder"><i data-lucide="wand-sparkles"></i>Use rules</button><button id="deleteSavedCollection" type="button" class="icon-btn danger" title="Delete"><i data-lucide="trash-2"></i></button></div><div class="collection-meta"><span>Created: ${esc(formatDateTime(c.created_at))}</span>${c.preset_name?`<span>Preset: ${esc(c.preset_name)}</span>`:''}<span>Rules: ${esc(c.preset_query||(c.included_tags||[]).join(' '))}</span><form id="jiggieForm"><label for="jiggieUrl">URL Jiggie</label><div class="jiggie-control"><input id="jiggieUrl" class="control" type="url" value="${esc(c.jiggie_url||'')}" placeholder="https://jiggie.fun/..."><button class="btn primary"><i data-lucide="save"></i>Save</button>${c.jiggie_url?`<a class="icon-btn" href="${safeHref(c.jiggie_url)}" target="_blank" rel="noopener" title="Open Jiggie"><i data-lucide="external-link"></i></a>`:''}</div></form></div><div class="collection-gallery">${c.items.map(collectionMedia).join('')}</div></div>`;
  document.querySelector('#backCollections').onclick=()=>navigate('collections?screen=list');
  document.querySelector('#exportSavedCollection').onclick=()=>exportCollection(c.id);
  document.querySelector('#copyCollectionSources').onclick=()=>copyCollectionSources(c);
  document.querySelector('#reuseCollectionRules').onclick=()=>{
    saveViewState('collections',{screen:'builder',draft:{id:`${Date.now()}-${Math.random()}`,name:'',query:c.preset_query||(c.included_tags||[]).join(' '),requested_count:Number(c.requested_count||c.items.length||10),preset_id:c.preset_id||null,preset_name:c.preset_name||'',preview:null,rejectedIds:[]}});
    navigate('collections?screen=builder');
  };
  document.querySelector('#deleteSavedCollection').onclick=async()=>{
    if(!confirm('Delete this collection? Library files are kept.'))return;
    try{
      await api(`/api/v1/collections/${c.id}`,{method:'DELETE'});
      toast('Collection deleted');
      navigate('collections?screen=list');
    }catch(error){
      toast(error.message,true);
    }
  };
  document.querySelectorAll('.collection-preview-link').forEach(node=>node.onclick=event=>{
    if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&event.button===0){
      const item=c.items.find(entry=>Number(entry.id)===Number(node.dataset.mediaId));
      if(!item)return;
      event.preventDefault();
      openMediaLightbox({contentUrl:item.content_url,type:item.media_type||'image',title:`Media #${item.id}`});
    }
  });
  document.querySelectorAll('.collection-library').forEach(node=>node.onclick=libraryLinkClick);
  document.querySelector('#jiggieForm').onsubmit=async event=>{event.preventDefault();try{await api(`/api/v1/collections/${c.id}`,{method:'PATCH',body:JSON.stringify({jiggie_url:document.querySelector('#jiggieUrl').value})});toast('URL saved');}catch(error){toast(error.message,true);}};
  applyCollectionExportStates();
}

async function showCollectionBuilder() {
  const epoch=renderEpoch;
  setHeader('Collection builder','Draft saved in this tab',button('New draft','file-plus'));
  const [presets]=await Promise.all([api('/api/v1/collection-presets'), loadShelvesCatalog()]);
  if(epoch!==renderEpoch)return;
  let draft=viewState('collections').draft || {id:`${Date.now()}-${Math.random()}`,name:'',query:'',requested_count:10,preset_id:null,preset_name:'',preview:null,rejectedIds:[]};
  saveViewState('collections',{screen:'builder',draft});
  let preview=draft.preview;
  let rejectedIds=[...(draft.rejectedIds||[])];
  let operation=0;
  workspace.innerHTML = `<div class="page collection-builder"><section class="panel"><div class="panel-head"><i data-lucide="wand-sparkles"></i>Selection rules</div><div class="panel-body builder-fields"><div class="form-row"><label>Preset</label><select id="builderPreset" class="control"><option value="">No preset</option>${presets.items.map(item => `<option value="${item.id}">${esc(item.name)}</option>`).join('')}</select></div><div class="form-row"><label>Preset name</label><input id="builderPresetName" class="control" maxlength="120" placeholder="Name for a new preset"></div><div class="form-row"><label>Collection name</label><input id="builderName" class="control" maxlength="120"></div><div class="form-row"><label>Count</label><input id="builderCount" class="control" type="number" min="1" max="1000" value="10"></div><div class="form-row builder-search"><label>Search</label><div class="search-wrap has-leading-single"><button id="builderMediaTypeBtn" type="button" class="search-inline-btn" title="Media type: All media"><i data-lucide="layers"></i></button><div id="builderMediaTypeMenu" class="search-popover-menu media-type-popover" hidden>${MEDIA_TYPE_MODES.map(mode => `<button type="button" class="search-popover-item" data-media-type-value="${mode.value}"><span class="popover-item-label"><i data-lucide="${mode.icon}"></i><span>${esc(mode.label)}</span></span></button>`).join('')}</div><div id="builderQueryBackdrop" class="search-backdrop" aria-hidden="true"></div><input id="builderQuery" class="control search has-backdrop" placeholder="portrait blue_eyes -comic author:artist shelf:pinup" autocomplete="off" spellcheck="false"><div id="builderQuerySuggest" class="tag-suggest" hidden></div></div></div><div class="builder-actions"><button id="savePreset" class="btn"><i data-lucide="bookmark-plus"></i>Save preset</button><button id="deletePreset" class="icon-btn danger" title="Delete selected preset"><i data-lucide="trash-2"></i></button><button id="generateCollection" class="btn primary"><i data-lucide="shuffle"></i>Generate</button></div></div></section><div id="builderSummary" class="builder-summary"></div><div id="builderPreview" class="collection-preview-grid"><div class="empty">Enter tags and generate a selection</div></div><div class="builder-savebar"><button id="cancelBuilder" class="btn"><i data-lucide="chevron-left"></i>Collections</button><span id="builderStatus">No collection generated yet</span><button id="commitCollection" class="btn primary" disabled><i data-lucide="save"></i>Save collection</button></div></div>`;
  const root=document.querySelector('.collection-builder');
  const input=id=>root.querySelector(`#${id}`);
  input('builderName').value=draft.name||'';
  input('builderQuery').value=draft.query||'';
  bindSearchBackdrop(input('builderQuery'), input('builderQueryBackdrop'));
  input('builderCount').value=String(draft.requested_count||10);
  input('builderPreset').value=String(draft.preset_id||'');
  input('builderPresetName').value=draft.preset_name||'';
  const fields=()=>({query:input('builderQuery').value.trim(),requested_count:Number(input('builderCount').value)});
  const updateDraft=changes=>{
    const current=viewState('collections').draft;
    if(current?.id!==draft.id)return false;
    draft={...current,...changes};preview=draft.preview;rejectedIds=[...(draft.rejectedIds||[])];
    saveViewState('collections',{draft});
    return true;
  };
  const saveDraft=()=>updateDraft({...fields(),name:input('builderName').value,preset_id:Number(input('builderPreset').value)||null,preset_name:input('builderPresetName').value});
  const beginRequest=()=>{
    saveDraft();const token=++collectionRequestSequence;
    collectionDraftRequests.set(draft.id,token);++operation;return token;
  };
  const requestCurrent=token=>viewState('collections').draft?.id===draft.id&&collectionDraftRequests.get(draft.id)===token;
  const finishRequest=(token,changes)=>{
    if(!requestCurrent(token))return false;
    collectionDraftRequests.delete(draft.id);updateDraft(changes);
    if(root.isConnected)renderPreview();
    else if(currentView==='collections'&&viewState('collections').screen==='builder')showCollectionBuilder();
    return true;
  };
  const syncBuilderMediaTypeBtn=()=>{
    const btn=input('builderMediaTypeBtn');
    const menu=input('builderMediaTypeMenu');
    if(!btn)return;
    const parsed=parseLibrarySearch(input('builderQuery').value);
    let activeType=parsed.types.length?parsed.types.at(-1):'';
    if(activeType==='gif')activeType='animated';
    if(!activeType&&parsed.hasFlags.includes('motion'))activeType='motion';
    const mode=MEDIA_TYPE_MODES.find(m=>m.value===activeType)||MEDIA_TYPE_MODES[0];
    btn.classList.toggle('active',Boolean(mode.value));
    btn.title=`Media type: ${mode.label}`;
    btn.innerHTML=`<i data-lucide="${mode.icon}"></i>`;
    menu?.querySelectorAll('.search-popover-item').forEach(node=>{
      node.classList.toggle('active',node.dataset.mediaTypeValue===mode.value);
    });
    icons();
  };
  const renderQueryChips=()=>{
    renderSearchBackdrop(input('builderQuery'), input('builderQueryBackdrop'));
    syncBuilderMediaTypeBtn();
  };
  const renderBuilderChips=renderQueryChips;
  const canSave=()=>Boolean(!collectionDraftRequests.has(draft.id)&&preview?.can_save&&selectionRulesMatch(draft)&&input('builderName').value.trim());
  const renderPreview=()=>{
    if(!root.isConnected)return;
    renderBuilderChips();
    input('commitCollection').disabled=!canSave();
    input('generateCollection').disabled=collectionDraftRequests.has(draft.id);
    if(!preview){input('builderStatus').textContent='No collection generated yet';return;}
    const similar=preview.most_similar_collection?`Similarity ${Math.round(preview.max_similarity*100)}% with "${esc(preview.most_similar_collection.name)}"`:'';
    input('builderSummary').innerHTML=`<span class="badge ${preview.can_save?'good':'warn'}">Available ${preview.available_count}, selected ${preview.items.length} of ${preview.requested_count}</span>${similar?`<span>${similar}</span>`:''}`;
    input('builderPreview').innerHTML=preview.items.map((item,index)=>`<article class="builder-card${item.author_limit_exceeded?' limit-warning':''}${item.issue?' invalid-selection':''}"><div class="builder-image"><img src="${esc(item.thumbnail_url)}" data-open-builder-preview="${index}" title="Open full size" loading="lazy" alt="Media #${item.id}"><a class="icon-btn open-builder-library" data-media-id="${item.id}" href="${libraryHref(item.id)}" target="${libraryTarget()}" rel="noopener" title="Open in Library" aria-label="Open in Library"><i data-lucide="images"></i></a>${item.author_limit_exceeded?'<span class="limit-icon" title="Author item limit exceeded"><i data-lucide="triangle-alert"></i></span>':''}<button class="icon-btn swap-builder-item" data-index="${index}" title="Replace"><i data-lucide="refresh-cw"></i></button></div><div><strong>${esc(item.author||'Unknown author')}</strong><small title="${item.usage_count} collection${item.usage_count===1?'':'s'} · ${item.last_used_at?esc(formatDateTime(item.last_used_at)):'never used'}">${item.usage_count}× · ${item.last_used_at?esc(formatDateTime(item.last_used_at)):'never used'}</small>${item.issue?`<p class="selection-issue">${esc(item.issue)}</p>`:''}</div></article>`).join('')||'<div class="empty">No matching images</div>';
    input('builderStatus').textContent=!selectionRulesMatch(draft)?'Rules changed — Generate a new selection before saving':preview.can_save?'Selection is ready to save':preview.items.some(item=>item.issue)?'Review the highlighted files; your selection has not been replaced':'Not enough matching images';
    root.querySelectorAll('[data-open-builder-preview]').forEach(node=>node.onclick=()=>{
      const item=preview.items[Number(node.dataset.openBuilderPreview)];
      if(!item)return;
      openMediaLightbox({contentUrl:item.content_url||`/api/v1/media/${item.id}/content`,type:item.media_type||item.type||'image',title:`${item.author||'Unknown author'} · Media #${item.id}`});
    });
    root.querySelectorAll('.open-builder-library').forEach(node=>node.onclick=libraryLinkClick);
    root.querySelectorAll('.swap-builder-item').forEach(node=>node.onclick=async()=>{
      if(collectionDraftRequests.has(draft.id))return;
      const index=Number(node.dataset.index),old=preview.items[index],version=beginRequest();
      const requestPreview=preview,requestRejected=[...rejectedIds];
      node.disabled=true;renderPreview();
      try{
        const replacement=await api('/api/v1/collection-previews/replacement',{method:'POST',body:JSON.stringify({...fields(),current_ids:preview.items.filter((_,i)=>i!==index).map(item=>item.id),rejected_ids:[...rejectedIds,old.id]})});
        if(!requestCurrent(version))return;
        const items=requestPreview.items.map((item,i)=>i===index?replacement:item);
        finishRequest(version,{preview:{...requestPreview,items,can_save:items.length===requestPreview.requested_count&&!items.some(item=>item.issue)},rejectedIds:[...requestRejected,old.id]});
      }catch(error){finishRequest(version,{});if(root.isConnected)toast(error.message,true);}finally{node.disabled=false;}
    });
    icons();
  };
  const presetSelect = () => input('builderPreset');
  const presetNameInput = () => input('builderPresetName');
  const selectedPreset = () => presets.items.find(item => item.id === Number(presetSelect().value)) || null;
  presetSelect().onchange=()=>{
    const preset=selectedPreset();
    if(preset){input('builderQuery').value=preset.query||'';input('builderCount').value=preset.requested_count;presetNameInput().value = preset.name;}
    else presetNameInput().value='';
    saveDraft();renderPreview();
  };
  root.querySelectorAll('input').forEach(node=>node.addEventListener('input',()=>{node.classList.remove('invalid');saveDraft();renderPreview();}));
  attachSearchAutocomplete(input('builderQuery'), input('builderQuerySuggest'), () => { input('builderQuery').classList.remove('invalid'); saveDraft(); renderPreview(); });
  const builderTypeBtn=input('builderMediaTypeBtn');
  const builderTypeMenu=input('builderMediaTypeMenu');
  if(builderTypeBtn&&builderTypeMenu){
    builderTypeBtn.onclick=event=>{
      event.stopPropagation();
      builderTypeMenu.hidden=!builderTypeMenu.hidden;
    };
    builderTypeMenu.querySelectorAll('.search-popover-item').forEach(item=>{
      item.onclick=event=>{
        event.stopPropagation();
        const chosen=item.dataset.mediaTypeValue||'';
        const retained=parseLibrarySearch(input('builderQuery').value).terms.filter(term=>{
          const lower=term.toLowerCase();
          return !/^type:(image|video|animated|gif|motion|moving)$/i.test(lower)&&lower!=='has:motion'&&lower!=='is:motion'&&lower!=='has:moving'&&lower!=='is:moving';
        });
        if(chosen)retained.push(`type:${chosen}`);
        input('builderQuery').value=retained.join(' ');
        input('builderQuery').classList.remove('invalid');
        builderTypeMenu.hidden=true;
        saveDraft();
        renderPreview();
      };
    });
    document.addEventListener('click',event=>{
      if(builderTypeMenu&&!builderTypeMenu.hidden&&!event.target.closest('#builderMediaTypeMenu')&&!event.target.closest('#builderMediaTypeBtn')){
        builderTypeMenu.hidden=true;
      }
    });
  }
  input('generateCollection').onclick=async()=>{
    const rules=fields(),version=beginRequest();
    renderPreview();
    try{
      const generated=await api('/api/v1/collection-previews',{method:'POST',body:JSON.stringify(rules)});
      finishRequest(version,{preview:generated,rejectedIds:[],generatedRules:rules});
    }catch(error){finishRequest(version,{});if(root.isConnected)toast(error.message,true);}
  };
  input('savePreset').onclick=async()=>{
    const name=presetNameInput().value.trim();
    if(!name){presetNameInput().classList.add('invalid');presetNameInput().focus();toast('Enter a preset name',true);return;}
    const preset=selectedPreset();
    try{
      const saved=preset
        ? await api(`/api/v1/collection-presets/${preset.id}`, {method:'PUT',body:JSON.stringify({name,...fields()})})
        : await api('/api/v1/collection-presets',{method:'POST',body:JSON.stringify({name,...fields()})});
      if(preset){Object.assign(preset, saved);presetSelect().querySelector(`option[value="${preset.id}"]`).textContent=saved.name;}
      else{presets.items.push(saved);presetSelect().add(new Option(saved.name,String(saved.id),true,true));}
      presetNameInput().value=saved.name;saveDraft();toast(preset?'Preset updated':'Preset saved');
    }catch(error){toast(error.message,true);}
  };
  input('deletePreset').onclick=async()=>{
    const id=Number(presetSelect().value);if(!id)return;
    try{await api(`/api/v1/collection-presets/${id}`,{method:'DELETE'});presets.items=presets.items.filter(item=>item.id!==id);presetSelect().querySelector(`option[value="${id}"]`).remove();presetNameInput().value='';saveDraft();toast('Preset deleted');}catch(error){toast(error.message,true);}
  };
  input('commitCollection').onclick=async()=>{
    if(!canSave())return;
    input('commitCollection').disabled=true;
    try{
      await api('/api/v1/collections',{method:'POST',body:JSON.stringify({name:input('builderName').value.trim(),preset_id:Number(presetSelect().value)||null,...fields(),media_item_ids:preview.items.map(item=>item.id)})});
      if(viewState('collections').draft?.id===draft.id)saveViewState('collections',{draft:null});
      toast('Collection saved');if(root.isConnected)navigate('collections?screen=list');
    }catch(error){if(root.isConnected){input('builderStatus').textContent=error.message;input('commitCollection').disabled=!canSave();if(/name already exists/i.test(error.message)){input('builderName').classList.add('invalid');input('builderName').focus();}toast(error.message,true);}}
  };
  input('cancelBuilder').onclick=()=>{saveDraft();navigate('collections?screen=list');};
  actions.querySelector('button').onclick=()=>{
    if((draft.preview||draft.name||draft.query)&&!confirm('Discard this draft and start a new collection?'))return;
    ++operation;collectionDraftRequests.delete(draft.id);saveViewState('collections',{draft:null,scrollTop:0});navigate('collections?screen=builder',{replace:true});
  };
  saveDraft();renderPreview();icons();
  if(preview&&!collectionDraftRequests.has(draft.id)){
    const version=operation,requestSequence=collectionRequestSequence;
    try{
      const checked=await api('/api/v1/collection-previews/validate',{method:'POST',body:JSON.stringify({...fields(),media_item_ids:preview.items.map(item=>item.id)})});
      if(!root.isConnected||version!==operation||requestSequence!==collectionRequestSequence||viewState('collections').draft?.id!==draft.id)return;
      updateDraft({preview:{...preview,can_save:checked.can_save,items:checked.items.map((item,index)=>({...preview.items[index],...item}))}});
      renderPreview();
    }catch(error){if(root.isConnected){input('commitCollection').disabled=true;input('builderStatus').textContent=`Could not validate this draft: ${error.message}`;}}
  }
}

// Settings view and form wiring.
async function showSettingsPage() {
  const epoch=renderEpoch;
  setHeader('Settings', 'Interface, limits, and connections');
  const [data, tagConfig] = await Promise.all([
    api('/api/v1/settings'), api('/api/v1/tag-rules'),
  ]);
  if(epoch!==renderEpoch)return;
  const prefs = libraryPrefs();
  const fontSize = savedFontSize();
  const defaultPaths = {media_path:'media', thumbnail_path:'thumbnails', import_staging_path:'import-staging', export_path:'collections'};
  const field = (name, label, options = {}) => `<div class="form-row"><label for="setting-${name}">${label}</label>${options.hint ? `<small class="field-hint">${options.hint}</small>` : ''}<div class="${options.pathPicker ? 'path-control' : ''}"><input id="setting-${name}" class="control" name="${name}" type="${options.type || 'text'}" value="${options.secret ? '' : esc(data[name] || '')}" placeholder="${options.secret && data[`${name}_configured`] ? 'Configured - leave blank to keep unchanged' : esc(options.placeholder || (defaultPaths[name] ? `Default: folder ${defaultPaths[name]} next to the application` : ''))}">${options.pathPicker ? `<button type="button" class="icon-btn choose-directory" data-target="setting-${name}" title="Choose folder"><i data-lucide="folder-open"></i></button>` : ''}</div></div>`;
  const provider = (name, label, description, fields, extra = '') => `<details class="settings-subsection"><summary><span><strong>${label}</strong><small>${description}</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-subsection-body">${fields.join('')}<div class="section-actions"><button type="button" class="btn test-source" data-provider="${name}"><i data-lucide="plug-zap"></i>Test</button>${extra}</div></div></details>`;
  workspace.innerHTML = `<div class="settings-page"><form id="settingsForm" class="settings-form">
    <details class="settings-section" open><summary><span class="section-icon"><i data-lucide="hard-drive"></i></span><span><strong>Storage</strong><small>Source files, exports, and service directories</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-section-body">
      ${field('media_path','Source media',{hint:'The folder where Jiffle stores accepted images and videos.',pathPicker:true})}
      ${field('export_path','Exported collections',{hint:'The folder for exported collections.',pathPicker:true})}
      <div class="settings-fields-2">${field('thumbnail_path','Thumbnails',{hint:'Cached previews for the media library.',pathPicker:true})}${field('import_staging_path','Temporary imports',{hint:'Working directory for incomplete imports.',pathPicker:true})}</div>
      <small class="field-hint settings-restart-note">New paths take full effect after restarting the application. Existing files are not moved automatically.</small>
    </div></details>
    <details class="settings-section" open><summary><span class="section-icon"><i data-lucide="monitor-cog"></i></span><span><strong>Interface</strong><small>Text size and library display</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-section-body">
      <label class="setting-line toggle-line"><span><strong>Open Library links in a new tab</strong><small>Keeps your current collection or editor open. Saved in this browser; on by default.</small></span><input id="openLibraryInNewTab" type="checkbox" ${prefs.openLibraryInNewTab?'checked':''}><span class="toggle" aria-hidden="true"></span></label>
      <div class="setting-line"><div><label for="searchDefaultMode">Default tag matching</label><small>Used when a tag has no explicit prefix. "Contains" finds <code>christmas_clothing</code> for <code>christmas</code>. Prefix <code>=</code> always means exact; <code>~</code> always means contains.</small></div><select id="searchDefaultMode" name="search_default_mode" class="control compact-control"><option value="contains" ${data.search_default_mode!=='exact'?'selected':''}>Contains (partial tag)</option><option value="exact" ${data.search_default_mode==='exact'?'selected':''}>Exact tag</option></select></div>
      <div class="setting-line"><div><label>Text size</label><small>Applies immediately and is saved in this browser.</small></div><div class="size-options">${allowedFontSizes.map(size => `<button type="button" class="size-option${size === fontSize ? ' active' : ''}" data-font-size="${size}">${size} px</button>`).join('')}</div></div>
      <div class="setting-line"><div><label for="libraryPageSize">Items per page</label><small>More items reduce paging but use more memory.</small></div><select id="libraryPageSize" class="control compact-control">${[20,40,60,100].map(size => `<option value="${size}" ${size === prefs.pageSize ? 'selected' : ''}>${size}</option>`).join('')}</select></div>
      <div class="setting-line"><div><label for="libraryCardSize">Card size</label><small>Controls grid density on large screens.</small></div><select id="libraryCardSize" class="control compact-control"><option value="small" ${prefs.cardSize==='small'?'selected':''}>Compact</option><option value="medium" ${prefs.cardSize==='medium'?'selected':''}>Medium</option><option value="large" ${prefs.cardSize==='large'?'selected':''}>Large</option></select></div>
      <label class="setting-line toggle-line"><span><strong>Labels below images</strong><small>Author, source, and resolution are already available in the side panel.</small></span><input id="showCardInfo" type="checkbox" ${prefs.showCardInfo?'checked':''}><span class="toggle" aria-hidden="true"></span></label>
    </div></details>
    <details class="settings-section" open><summary><span class="section-icon"><i data-lucide="sliders-horizontal"></i></span><span><strong>Import and limits</strong><small>Deleted media, collection, and export rules</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-section-body"><label class="setting-line toggle-line"><span><strong>Never re-import deleted media</strong><small>When enabled, a deleted file is blocked immediately. When disabled, it is sent to Review for confirmation.</small></span><input name="block_previously_deleted" type="checkbox" ${data.block_previously_deleted?'checked':''}><span class="toggle" aria-hidden="true"></span></label><label class="setting-line toggle-line"><span><strong>Check crop before using new images in collections</strong><small>Checks newly accepted static images locally. A needed crop or failed check blocks automatic selection, manual additions and export until reviewed in Editor. Existing unchecked images are not scanned automatically. Off by default.</small></span><input name="crop_review_enabled" type="checkbox" ${data.crop_review_enabled?'checked':''}><span class="toggle" aria-hidden="true"></span></label><label class="setting-line toggle-line"><span><strong>Review videos and animations for trimming</strong><small>When enabled, imported videos and animated images wait in the Editor queue until you approve or split them. Off by default.</small></span><input name="trim_review_enabled" type="checkbox" ${data.trim_review_enabled?'checked':''}><span class="toggle" aria-hidden="true"></span></label><label class="setting-line toggle-line"><span><strong>Block exporting unreviewed clips</strong><small>When enabled, videos and animations that still wait for trim review are left out of automatic collection selection and cannot be exported until you confirm or split them.</small></span><input name="trim_block_unreviewed_export" type="checkbox" ${data.trim_block_unreviewed_export?'checked':''}><span class="toggle" aria-hidden="true"></span></label><div class="settings-fields-2">${field('max_items_per_author','Items per author',{type:'number',hint:'Maximum items by one author in a collection.'})}<div class="form-row"><label>Maximum image file, MB</label><small class="field-hint">Per exported image.</small><input class="control" name="max_image_export_size_mb" type="number" min="1" value="${Math.max(1,Math.round(data.max_image_export_size_bytes/1048576))}"></div><div class="form-row"><label>Maximum video file, MB</label><small class="field-hint">Per exported video.</small><input class="control" name="max_video_export_size_mb" type="number" min="1" value="${Math.max(1,Math.round(data.max_video_export_size_bytes/1048576))}"></div></div><div class="form-row"><label for="setting-collection_export_mode">Export destination</label><small class="field-hint">What the Export button delivers: a ZIP download in the browser, a folder on the server, or both.</small><select class="control" id="setting-collection_export_mode" name="collection_export_mode"><option value="download" ${data.collection_export_mode==='download'?'selected':''}>Browser download (ZIP)</option><option value="folder" ${data.collection_export_mode==='folder'?'selected':''}>Server folder</option><option value="both" ${data.collection_export_mode==='both'?'selected':''}>Folder and download</option></select></div><div class="form-row"><label>Export format conversions</label><small class="field-hint">Files are converted only in exported collections; library originals stay unchanged.</small><div id="exportFormatRules" class="format-rules"></div><button id="addExportFormatRule" class="btn" type="button"><i data-lucide="plus"></i>Add conversion</button></div></div></details>
    <details class="settings-section"><summary><span class="section-icon"><i data-lucide="waypoints"></i></span><span><strong>Sources</strong><small>Booru and FurAffinity credentials</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-section-body settings-sources">
      ${provider('danbooru','Danbooru','Login and API key',[field('danbooru_login','Login'),field('danbooru_api_key','API key',{type:'password',secret:true})])}
      ${provider('e621','e621 / e926','Username and API key',[field('e621_login','Username'),field('e621_api_key','API key',{type:'password',secret:true})])}
      ${provider('gelbooru','Gelbooru','User ID and API key',[field('gelbooru_user_id','User ID',{hint:'Paste the whole account line if it is easier: &amp;api_key=...&amp;user_id=... Jiffle splits it into both fields.'}),field('gelbooru_api_key','API key',{type:'password',secret:true})])}
      ${provider('rule34','Rule34.xxx','User ID and API key (required)',[field('rule34_user_id','User ID',{hint:'Paste the whole account line if it is easier: &amp;api_key=...&amp;user_id=... Jiffle splits it into both fields.'}),field('rule34_api_key','API key',{type:'password',secret:true})],'<a class="btn" href="https://rule34.xxx/index.php?page=account&s=options" target="_blank" rel="noopener"><i data-lucide="external-link"></i>Open account options</a>')}
      ${provider('furaffinity','FurAffinity','Cookie a and b from an active session',[field('furaffinity_cookie_a','Cookie a',{type:'password',secret:true}),field('furaffinity_cookie_b','Cookie b',{type:'password',secret:true})],'<a class="btn" href="https://www.furaffinity.net/login/" target="_blank" rel="noopener"><i data-lucide="external-link"></i>Open login</a>')}
      ${provider('saucenao','SauceNAO','API key for reverse image search',[field('saucenao_api_key','API key',{type:'password',secret:true})],'<a class="btn" href="https://saucenao.com/user.php?page=search-api" target="_blank" rel="noopener"><i data-lucide="external-link"></i>Open API page</a>')}
      <div class="section-actions"><button id="backfillImplicitTags" type="button" class="btn"><i data-lucide="tags"></i>Fill implicit tags</button><small class="field-hint">Re-reads each media's source page and adds the furry tag when the original post is from e621/e926 or FurAffinity.</small></div>
    </div></details>
    <details class="settings-section"><summary><span class="section-icon"><i data-lucide="eraser"></i></span><span><strong>Background removal</strong><small>Automatic subject isolation and model access</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-section-body">
      <div class="form-row"><label for="setting-background_model">Removal model</label><small class="field-hint">Automatic (recommended) uses BiRefNet-HR on a GPU and the faster BiRefNet model on CPU. RMBG-2.0 remains available for compatibility.</small><select class="control" id="setting-background_model" name="background_model"><option value="auto" ${data.background_model==='auto' || !data.background_model?'selected':''}>Automatic (recommended)</option><option value="birefnet_hr" ${data.background_model==='birefnet_hr'?'selected':''}>BiRefNet-HR (quality)</option><option value="birefnet" ${data.background_model==='birefnet'?'selected':''}>BiRefNet (faster)</option><option value="rmbg" ${data.background_model==='rmbg'?'selected':''}>RMBG-2.0 (compatibility)</option></select></div>
      <div class="form-row"><label for="setting-background_device">Processing device</label><small class="field-hint">Automatic uses the NVIDIA GPU when CUDA is available, otherwise the processor. GPU mode reports an error when CUDA is unavailable.</small><select class="control" id="setting-background_device" name="background_device"><option value="auto" ${data.background_device==='auto' || !data.background_device?'selected':''}>Automatic (recommended)</option><option value="cuda" ${data.background_device==='cuda'?'selected':''}>GPU (CUDA)</option><option value="cpu" ${data.background_device==='cpu'?'selected':''}>Processor (CPU)</option></select></div>
      ${field('huggingface_token','Hugging Face token',{type:'password',secret:true,hint:'Optional for the public BiRefNet model. Required only when using gated RMBG-2.0 weights.'})}
      <small id="huggingFaceStatus" class="field-hint" aria-live="polite">${data.huggingface_token_configured?'A token is saved.':'Automatic mode can start without a token.'}</small>
      <div class="section-actions"><button id="testHuggingFace" type="button" class="btn" ${data.huggingface_token_configured || data.background_model!=='rmbg'?'':'disabled title="Save a token before testing RMBG-2.0 access"'}><i data-lucide="plug-zap"></i>Test access</button><a class="btn" href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener"><i data-lucide="external-link"></i>Manage tokens</a></div>
    </div></details>
    <details class="settings-section" open><summary><span class="section-icon"><i data-lucide="crop"></i></span><span><strong>Crop analysis</strong><small>Local detector thresholds and selected-image analysis mode</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-section-body"><div class="settings-fields-2"><div class="form-row"><label>Detector preset</label><select class="control" name="crop_background_tolerance"><option value="14" ${data.crop_background_tolerance===14?'selected':''}>Cautious</option><option value="20" ${data.crop_background_tolerance===20?'selected':''}>Normal</option><option value="28" ${data.crop_background_tolerance===28?'selected':''}>Sensitive</option></select></div><div class="form-row"><label>Selected image analysis</label><select class="control" name="crop_selected_analysis"><option value="local" ${data.crop_selected_analysis==='local'?'selected':''}>Local</option><option value="vision" ${data.crop_selected_analysis==='vision'?'selected':''}>Vision model</option></select></div><div class="form-row"><label>Minimum removable area, %</label><input class="control" name="crop_min_area_percent" type="number" min="1" max="50" step="1" value="${data.crop_min_area_percent}"></div><div class="form-row"><label>Content padding, %</label><input class="control" name="crop_padding_percent" type="number" min="0" max="10" step=".5" value="${data.crop_padding_percent}"></div></div></div></details>
    <details class="settings-section"><summary><span class="section-icon"><i data-lucide="scan-line"></i></span><span><strong>Crop vision model</strong><small>Optional single-image analysis through a local or remote vision model</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-section-body"><div class="settings-fields-2"><div class="form-row"><label>Format API</label><select class="control" name="crop_vision_format"><option value="openai" ${data.crop_vision_format==='openai'?'selected':''}>OpenAI-compatible</option><option value="gemini" ${data.crop_vision_format==='gemini'?'selected':''}>Gemini</option></select></div>${field('crop_vision_url','API URL',{placeholder:'http://127.0.0.1:1234/v1/chat/completions'})}${field('crop_vision_model','Model')}${field('crop_vision_key','API key',{type:'password',secret:true})}</div><small class="field-hint">The full original is sent only when you explicitly run Vision analysis for one image.</small></div></details>
    <details class="settings-section"><summary><span class="section-icon"><i data-lucide="tags"></i></span><span><strong>Tag rules</strong><small>Preferred tags, blocked tags, and aliases</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-section-body"><div class="settings-fields-2"><div class="form-row"><label>Preferred tags</label><small class="field-hint">One tag per line.</small><textarea class="control tag-rule-editor" name="preferred_tags">${esc(tagConfig.preferred.join('\n'))}</textarea></div><div class="form-row"><label>Blocked tags</label><small class="field-hint">Excluded when importing source tags.</small><textarea class="control tag-rule-editor" name="blocked_tags">${esc(tagConfig.blocked.join('\n'))}</textarea></div></div><div class="form-row"><label>Aliases</label><small class="field-hint">Format: canonical_tag = alias_1, alias_2</small><textarea class="control tag-rule-editor" name="tag_aliases">${esc(Object.entries(tagConfig.aliases).map(([canonical,aliases]) => `${canonical} = ${aliases.join(', ')}`).join('\n'))}</textarea></div></div></details>
    <div class="settings-savebar"><span id="settingsState">Interface changes are saved immediately</span><button class="btn primary"><i data-lucide="save"></i>Save settings</button></div>
  </form></div>`;

  const openSections=viewState('settings').openSections;
  if(Array.isArray(openSections))document.querySelectorAll('.settings-section').forEach((node,index)=>node.open=openSections.includes(index));
  document.querySelectorAll('.settings-section').forEach(node=>node.ontoggle=()=>saveViewState('settings',{openSections:[...document.querySelectorAll('.settings-section')].map((section,index)=>section.open?index:null).filter(index=>index!==null)}));

  document.querySelectorAll('[data-font-size]').forEach(node => node.onclick = () => {
    applyFontSize(node.dataset.fontSize);
    document.querySelectorAll('[data-font-size]').forEach(option => option.classList.toggle('active', option === node));
  });
  document.querySelector('#libraryPageSize').onchange = event => saveLibraryPrefs({pageSize:Number(event.target.value)});
  document.querySelector('#libraryCardSize').onchange = event => { saveLibraryPrefs({cardSize:event.target.value}); applyLibraryPrefs(); };
  document.querySelector('#showCardInfo').onchange = event => { saveLibraryPrefs({showCardInfo:event.target.checked}); applyLibraryPrefs(); };
  document.querySelectorAll('.choose-directory').forEach(button => button.onclick = async () => {
    const input = document.getElementById(button.dataset.target);
    try {
      const result = await api('/api/v1/settings/choose-directory',{method:'POST',body:JSON.stringify({initial_path:input.value})});
      if (result.path) {
        const suffixes = {
          'setting-thumbnail_path': 'thumbnails',
          'setting-import_staging_path': 'import-staging',
          'setting-export_path': 'collections',
        };
        const suffix = suffixes[input.id];
        const selected = result.path.replace(/[\\/]$/, '');
        input.value = suffix && selected.split(/[\\/]/).pop().toLowerCase() !== suffix
          ? `${selected}/${suffix}`
          : selected;
      }
    } catch(error) { toast(error.message,true); }
  });
  const sourceFormats=['gif','webm','mp4','jpg','jpeg','png','webp'];
  const rulesNode=document.querySelector('#exportFormatRules');
  const targetsFor=source=>['gif','webm','mp4'].includes(source)?['mp4']:['jpg','png','webp'];
  const addRule=(source='gif',target='mp4')=>{const row=document.createElement('div');row.className='format-rule';row.innerHTML=`<select class="control rule-source">${sourceFormats.map(value=>`<option value="${value}" ${value===source?'selected':''}>.${value}</option>`).join('')}</select><i data-lucide="arrow-right"></i><select class="control rule-target"></select><button class="icon-btn danger" type="button" title="Remove conversion"><i data-lucide="trash-2"></i></button>`;const sourceNode=row.querySelector('.rule-source');const targetNode=row.querySelector('.rule-target');const renderTargets=selected=>{const targets=targetsFor(sourceNode.value);targetNode.innerHTML=targets.map(value=>`<option value="${value}" ${value===selected?'selected':''}>.${value}</option>`).join('');};renderTargets(target);sourceNode.onchange=()=>renderTargets();row.querySelector('button').onclick=()=>row.remove();rulesNode.append(row);icons();};
  Object.entries(data.export_format_rules||{}).forEach(([source,target])=>addRule(source,target));
  document.querySelector('#addExportFormatRule').onclick=()=>addRule();
  // A saved account with only one half of a credential pair silently disables
  // the features that need both, so saving warns instead of staying quiet.
  const incompleteCredentialWarning = form => {
    const has = (name, saved) => Boolean(String(form.get(name) || '').trim()) || Boolean(saved);
    const pairs = [
      ['Danbooru', has('danbooru_login', data.danbooru_login), has('danbooru_api_key', data.danbooru_api_key_configured)],
      ['e621', has('e621_login', data.e621_login), has('e621_api_key', data.e621_api_key_configured)],
      ['Gelbooru', has('gelbooru_user_id', data.gelbooru_user_id), has('gelbooru_api_key', data.gelbooru_api_key_configured)],
      ['Rule34', has('rule34_user_id', data.rule34_user_id), has('rule34_api_key', data.rule34_api_key_configured)],
      ['FurAffinity', has('furaffinity_cookie_a', data.furaffinity_cookie_a_configured), has('furaffinity_cookie_b', data.furaffinity_cookie_b_configured)],
    ];
    return pairs.filter(([, first, second]) => first !== second).map(([label]) => label).join(', ');
  };
  document.querySelector('#openLibraryInNewTab').onchange = event => saveLibraryPrefs({openLibraryInNewTab:event.target.checked});
  document.querySelector('#searchDefaultMode').onchange = async event => {
    const mode = event.target.value === 'exact' ? 'exact' : 'contains';
    try {
      const updated = await api('/api/v1/settings',{method:'PATCH',body:JSON.stringify({search_default_mode:mode})});
      data.search_default_mode = updated.search_default_mode;
      serverSearchDefaultMode = updated.search_default_mode === 'exact' ? 'exact' : 'contains';
      toast('Search default saved');
    } catch (error) { toast(error.message,true); }
  };
  document.querySelector('#settingsForm').onsubmit = async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const export_format_rules={};document.querySelectorAll('.format-rule').forEach(row=>export_format_rules[row.querySelector('.rule-source').value]=row.querySelector('.rule-target').value);
    const payload = {media_path:form.get('media_path'),export_path:form.get('export_path'),thumbnail_path:form.get('thumbnail_path'),import_staging_path:form.get('import_staging_path'),max_items_per_author:Number(form.get('max_items_per_author')),max_image_export_size_bytes:Number(form.get('max_image_export_size_mb'))*1048576,max_video_export_size_bytes:Number(form.get('max_video_export_size_mb'))*1048576,export_format_rules,collection_export_mode:form.get('collection_export_mode'),search_default_mode:form.get('search_default_mode')||'contains',block_previously_deleted:form.has('block_previously_deleted'),crop_review_enabled:form.has('crop_review_enabled'),trim_review_enabled:form.has('trim_review_enabled'),trim_block_unreviewed_export:form.has('trim_block_unreviewed_export'),crop_vision_format:form.get('crop_vision_format'),crop_vision_url:form.get('crop_vision_url')||null,crop_vision_model:form.get('crop_vision_model')||null,crop_min_area_percent:Number(form.get('crop_min_area_percent')),crop_padding_percent:Number(form.get('crop_padding_percent')),crop_background_tolerance:Number(form.get('crop_background_tolerance')),crop_selected_analysis:form.get('crop_selected_analysis'),background_model:form.get('background_model')||'auto',background_device:form.get('background_device')||'auto'};
    ['huggingface_token','crop_vision_key','danbooru_login','danbooru_api_key','e621_login','e621_api_key','gelbooru_user_id','gelbooru_api_key','rule34_user_id','rule34_api_key','furaffinity_cookie_a','furaffinity_cookie_b','saucenao_api_key'].forEach(key => { if (form.get(key)) payload[key]=form.get(key); });
    const lines = name => String(form.get(name) || '').split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    const aliases = {};
    for (const line of lines('tag_aliases')) {
      const [canonical, rawAliases] = line.split('=', 2);
      if (canonical?.trim() && rawAliases != null) aliases[canonical.trim()] = rawAliases.split(',').map(value => value.trim()).filter(Boolean);
    }
     try { await Promise.all([api('/api/v1/settings',{method:'PATCH',body:JSON.stringify(payload)}),api('/api/v1/tag-rules',{method:'PUT',body:JSON.stringify({preferred:lines('preferred_tags'),blocked:lines('blocked_tags'),aliases})})]); data.background_model=payload.background_model; data.background_device=payload.background_device; if(payload.huggingface_token){data.huggingface_token_configured=true;document.querySelector('#huggingFaceStatus').textContent='A token is saved.';} updateHuggingFaceTestButton(); const accountWarning=incompleteCredentialWarning(form); toast(accountWarning?`Settings saved — incomplete account: ${accountWarning}`:'Settings saved', accountWarning?'warn':false); document.querySelector('#settingsState').textContent='Settings saved'; }
    catch(error) { toast(error.message,true); }
  };
  const huggingFaceInput=document.querySelector('#setting-huggingface_token');
  const huggingFaceTestButton=document.querySelector('#testHuggingFace');
   const backgroundModelSelect=document.querySelector('#setting-background_model');
   const updateHuggingFaceTestButton=()=>{const tokenAvailable=data.huggingface_token_configured||Boolean(huggingFaceInput.value.trim());const tokenRequired=backgroundModelSelect.value==='rmbg';huggingFaceTestButton.disabled=tokenRequired&&!tokenAvailable;if(huggingFaceTestButton.disabled)huggingFaceTestButton.title='Save a token before testing RMBG-2.0 access';else huggingFaceTestButton.removeAttribute('title');};
   huggingFaceInput.oninput=updateHuggingFaceTestButton;
   backgroundModelSelect.onchange=updateHuggingFaceTestButton;
   updateHuggingFaceTestButton();
  document.querySelector('#testHuggingFace').onclick = async event => {
    const button=event.currentTarget,status=document.querySelector('#huggingFaceStatus'),token=huggingFaceInput.value.trim();button.disabled=true;status.className='field-hint';status.textContent='Checking token...';
    try { const result=await api('/api/v1/settings/huggingface/test',{method:'POST',body:JSON.stringify(token?{token}:{})});status.classList.add('good');status.textContent=result.account?`Access confirmed for ${result.account}.`:'Access confirmed.';toast('Hugging Face access confirmed'); }
    catch(error) { status.classList.add('error');status.textContent=`Access denied: ${error.message}`;toast(error.message,true); }
    finally { updateHuggingFaceTestButton(); }
  };
  document.querySelectorAll('.test-source').forEach(node => node.onclick = async () => {
    try {
      const result = await api(`/api/v1/settings/source-providers/${node.dataset.provider}/test`,{method:'POST'});
      // A metadata check can pass while the account needed for the
      // authenticated reverse search is still missing.
      const note = result.reverse_search === 'needs_credentials'
        ? ` — reverse search off: ${(result.missing_credentials || ['credentials']).join(' + ')} missing`
        : result.reverse_search === 'not_supported' ? ' — this source has no reverse-image search' : '';
      toast(`Connection successful${note}`, note ? 'warn' : false);
    } catch(error) { toast(error.message,true); }
  });
  const implicitTagsButton = document.querySelector('#backfillImplicitTags');
  if (implicitTagsButton) implicitTagsButton.onclick = async () => {
    implicitTagsButton.disabled = true;
    try {
      const job = await runJob(() => api('/api/v1/implicit-tag-jobs',{method:'POST'}));
      const result = job.result || {};
      const failed = Array.isArray(result.errors) ? result.errors.length : 0;
      toast(`Implicit tags: added to ${Number(result.tagged||0)} of ${Number(result.checked||0)} checked${Number(result.unchanged||0) ? `, ${Number(result.unchanged||0)} unchanged` : ''}${failed ? `, ${failed} unavailable` : ''}`);
    } catch(error) { toast(error.message,true); }
    finally { implicitTagsButton.disabled = false; }
  };
  icons(); restoreScrollState('settings');
}

// Application bootstrap, navigation, counters, and keyboard shortcuts.
function paintEditorCounts() {
  for(const [name,label] of [['crop','Crop'],['background','Background'],['trim','Videos & animations']]){
    document.querySelectorAll(`[data-editor-count="${name}"]`).forEach(node=>node.textContent=String(editorCounts[name]||0));
    const shortcut=document.querySelector(`[data-editor-shortcut="${name}"]`);
    if(shortcut){shortcut.hidden=!editorCounts[name];shortcut.title=`${label}: ${editorCounts[name]||0}`;shortcut.setAttribute('aria-label',shortcut.title);}
  }
}
async function refreshCounts(){
  try{
    const state=viewState('editor');
    const [reviews,counts]=await Promise.all([api('/api/v1/review-items?limit=1'),api(`/api/v1/editor-counts?background_tolerance=${state.backgroundTolerance||24}&background_minimum_area=${state.backgroundMinimumArea||25}`)]);
    document.querySelector('#reviewCount').textContent=reviews.page.total||'';
    const duplicatesCount=document.querySelector('#duplicatesCount');
    if(duplicatesCount)duplicatesCount.textContent=counts.duplicates||'';
    editorCounts=counts;paintEditorCounts();
  }catch{}
}
function formatBytes(value){if(value==null)return 'unknown size';const units=['B','KB','MB','GB'];let size=value,index=0;while(size>=1024&&index<3){size/=1024;index++;}return `${size.toFixed(index?1:0)} ${units[index]}`;}

const views={library:showLibrary,import:showImport,review:showReview,duplicates:showDuplicates,editor:showEditor,collections:showCollections,settings:showSettingsPage};
async function navigate(destination, options={}) {
  const route=parseRoute(destination), view=route.view;
  closeActiveLightbox?.();
  cleanupEditorModalKey();
  cleanupImportPaste();
  saveScrollState();
  const epoch=++renderEpoch;
  currentView=view;
  if(view==='library'&&route.id){
    selectedMedia=null;librarySearch=`id:${route.id}`;libraryOffset=0;
    saveViewState('library',{search:librarySearch,offset:0,mediaType:'',selectedMediaId:route.id,scrollTop:0,galleryScrollTop:0});
  } else if(view==='library'&&(route.params.has('q')||route.params.has('shelf'))){
    const qParam=(route.params.get('q')||'').trim();
    const shelfParam=(route.params.get('shelf')||'').trim().replace(/\s+/g,'_');
    selectedMedia=null;librarySearch=qParam||(shelfParam?`shelf:${shelfParam}`:'');libraryOffset=0;
    saveViewState('library',{search:librarySearch,offset:0,mediaType:'',selectedMediaId:null,scrollTop:0,galleryScrollTop:0});
  }
  if(view==='collections'){
    if(route.id)saveViewState('collections',{screen:'detail',collectionId:route.id,scrollTop:0});
    else if(['list','builder'].includes(route.params.get('screen')))saveViewState('collections',{screen:route.params.get('screen')});
    else saveViewState('collections',{screen:'list',collectionId:null});
  }
  if(view==='editor'){
    const tab=route.params.get('tab'),tool=route.params.get('tool');
    if(['crop','background','trim'].includes(tab))saveViewState('editor',{tab,targetMediaId:null,analysisId:null,trimTarget:false,trimMediaId:null,cropStatus:tab==='crop'?'needs_attention':viewState('editor').cropStatus});
    if(route.mediaId)saveViewState('editor',{targetMediaId:route.mediaId,analysisId:null,requestedTool:['crop','background','trim'].includes(tool)?tool:null});
  }
  if(view==='review')reviewOffset=Math.max(0,Number(viewState('review').offset)||0);
  const hash=`#${String(destination||view).replace(/^#/, '')}`;
  if(options.history!==false&&location.hash!==hash)history[options.replace?'replaceState':'pushState'](null,'',hash);
  document.querySelectorAll('.nav-item').forEach(node=>node.classList.toggle('active',node.dataset.view===view));
  workspace.innerHTML='<div class="empty">Loading...</div>';
  try{await views[view]();if(epoch===renderEpoch)restoreScrollState(view);}
  catch(error){if(epoch===renderEpoch){workspace.innerHTML='<div class="empty">Could not load this section</div>';toast(error.message,true);}}
  if(epoch===renderEpoch)icons();
}
document.querySelectorAll('.nav-item').forEach(node=>node.onclick=()=>navigate(node.dataset.view));
document.querySelectorAll('[data-editor-shortcut]').forEach(node=>node.onclick=()=>navigate(`editor?tab=${node.dataset.editorShortcut}`));
window.addEventListener('hashchange',()=>navigate(location.hash||'library',{history:false}));
window.addEventListener('keydown', event => {
  if (currentView !== 'library' || !selectedMedia) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (document.querySelector('.media-lightbox')) return;
  const activeTag = document.activeElement?.tagName;
  if (['INPUT', 'TEXTAREA', 'SELECT', 'VIDEO'].includes(activeTag) || document.activeElement?.isContentEditable) return;
  const cards = [...document.querySelectorAll('#gallery .media-card[data-id]')];
  if (!cards.length) return;
  const currentIndex = cards.findIndex(card => Number(card.dataset.id) === Number(selectedMedia.id));
  if (currentIndex < 0) return;
  const nextIndex = currentIndex + (event.key === 'ArrowRight' ? 1 : -1);
  if (nextIndex < 0 || nextIndex >= cards.length) return;
  event.preventDefault();
  const nextCard = cards[nextIndex];
  nextCard.scrollIntoView?.({block: 'nearest'});
  inspectMedia(Number(nextCard.dataset.id));
});
window.addEventListener('beforeunload',saveScrollState);
window.addEventListener('pagehide',saveScrollState);
window.addEventListener('focus',()=>{refreshCounts();});
navigate(location.hash||'library',{history:false});refreshCounts();restoreCropScanMonitor();restoreBackgroundScanMonitor();restoreSetImportMonitor();icons();
