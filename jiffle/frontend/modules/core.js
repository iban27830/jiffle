import {api, waitForJob as pollJob} from '../api.js';
import {editorDraftKey, restoreImageDraft} from '../ui_state.js';
import {toast} from './diagnostics.js';
import {esc, libraryPrefs} from './preferences.js';
import {appState, saveScrollState, saveViewState, viewState} from './state.js';

export const waitForJob = (idOrUrl, onProgress) => pollJob(
  typeof idOrUrl === 'number' || /^\d+$/.test(String(idOrUrl)) ? `/api/v1/jobs/${idOrUrl}` : idOrUrl,
  onProgress,
);

export const shelfToken = shelfOrName => String(shelfOrName?.token || shelfOrName?.name || shelfOrName || '').trim().replace(/\s+/g, '_');
export const nextDefaultShelfColor = () => appState.shelfPalette[appState.shelvesCatalog.length % appState.shelfPalette.length] || '#0ea5e9';
export async function loadShelvesCatalog() {
  try {
    const res = await api('/api/v1/shelves');
    if (Array.isArray(res?.items)) appState.shelvesCatalog = res.items;
    if (Array.isArray(res?.palette) && res.palette.length) appState.shelfPalette = res.palette;
  } catch {}
  return appState.shelvesCatalog;
}
export function shelfDotsHtml(shelves) {
  const list = Array.isArray(shelves) ? shelves.filter(s => s && s.name) : [];
  if (!list.length) return '';
  return `<span class="shelf-dots">${list.map(s => `<span class="shelf-dot" style="--shelf-color:${esc(s.color)}" title="${esc('Shelf: ' + s.name)}"></span>`).join('')}</span>`;
}
export function openShelfInLibrary(tokenOrShelf) {
  const token = shelfToken(tokenOrShelf);
  if (!token) return;
  const query = `shelf:${token}`;
  const href = `#library?q=${encodeURIComponent(query)}`;
  if (libraryPrefs().openLibraryInNewTab) {
    window.open(href, '_blank', 'noopener');
  } else {
    appState.selectedMedia = null;
    appState.librarySearch = query;
    appState.libraryOffset = 0;
    saveViewState('library', {search: appState.librarySearch, offset: 0, mediaType: '', selectedMediaId: null, scrollTop: 0, galleryScrollTop: 0});
    appState.navigate(`library?q=${encodeURIComponent(query)}`);
  }
}

export function activateImageDraft(mediaId, revisionId, tool) {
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
export function libraryTarget() { return libraryPrefs().openLibraryInNewTab ? '_blank' : '_self'; }
export function libraryLinkClick(event) {
  // Leave default anchor behavior intact, including middle/Ctrl/Cmd-click.
  event.currentTarget.target = libraryTarget();
  saveScrollState();
}
export function openEditorForMedia(media, tool = null) {
  const trim = media.type === 'video' || Boolean(media.is_animated);
  const requested = tool || (trim ? 'trim' : '');
  saveViewState('editor', {targetMediaId: Number(media.id), analysisId: null, trimTarget: trim,
    trimMediaId: null, requestedTool: requested, fromQueue: false});
  appState.navigate(`editor?media=${media.id}${requested ? `&tool=${requested}` : ''}`);
}
