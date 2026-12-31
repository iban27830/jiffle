// Application bootstrap, navigation, counters, and keyboard shortcuts.
import {api} from '../api.js';
import {parseRoute} from '../ui_state.js';
import {showCollections} from './collections.js';
import {toast} from './diagnostics.js';
import {showDuplicates} from './duplicates.js';
import {showEditor} from './editor.js';
import {showImport} from './import-view.js';
import {inspectMedia} from './inspector.js';
import {restoreBackgroundScanMonitor, restoreCropScanMonitor, restoreSetImportMonitor} from './jobs.js';
import {showLibrary} from './library.js';
import {icons} from './preferences.js';
import {showReview} from './review.js';
import {showSettingsPage} from './settings.js';
import {appState, restoreScrollState, saveScrollState, saveViewState, viewState} from './state.js';

// Application bootstrap, navigation, counters, and keyboard shortcuts.
export function paintEditorCounts() {
  for(const [name,label] of [['crop','Crop'],['background','Background'],['trim','Videos & animations']]){
    document.querySelectorAll(`[data-editor-count="${name}"]`).forEach(node=>node.textContent=String(appState.editorCounts[name]||0));
    const shortcut=document.querySelector(`[data-editor-shortcut="${name}"]`);
    if(shortcut){shortcut.hidden=!appState.editorCounts[name];shortcut.title=`${label}: ${appState.editorCounts[name]||0}`;shortcut.setAttribute('aria-label',shortcut.title);}
  }
}
export async function refreshCounts(){
  try{
    const editorState=viewState('editor');
    const [reviews,counts]=await Promise.all([api('/api/v1/review-items?limit=1'),api(`/api/v1/editor-counts?background_tolerance=${editorState.backgroundTolerance||24}&background_minimum_area=${editorState.backgroundMinimumArea||25}`)]);
    document.querySelector('#reviewCount').textContent=reviews.page.total||'';
    const duplicatesCount=document.querySelector('#duplicatesCount');
    if(duplicatesCount)duplicatesCount.textContent=counts.duplicates||'';
    appState.editorCounts=counts;paintEditorCounts();
  }catch{}
}
export function formatBytes(value){if(value==null)return 'unknown size';const units=['B','KB','MB','GB'];let size=value,index=0;while(size>=1024&&index<3){size/=1024;index++;}return `${size.toFixed(index?1:0)} ${units[index]}`;}

export const views={library:showLibrary,import:showImport,review:showReview,duplicates:showDuplicates,editor:showEditor,collections:showCollections,settings:showSettingsPage};
export async function navigate(destination, options={}) {
  const route=parseRoute(destination), view=route.view;
  appState.closeActiveLightbox?.();
  appState.cleanupEditorModalKey();
  appState.cleanupImportPaste();
  saveScrollState();
  const epoch=++appState.renderEpoch;
  appState.currentView=view;
  if(view==='library'&&route.id){
    appState.selectedMedia=null;appState.librarySearch=`id:${route.id}`;appState.libraryOffset=0;
    saveViewState('library',{search:appState.librarySearch,offset:0,mediaType:'',selectedMediaId:route.id,scrollTop:0,galleryScrollTop:0});
  } else if(view==='library'&&(route.params.has('q')||route.params.has('shelf'))){
    const qParam=(route.params.get('q')||'').trim();
    const shelfParam=(route.params.get('shelf')||'').trim().replace(/\s+/g,'_');
    appState.selectedMedia=null;appState.librarySearch=qParam||(shelfParam?`shelf:${shelfParam}`:'');appState.libraryOffset=0;
    saveViewState('library',{search:appState.librarySearch,offset:0,mediaType:'',selectedMediaId:null,scrollTop:0,galleryScrollTop:0});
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
  if(view==='review')appState.reviewOffset=Math.max(0,Number(viewState('review').offset)||0);
  const hash=`#${String(destination||view).replace(/^#/, '')}`;
  if(options.history!==false&&location.hash!==hash)history[options.replace?'replaceState':'pushState'](null,'',hash);
  document.querySelectorAll('.nav-item').forEach(node=>node.classList.toggle('active',node.dataset.view===view));
  appState.workspace.innerHTML='<div class="empty">Loading...</div>';
  try{await views[view]();if(epoch===appState.renderEpoch)restoreScrollState(view);}
  catch(error){if(epoch===appState.renderEpoch){appState.workspace.innerHTML='<div class="empty">Could not load this section</div>';toast(error.message,true);}}
  if(epoch===appState.renderEpoch)icons();
}

appState.navigate=navigate;
appState.refreshCounts=refreshCounts;
appState.formatBytes=formatBytes;
appState.paintEditorCounts=paintEditorCounts;

export function startApp() {
  document.querySelectorAll('.nav-item').forEach(node=>node.onclick=()=>navigate(node.dataset.view));
  document.querySelectorAll('[data-editor-shortcut]').forEach(node=>node.onclick=()=>navigate(`editor?tab=${node.dataset.editorShortcut}`));
  window.addEventListener('hashchange',()=>navigate(location.hash||'library',{history:false}));
  window.addEventListener('keydown', event => {
    if (appState.currentView !== 'library' || !appState.selectedMedia) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (document.querySelector('.media-lightbox')) return;
    const activeTag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT', 'VIDEO'].includes(activeTag) || document.activeElement?.isContentEditable) return;
    const cards = [...document.querySelectorAll('#gallery .media-card[data-id]')];
    if (!cards.length) return;
    const currentIndex = cards.findIndex(card => Number(card.dataset.id) === Number(appState.selectedMedia.id));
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
}
