// Shared DOM references, mutable cross-view state, and view-state persistence.
import {editorDraftKey, imageDraftFields, pickImageDraft} from '../ui_state.js';

export const appState = {
  workspace: document.querySelector('#workspace'),
  title: document.querySelector('#viewTitle'),
  meta: document.querySelector('#viewMeta'),
  actions: document.querySelector('#headerActions'),
  statusText: document.querySelector('#statusText'),
  jobStatus: document.querySelector('#jobStatus'),
  currentView: 'library',
  renderEpoch: 0,
  editorCounts: {crop: 0, background: 0, trim: 0},
  collectionDraftRequests: new Map(),
  collectionRequestSequence: 0,
  exportingCollections: new Set(),
  exportedCollections: new Set(),
  libraryOffset: 0,
  reviewOffset: 0,
  reviewSearching: false,
  reviewSelection: new Set(),
  reviewSearchQueue: [],
  reviewSearchActive: new Set(),
  reviewAccepting: new Set(),
  reviewSearchApiWarned: false,
  reviewLocalSearches: new Map(),
  selectedMedia: null,
  includeTag: '',
  excludeTag: '',
  librarySearch: '',
  serverSearchDefaultMode: 'contains',
  reloadLibrary: null,
  shelvesCatalog: [],
  shelfPalette: ['#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#6366f1', '#84cc16', '#f97316'],
  monitoredCropJob: null,
  monitoredBackgroundJob: null,
  monitoredSetJob: null,
  reloadBackgroundCandidates: null,
  closeActiveLightbox: null,
  cleanupEditorModalKey: () => {},
  cleanupImportPaste: () => {},
  syncLibraryShelfSelects: null,
  tagSuggestToken: 0,
  inspectSeq: 0,
  uiState: {},
  navigate: null,
  refreshCounts: null,
  formatBytes: null,
  paintEditorCounts: null,
};

const UI_STATE_KEY = 'jiffle-session-state-v1';
appState.uiState = (() => {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(UI_STATE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
})();

export function viewState(view) {
  const value = appState.uiState[view];
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function saveViewState(view, changes) {
  const next = {...viewState(view), ...changes};
  if (view === 'editor' && next.editingMediaId && Number(next.editingMediaId) === Number(next.targetMediaId) && next.editingRevisionId && imageDraftFields.some(key => key in changes)) {
    const key = editorDraftKey(next.editingMediaId, next.editingRevisionId);
    next.imageDrafts = {...next.imageDrafts, [key]: pickImageDraft(next)};
  }
  appState.uiState = {...appState.uiState, [view]: next};
  try { sessionStorage.setItem(UI_STATE_KEY, JSON.stringify(appState.uiState)); } catch {}
}

export function saveScrollState() {
  if (!appState.currentView) return;
  const changes = {scrollTop: appState.workspace.scrollTop};
  if (appState.currentView === 'library') changes.galleryScrollTop = document.querySelector('#gallery')?.scrollTop || 0;
  saveViewState(appState.currentView, changes);
}

export function restoreScrollState(view) {
  requestAnimationFrame(() => {
    appState.workspace.scrollTop = Number(viewState(view).scrollTop || 0);
    if (view === 'library') {
      const gallery = document.querySelector('#gallery');
      if (gallery) gallery.scrollTop = Number(viewState(view).galleryScrollTop || 0);
    }
  });
}
