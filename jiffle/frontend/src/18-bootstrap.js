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
