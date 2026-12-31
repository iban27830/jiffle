// Editor view: crop, background removal, and trim workflows.
import {api} from '../api.js';
import {drawCompositionPreview, drawForegroundPreview} from '../background_preview.js';
import {clampCropBox, dragCropBox} from '../crop_box.js';
import {formatDuration} from '../time.js';
import {describeSegment, formatTimecode, parseTimecode, segmentDurationMs, segmentsPayload, validateSegment} from '../trim.js';
import {editorDraftKey, libraryHref, parseRoute, restoreTrimDraft} from '../ui_state.js';
import {activateImageDraft, libraryLinkClick, libraryTarget, waitForJob} from './core.js';
import {toast} from './diagnostics.js';
import {monitorBackgroundScan, monitorCropScan, runJob} from './jobs.js';
import {editSummary, esc, icons, operationName} from './preferences.js';
import {appState, saveViewState, viewState} from './state.js';
import {setHeader} from './ui-helpers.js';

// Editor view: crop, background removal, and trim workflows.
export async function showEditor() {
  setHeader('Editor', 'Crop, backgrounds, and trimming');
  const editorState=viewState('editor');
  const editorEpoch=appState.renderEpoch;
  let editorRenderSequence=0;
  let tabRenderSequence = 0;
  let cropSettings=await api('/api/v1/settings');
  if(editorEpoch!==appState.renderEpoch)return;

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
    let data=await load();if(editorEpoch!==appState.renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;let total=Number(data.total)||0;
    if(!data.items.length&&total>0&&offset>0){offset=Math.max(0,(Math.ceil(total/pageSize)-1)*pageSize);data=await load();if(editorEpoch!==appState.renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;total=Number(data.total)||0;}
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
    document.querySelector('#scanSelected').onclick=async()=>{if(!appState.selectedMedia){toast('Select an image in Library first',true);return}try{const method=document.querySelector('#cropSelectedMethod').value;const result=method==='vision'?await api(`/api/v1/media/${appState.selectedMedia.id}/crop-vision-analysis`,{method:'POST'}):await api('/api/v1/crop-analyses',{method:'POST',body:JSON.stringify({media_id:appState.selectedMedia.id,...options()})});if(result.id){openCrop(result.id)}else{toast('No removable margins found')}}catch(error){toast(error.message,true)}};
    document.querySelector('#scanAll').onclick=async()=>{try{const created=await api('/api/v1/crop-scan-jobs',{method:'POST',body:JSON.stringify(options())});monitorCropScan({id:created.job_id,status_url:created.status_url,progress:0,scanned:0,total:'?',candidates:0});toast('Crop scan started')}catch(error){toast(error.message,true)}};
    document.querySelectorAll('.open-library').forEach(n=>n.onclick=libraryLinkClick);
    document.querySelectorAll('.open-crop').forEach(n=>n.onclick=()=>{saveViewState('editor',{fromQueue:true});openCrop(Number(n.dataset.id));});
    document.querySelectorAll('.open-crop-media').forEach(n=>n.onclick=()=>{saveViewState('editor',{fromQueue:true});openMediaEditor(Number(n.dataset.mediaId),'crop');});
    document.querySelectorAll('.reset-crop').forEach(n=>n.onclick=async()=>{try{await api(`/api/v1/crop-analyses/${n.dataset.id}/reset`,{method:'POST'});renderCropTab()}catch(error){toast(error.message,true)}});
    bindEditorPager('crop',offset,pageSize,newOffset=>{saveViewState('editor',{cropOffset:newOffset});renderCropTab()},newSize=>{saveEditorPrefs({pageSize:newSize});saveViewState('editor',{cropOffset:0});renderCropTab()});
    appState.refreshCounts();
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
    let data=await load();if(editorEpoch!==appState.renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;let total=Number(data.total)||0;
    if(!data.items.length&&total>0&&offset>0){offset=Math.max(0,(Math.ceil(total/pageSize)-1)*pageSize);data=await load();if(editorEpoch!==appState.renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;total=Number(data.total)||0;}
    saveViewState('editor',{backgroundTolerance:tolerance,backgroundMinimumArea:minimumArea,backgroundOffset:offset});
    const items=data.items||[];
    pane.innerHTML=`<div class="background-scan-toolbar"><label>Edge tolerance <input id="backgroundTolerance" class="control" type="number" min="5" max="80" value="${tolerance}"></label><label>Minimum background, % <input id="backgroundMinimumArea" class="control" type="number" min="5" max="95" value="${minimumArea}"></label><button id="analyzeSelectedBackground" class="btn"><i data-lucide="scan-line"></i>Analyze selected</button><button id="scanBackgrounds" class="btn primary"><i data-lucide="scan-search"></i>Find background candidates</button>${pageSizeControl(pageSize,'background')}</div>
    <div class="page-head"><h2>Background candidates</h2><span class="badge">${total}</span></div>
    <div class="item-list background-candidate-list">${items.map(item=>`<article class="queue-item background-candidate"><img src="${esc(item.thumbnail_url)}" alt=""><div><strong>Media #${item.media_id}</strong><small><span class="background-color-swatch" style="background:${colorCss(item.background_color)}"></span>${asPercent(item.confidence).toFixed(0)}% confidence · ${asPercent(item.background_area_percent).toFixed(1)}% background</small></div><div class="actions"><a class="icon-btn open-background-library" data-media-id="${item.media_id}" title="Open in Library" href="${libraryHref(item.media_id)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a><button class="btn open-background-editor" data-media-id="${item.media_id}"><i data-lucide="image-plus"></i>Replace background</button></div></article>`).join('')||'<div class="empty">No background candidates</div>'}</div>
    ${pagerHtml(offset,total,pageSize,'background')}`;
    const saveBackgroundOptions=()=>{const values={tolerance:Number(document.querySelector('#backgroundTolerance').value),min_background_percent:Number(document.querySelector('#backgroundMinimumArea').value)};saveViewState('editor',{backgroundTolerance:values.tolerance,backgroundMinimumArea:values.min_background_percent,backgroundOffset:0});return values};
    ['backgroundTolerance','backgroundMinimumArea'].forEach(id=>document.querySelector(`#${id}`).onchange=()=>{saveBackgroundOptions();renderBackgroundTab()});
    document.querySelector('#analyzeSelectedBackground').onclick=async()=>{if(!appState.selectedMedia||appState.selectedMedia.type!=='image'){toast('Select an image in Library first',true);return}try{const result=await api(`/api/v1/media/${appState.selectedMedia.id}/background-analysis`,{method:'POST',body:JSON.stringify(saveBackgroundOptions())});if(result.status==='candidate'){saveViewState('editor',{targetMediaId:appState.selectedMedia.id,analysisId:null,backgroundOpen:true});await openMediaEditor(appState.selectedMedia.id,'background')}else{toast('No replaceable background found')}}catch(error){toast(error.message,true)}};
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
    let data=await load();if(editorEpoch!==appState.renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;let total=Number(data.total)||0;
    if(!data.items.length&&total>0&&offset>0){offset=Math.max(0,(Math.ceil(total/pageSize)-1)*pageSize);data=await load();if(editorEpoch!==appState.renderEpoch||tabSeq!==tabRenderSequence||!pane?.isConnected)return;total=Number(data.total)||0;}
    saveViewState('editor',{trimOffset:offset});
    const items=data.items||[];
    const cards=items.map(item=>{
      const kind=item.type==='video'?'Video':'Animation';
      const icon=item.type==='video'?'film':'image';
      return `<article class="media-card trim-card" data-trim-card="${item.media_id}">
        <div class="trim-card-preview" data-trim-open="${item.media_id}" title="Open the trim editor"><img loading="lazy" src="${esc(item.thumbnail_url)}" alt=""><span class="trim-card-kind"><i data-lucide="${icon}"></i>${kind}</span>${item.deferred?'<span class="trim-card-deferred" title="Moved to the end of the queue"><i data-lucide="clock"></i></span>':''}${item.fragment_count?`<span class="fragment-count-marker"><i data-lucide="scissors"></i>${item.fragment_count}</span>`:''}</div>
        <div class="trim-card-info"><strong>Media #${item.media_id}</strong><small>${item.width||'?'}×${item.height||'?'} · ${appState.formatBytes(item.file_size)}</small></div>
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
    document.querySelectorAll('[data-trim-approve]').forEach(n=>n.onclick=async()=>{try{await api(`/api/v1/trim-reviews/${n.dataset.trimApprove}/approve`,{method:'POST'});toast('Marked as reviewed');await appState.refreshCounts();renderTrimTab()}catch(error){toast(error.message,true)}});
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
    if(editorEpoch!==appState.renderEpoch||location.hash===destination)return;
    const current=parseRoute(location.hash);
    const initial=current.view==='editor'&&!current.mediaId&&!current.params.has('tab');
    const normalizing=current.mediaId===parseRoute(destination).mediaId&&!current.params.has('tool');
    history[initial||normalizing?'replaceState':'pushState'](null,'',destination);
  };
  const syncEditorRoute=(mediaId,tool)=>writeEditorRoute(`#editor?media=${mediaId}&tool=${tool}`);
  const render=async options=>{
    if(typeof options==='string')options={cropStatus:options};
    options=options||{};
    if(editorEpoch!==appState.renderEpoch)return;
    ++editorRenderSequence;
    appState.cleanupEditorModalKey();
    saveViewState('editor',{analysisId:null,targetMediaId:null,backgroundOpen:false,...(options.cropStatus?{cropStatus:options.cropStatus,status:options.cropStatus}:{})});
    const tab=options.tab||editorPrefs().tab;
    saveEditorPrefs({tab});
    writeEditorRoute(`#editor?tab=${tab}`);
    const tabs=[{value:'crop',label:'Crop',icon:'crop'},{value:'background',label:'Background',icon:'image-plus'},{value:'trim',label:'Videos & animations',icon:'scissors'}];
    appState.workspace.innerHTML=`<div class="page editor-page"><div class="editor-tabs" role="tablist">${tabs.map(item=>`<button type="button" role="tab" class="editor-tab tone-${item.value}${item.value===tab?' active':''}" data-editor-tab="${item.value}"><i data-lucide="${item.icon}"></i><span>${item.label}</span><b class="editor-tab-count" data-editor-count="${item.value}">${appState.editorCounts[item.value]||0}</b></button>`).join('')}</div><div id="editorPane"><div class="empty">Loading...</div></div></div>`;
    document.querySelectorAll('[data-editor-tab]').forEach(node=>node.onclick=()=>{if(node.dataset.editorTab!==tab){saveEditorPrefs({tab:node.dataset.editorTab});render()}});
    appState.reloadBackgroundCandidates=()=>{if(appState.currentView==='editor'&&!Number(viewState('editor').targetMediaId)&&editorPrefs().tab==='background')renderBackgroundTab()};
    appState.paintEditorCounts();appState.refreshCounts();
    if(tab==='background')await renderBackgroundTab();
    else if(tab==='trim')await renderTrimTab();
    else await renderCropTab();
  };
  const openMediaEditor = async (mediaId,requestedTool=null,autoCrop=true) => {
    const sequence=++editorRenderSequence;
    const [editorData,revisions,savedPreview]=await Promise.all([api(`/api/v1/media/${mediaId}/editor-state`),api(`/api/v1/media/${mediaId}/revisions`),api(`/api/v1/media/${mediaId}/background-preview`).catch(()=>({status:'none'}))]);
    if(editorEpoch!==appState.renderEpoch||sequence!==editorRenderSequence)return;
    activateImageDraft(mediaId,editorData.active_revision_id,requestedTool||viewState('editor').requestedTool);
    saveViewState('editor',{requestedTool:null,analysisId:null});
    const chosenTool=viewState('editor').tool;
    const existing=editorData.analyses.find(item=>Number(item.revision_id)===Number(editorData.active_revision_id)&&['pending','deferred'].includes(item.status));
    if(chosenTool==='crop'){
      // Crop is a manual tool: reuse a pending proposal when one exists, and
      // otherwise start a free-form session from the whole image. It must not
      // depend on the automatic detector having found removable margins.
      if(existing&&editorData.crop_review?.status!=='passed')return openCrop(existing.id);
      if(autoCrop){
        try{
          const manual=await api(`/api/v1/media/${mediaId}/crop-manual-analysis`,{method:'POST'});
          if(editorEpoch!==appState.renderEpoch||sequence!==editorRenderSequence)return;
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
    appState.workspace.innerHTML=`<div class="page editor-page">
      <div class="page-head"><button class="btn" id="backEditor"><i data-lucide="chevron-left"></i>Editor</button><a class="icon-btn" id="cropOpenLibrary" title="Open in Library" href="${libraryHref(mediaId)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a><h2>Media #${mediaId}</h2>${editorData.is_edited?`<span class="badge good">${esc(editSummary(editorData.edit_operations))}</span>`:'<span class="badge">Original</span>'}</div>
      ${imageToolTabs(chosenTool)}
      ${editorData.crop_review?.blocked?`<div class="crop-admission-notice"><strong>Crop review required before collections</strong><p>${esc(editorData.crop_review.error_message||"Review the current version and apply a crop or confirm No crop needed.")}</p></div>`:""}
      <div class="editor-version-compare" ${chosenTool==='background'?'hidden':''}><section><h3>Current version</h3><img src="${esc(active?.content_url||editorData.content_url)}" alt=""></section><section><h3>Original</h3><img src="${esc(original?.content_url||editorData.content_url)}" alt=""></section></div>
      <div class="actions editor-state-actions"><button class="btn primary" id="analyzeCurrent" ${chosenTool!=='crop'?'hidden':''}><i data-lucide="scan-line"></i>Analyze current</button><button class="btn" id="approveCurrentCrop" ${chosenTool!=='crop'?'hidden':''}><i data-lucide="check"></i>No crop needed</button><button class="btn danger" id="resetOriginal" ${editorData.is_edited?'':'disabled'}><i data-lucide="rotate-ccw"></i>Reset to original</button></div>
       <section id="backgroundPanel" class="background-panel" ${backgroundOpen?'':'hidden'}>
         <div class="background-panel-head"><div><h3>Background replacement</h3><span id="backgroundStatus" class="background-status">${savedPreview?.status==='ready'?'Preview ready':'Preview required'}</span></div><div class="actions"><button id="analyzeBackgroundCurrent" class="btn"><i data-lucide="scan-search"></i>Check candidate</button><button id="removeBackgroundPreview" class="btn primary"><i data-lucide="scan-eye"></i>${savedPreview?.status==='ready'?'Regenerate automatic mask':'Remove background / Preview'}</button></div></div>
         <div class="background-zoom-control"><label for="backgroundZoom">Zoom <output id="backgroundZoomValue" for="backgroundZoom">100%</output></label><input id="backgroundZoom" type="range" min="100" max="400" value="${Number(editorState.backgroundZoom || 100)}"></div>
         <div class="background-preview-comparison"><figure><figcaption>Source</figcaption><div id="backgroundSourcePane" class="background-zoom-pane"><img id="backgroundSourceImage" src="${esc(active?.content_url||editorData.content_url)}" alt=""></div></figure><figure class="transparent-preview"><figcaption>Removed background</figcaption><div id="backgroundPreviewPane" class="background-zoom-pane"><div id="backgroundPreviewResult" class="background-preview-placeholder"><canvas id="backgroundPreviewCanvas" aria-label="Removed background preview"></canvas><i data-lucide="image"></i></div></div></figure></div>
         <div class="background-preview-modes" role="group" aria-label="Preview mode"><span>Preview</span><button type="button" class="btn${savedPreviewMode==='cutout'?' primary':''}" data-preview-mode="cutout" aria-pressed="${savedPreviewMode==='cutout'}">Cutout</button><button type="button" class="btn${savedPreviewMode==='mask'?' primary':''}" data-preview-mode="mask" aria-pressed="${savedPreviewMode==='mask'}">Mask</button></div>
         <div id="backgroundAfterPreview" class="background-after-preview" ${savedPreview?.status==='ready'?'':'hidden'}>
           <div class="background-generation-note">The automatic mask is ready. Choose a background and apply the result.</div>
           <div class="background-selected-state"><span id="selectedBackgroundSummary">No background selected</span><button id="chooseBackground" class="btn" disabled><i data-lucide="images"></i>Choose background</button></div>
           <figure id="backgroundCompositionFigure" class="background-composition-figure" hidden><figcaption>Composition preview</figcaption><canvas id="backgroundCompositionCanvas" aria-label="Background composition preview"></canvas></figure>
           <div class="background-compose-controls"><label for="backgroundBlur">Blur <span><output id="backgroundBlurValue" for="backgroundBlur">${savedBlur}</output>%</span></label><input id="backgroundBlur" type="range" min="0" max="100" value="${savedBlur}" disabled><span class="background-save-note">The composition updates automatically. Apply creates a full-resolution PNG version.</span><button class="btn primary" id="applyBackground" disabled><i data-lucide="check"></i>Apply background</button></div>
           <div id="backgroundLibraryModal" class="background-modal" hidden role="dialog" aria-modal="true" aria-labelledby="backgroundLibraryTitle"><div class="background-modal-backdrop" data-close-background-modal></div><div class="background-modal-window"><div class="background-modal-head"><h3 id="backgroundLibraryTitle">Choose background</h3><button id="closeBackgroundModal" class="icon-btn" title="Close"><i data-lucide="x"></i></button></div><div class="background-library-toolbar"><label>Category <select id="backgroundCategoryFilter" class="control"><option value="">All backgrounds</option></select></label><label>Import category <input id="backgroundImportCategory" class="control" list="backgroundCategoryNames" maxlength="80" placeholder="Category"></label><datalist id="backgroundCategoryNames"></datalist><input id="backgroundFileInput" type="file" accept="image/*" hidden><button id="chooseBackgroundFile" class="btn"><i data-lucide="upload"></i>Import background</button></div><div id="backgroundLibrary" class="background-grid"><div class="empty">No backgrounds</div></div><div class="background-modal-actions"><button id="cancelBackground" class="btn">Cancel</button><button id="selectBackground" class="btn primary" disabled><i data-lucide="check"></i>Select background</button></div></div></div>
         </div>
       </section>
       <section class="revision-list"><h3>Versions</h3>${revisions.items.map(revision=>`<article class="${revision.in_active_chain?'active-chain':''}"><img src="${esc(revision.content_url)}" alt=""><span><strong>${esc(operationDetails(revision))}</strong><small>${revision.width}×${revision.height} · ${appState.formatBytes(revision.file_size)}${revision.active?' · Active':''}</small></span><button class="btn restore-revision" data-id="${revision.id}" ${revision.active?'disabled':''}>${revision.active?'Active':'Restore'}</button></article>`).join('')}</section>
     </div>`;
    document.querySelector('#backEditor').onclick=()=>{saveViewState('editor',{targetMediaId:null,analysisId:null,backgroundOpen:false});render({tab:chosenTool})};
    document.querySelector('#cropOpenLibrary').onclick=libraryLinkClick;
    document.querySelector('#approveCurrentCrop').onclick=async()=>{if(!confirm('Confirm that the current image needs no crop?'))return;try{await api(`/api/v1/media/${mediaId}/crop-review/approve`,{method:'POST',body:JSON.stringify({revision_id:editorData.active_revision_id})});toast('Image approved');appState.refreshCounts();await openMediaEditor(mediaId,'crop',false);}catch(error){toast(error.message,true);}};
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
    appState.cleanupEditorModalKey();
    appState.cleanupEditorModalKey=()=>document.removeEventListener('keydown',onKey);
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
    if(editorEpoch!==appState.renderEpoch||sequence!==editorRenderSequence)return;
    appState.cleanupEditorModalKey();
    const active=revisions.items.find(revision=>revision.active);
    if(Number(active?.id)!==Number(item.revision_id))return openMediaEditor(item.media_id,'crop');
    activateImageDraft(item.media_id,item.revision_id,'crop');
    saveViewState('editor',{analysisId:id,targetMediaId:item.media_id,requestedTool:null});
    syncEditorRoute(item.media_id,'crop');
    const isManual=item.method==='manual';
    const methodLabel=isManual?'Manual crop':item.method;
    appState.workspace.innerHTML=`<div class="page editor-page"><div class="page-head"><button class="btn" id="backEditor"><i data-lucide="chevron-left"></i>Editor</button><h2>Media #${item.media_id}</h2><span class="badge" id="proposalMethod">${esc(methodLabel)}</span></div>${imageToolTabs("crop")}<div class="crop-workspace"><div class="crop-source"><div class="crop-stage" id="cropStage"><img id="cropSource" src="${esc(item.content_url)}" alt=""><div id="cropBoxOverlay" class="crop-box-overlay" data-crop-drag="move">${['nw','n','ne','e','se','s','sw','w'].map(h=>`<span class="crop-handle crop-handle-${h}" data-crop-drag="${h}"></span>`).join('')}</div></div></div><canvas id="cropPreview"></canvas></div><div class="crop-controls">${['Left','Top','Right','Bottom'].map((name,index)=>`<label>${name}<input class="control crop-coordinate" data-index="${index}" type="number" value="${item.box[index]}"></label>`).join('')}<button id="resetCrop" class="icon-btn" title="${isManual?'Reset to full image':'Reset suggested crop'}"><i data-lucide="rotate-ccw"></i></button></div><div class="actions"><button class="btn" id="analyzeCrop"><i data-lucide="scan-line"></i>Analyze</button><button class="btn" id="visionCrop"><i data-lucide="scan-eye"></i>Vision model</button><button class="btn primary" id="applyCrop"><i data-lucide="check"></i>Apply crop</button><button class="btn" id="noCrop">No crop needed</button>${isManual?'':'<button class="btn" id="skipCrop">Skip</button>'}<button class="btn danger" id="resetCropOriginal" ${revisions.items.length > 1 ? '' : 'disabled'}><i data-lucide="rotate-ccw"></i>Reset to original</button></div><section class="revision-list"><h3>Versions</h3>${revisions.items.map(r=>`<article class="${r.in_active_chain?'active-chain':''}"><img src="${esc(r.content_url)}" alt=""><span><strong>${esc(operationDetails(r))}</strong><small>${r.width}×${r.height} · ${appState.formatBytes(r.file_size)}${r.active?' · Active':''}</small></span><button class="btn restore-revision" data-id="${r.id}" ${r.active?'disabled':''}>${r.active?'Active':'Restore'}</button></article>`).join('')}</section></div>`;
    document.querySelector('#backEditor').insertAdjacentHTML('afterend',`<a class="icon-btn" id="cropOpenLibrary" title="Open in Library" href="${libraryHref(item.media_id)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a>`);
    document.querySelector('#cropOpenLibrary').onclick=libraryLinkClick;
    document.querySelector('#backEditor').onclick=()=>{saveViewState('editor',{analysisId:null,targetMediaId:null});render({tab:'crop'})};
    bindImageTools(item.media_id);
    const openNextPending = async () => {
      appState.refreshCounts();
      if(!viewState('editor').fromQueue)return openMediaEditor(item.media_id,'crop',false);
      await render('needs_attention');
      const next = document.querySelector('.open-crop-media');
      if (next) await openMediaEditor(Number(next.dataset.mediaId),'crop');
    };
    document.querySelector('#noCrop').onclick=async()=>{try{await api(`/api/v1/media/${item.media_id}/crop-review/approve`,{method:'POST',body:JSON.stringify({revision_id:item.revision_id})});await openNextPending()}catch(error){toast(error.message,true)}};
    const skipCrop=document.querySelector('#skipCrop');
    if(skipCrop)skipCrop.onclick=async()=>{try{if(item.status==='pending')await api(`/api/v1/crop-analyses/${id}/deferred`,{method:'POST'});await render({tab:'crop',cropStatus:'needs_attention'});appState.refreshCounts()}catch(error){toast(error.message,true)}};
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
    const editorData=await api(`/api/v1/media/${mediaId}/trim-state`);
    if(editorEpoch!==appState.renderEpoch||sequence!==editorRenderSequence)return;
    appState.cleanupEditorModalKey();
    const source=editorData.source; let durationMs=Number(editorData.duration_ms)||0;
    const editorKey=Number(source.id);
    const revisionKey=editorDraftKey(editorKey,source.active_revision_id);
    syncEditorRoute(editorKey,'trim');
    // Persist the open clip and the in-progress draft so a refresh reopens the
    // same trim editor with its segments and zoom instead of the Editor list.
    saveViewState('editor',{editingMediaId:null,editingRevisionId:null,targetMediaId:editorKey,trimTarget:true,trimMediaId:editorKey,analysisId:null,backgroundOpen:false,requestedTool:null});
    const draft=restoreTrimDraft(viewState('editor').trimDrafts,editorKey,source.active_revision_id);
    const serverRanges=new Map((editorData.segments||[]).map(segment=>[`${Number(segment.start_ms)}:${Number(segment.end_ms)}`,segment]));
    let segments=(draft&&Array.isArray(draft.segments))
      ?draft.segments.map(segment=>{const start=Number(segment.start_ms)||0,end=Number(segment.end_ms)||0;const server=serverRanges.get(`${start}:${end}`);return {start_ms:start,end_ms:end,state:server?'saved':'new',media_item_id:server?.media_item_id,index:server?.index};})
      :(editorData.segments||[]).map(segment=>({start_ms:Number(segment.start_ms),end_ms:Number(segment.end_ms),media_item_id:segment.media_item_id,index:segment.index,state:'saved'}));
    const isVideo=source.media_type==='video';
    // A pending clip with no fragments can be confirmed as-is from inside the
    // editor, without going back to the review list to use "Looks good".
    const canConfirmOriginal=!editorData.derived_from_media_id&&editorData.review_status==='pending'&&!(editorData.segments||[]).length;
    const MIN_RANGE_MS=200;
    let pendingStartMs=Math.max(0,Number(draft?.startMs)||0);
    let pendingEndMs=Math.max(pendingStartMs+MIN_RANGE_MS,Number(draft?.endMs)||Math.max(0,durationMs));
    let rangeTouched=Boolean(draft?.rangeTouched);
    const savedView=Array.isArray(draft?.view)&&draft.view.length===2?draft.view.map(Number):null;
    appState.workspace.innerHTML=`<div class="page editor-page trim-editor-page">
      <div class="page-head"><button class="btn" id="backEditor"><i data-lucide="chevron-left"></i>Editor</button><a class="icon-btn" id="trimOpenLibrary" title="Open in Library" href="${libraryHref(source.id)}" target="${libraryTarget()}" rel="noopener" aria-label="Open in Library"><i data-lucide="images"></i></a><h2>Trim ${isVideo?'video':'animation'}</h2><span class="badge">Media #${source.id}</span>${editorData.derived_from_media_id?`<span class="badge">Part ${editorData.trim_index||'?'}</span>`:''}</div>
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
      if(editorEpoch!==appState.renderEpoch)return;
      if(media.type==='video'||media.is_animated){syncEditorRoute(targetMediaId,'trim');await openTrim(targetMediaId);return;}
      await openMediaEditor(targetMediaId,editorState.requestedTool==='trim'?null:editorState.requestedTool);return;
    }catch(error){if(editorEpoch!==appState.renderEpoch)return;toast(error.message,true);saveViewState('editor',{targetMediaId:null,analysisId:null,trimTarget:false,trimMediaId:null});}
  }
  if(editorState.analysisId){try{await openCrop(Number(editorState.analysisId));return}catch{saveViewState('editor',{analysisId:null})}}
  await render(editorState.cropStatus || editorState.status ? {cropStatus: editorState.cropStatus || editorState.status} : undefined);
}

