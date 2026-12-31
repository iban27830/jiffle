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

