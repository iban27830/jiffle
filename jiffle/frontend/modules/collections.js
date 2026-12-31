// Collections list, saved collection view, and builder.
import {api} from '../api.js';
import {parseLibrarySearch} from '../library_search.js';
import {formatDateTime} from '../time.js';
import {libraryHref, selectionRulesMatch} from '../ui_state.js';
import {applyCollectionExportStates, exportCollection} from './collection-export.js';
import {libraryLinkClick, libraryTarget, loadShelvesCatalog} from './core.js';
import {copyTextToClipboard, toast} from './diagnostics.js';
import {MEDIA_TYPE_MODES} from './library.js';
import {button, esc, icons, safeHref} from './preferences.js';
import {openMediaLightbox} from './review-helpers.js';
import {attachSearchAutocomplete} from './search.js';
import {appState, saveViewState, viewState} from './state.js';
import {bindSearchBackdrop, renderSearchBackdrop, setHeader} from './ui-helpers.js';

// Collections list, saved collection view, and builder.
export async function showCollections() {
  const collectionState=viewState('collections');
  if(collectionState.screen==='builder')return showCollectionBuilder();
  if(collectionState.screen==='detail'&&collectionState.collectionId)return showSavedCollection(collectionState.collectionId);
  const epoch=appState.renderEpoch;
  setHeader('Collections','',button('Create','plus','primary'));
  appState.actions.querySelector('button').onclick = () => appState.navigate('collections?screen=builder');
  const data = await api('/api/v1/collections');
  if(epoch!==appState.renderEpoch)return;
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
  appState.workspace.innerHTML = `<div class="page"><div class="collection-toolbar"><input id="collectionSearch" class="control" placeholder="Search by name"><select id="collectionPageSize" class="control"><option value="10">10 per page</option><option value="20">20 per page</option><option value="50">50 per page</option></select><select id="collectionView" class="control"><option value="list">List</option><option value="cards">Smart cards</option></select></div><div id="collectionResults" class="item-list"></div><div id="collectionPager" class="collection-pager"></div></div>`;
  document.querySelector('#collectionSearch').value=collectionState.search || ''; document.querySelector('#collectionPageSize').value=String(prefs.pageSize); document.querySelector('#collectionView').value=prefs.view;
  document.querySelector('#collectionSearch').oninput=()=>{page=1;render()}; document.querySelector('#collectionPageSize').onchange=event=>{prefs.pageSize=Number(event.target.value);try{localStorage.setItem('jiffle.collection-prefs',JSON.stringify(prefs));}catch{}page=1;render()}; document.querySelector('#collectionView').onchange=event=>{prefs.view=event.target.value;try{localStorage.setItem('jiffle.collection-prefs',JSON.stringify(prefs));}catch{}render()};
  await render();
  function bindCollectionActions(){
    document.querySelectorAll('.export').forEach(node=>node.onclick=()=>exportCollection(node.dataset.id));
    document.querySelectorAll('.delete').forEach(node=>node.onclick=async()=>{
      if(!confirm('Delete this collection? Library files are kept.'))return;
      try {
        await api(`/api/v1/collections/${node.dataset.id}`,{method:'DELETE'});
        if(appState.currentView==='collections')await showCollections();
      } catch (error) {
        toast(error.message, true);
      }
    });
    document.querySelectorAll('.open').forEach(node=>node.onclick=()=>appState.navigate(`collections?id=${node.dataset.id}`));
  }
}

export const collectionSourceUrl = item => item.file_source_url || item.source_url || '';
export async function copyCollectionSources(collection) {
  const links = collection.items.map(collectionSourceUrl);
  if(!links.some(Boolean)){toast('No source links are available.',true);return;}
  try{await copyTextToClipboard(links.join('\n'));toast(`Copied ${links.filter(Boolean).length} source links`);}catch(error){toast(error.message,true);}
}
export async function showSavedCollection(id) {
  const epoch=appState.renderEpoch;
  const c=await api(`/api/v1/collections/${id}`);
  if(epoch!==appState.renderEpoch)return;
  setHeader('Collections');
  const collectionMedia=item=>`<figure class="collection-media">${item.media_type==='video'?`<video class="collection-preview" src="${esc(item.content_url)}" poster="${esc(item.thumbnail_url)}" controls preload="metadata"></video>`:`<a class="collection-preview-link" data-media-id="${item.id}" href="${esc(item.content_url)}" target="_blank" rel="noopener"><img class="collection-preview" src="${esc(item.thumbnail_url)}" loading="lazy" alt=""></a>`}<figcaption>${item.source_url?`<a href="${safeHref(item.source_url)}" target="_blank" rel="noopener">Source</a>`:'<span>Unknown source</span>'}<a class="icon-btn collection-library" data-media-id="${item.id}" href="${libraryHref(item.id)}" target="${libraryTarget()}" rel="noopener" title="Open in Library" aria-label="Open in Library"><i data-lucide="images"></i></a></figcaption></figure>`;
  appState.workspace.innerHTML=`<div class="page collection-page"><div class="page-head"><button class="btn" id="backCollections"><i data-lucide="chevron-left"></i>Collections</button><h2>${esc(c.name)}</h2><span class="badge">${c.items.length}</span><button id="exportSavedCollection" data-id="${c.id}" type="button" class="btn"><i data-lucide="download"></i>Export</button><button class="btn archive" data-id="${c.id}" title="Download ZIP"><i data-lucide="file-archive"></i>ZIP</button><button id="copyCollectionSources" class="icon-btn" title="Copy image source links" aria-label="Copy image source links"><i data-lucide="copy"></i></button><button id="reuseCollectionRules" type="button" class="btn" title="Open these rules as a new draft in Collection Builder"><i data-lucide="wand-sparkles"></i>Use rules</button><button id="deleteSavedCollection" type="button" class="icon-btn danger" title="Delete"><i data-lucide="trash-2"></i></button></div><div class="collection-meta"><span>Created: ${esc(formatDateTime(c.created_at))}</span>${c.preset_name?`<span>Preset: ${esc(c.preset_name)}</span>`:''}<span>Rules: ${esc(c.preset_query||(c.included_tags||[]).join(' '))}</span><form id="jiggieForm"><label for="jiggieUrl">URL Jiggie</label><div class="jiggie-control"><input id="jiggieUrl" class="control" type="url" value="${esc(c.jiggie_url||'')}" placeholder="https://jiggie.fun/..."><button class="btn primary"><i data-lucide="save"></i>Save</button>${c.jiggie_url?`<a class="icon-btn" href="${safeHref(c.jiggie_url)}" target="_blank" rel="noopener" title="Open Jiggie"><i data-lucide="external-link"></i></a>`:''}</div></form></div><div class="collection-gallery">${c.items.map(collectionMedia).join('')}</div></div>`;
  document.querySelector('#backCollections').onclick=()=>appState.navigate('collections?screen=list');
  document.querySelector('#exportSavedCollection').onclick=()=>exportCollection(c.id);
  document.querySelector('#copyCollectionSources').onclick=()=>copyCollectionSources(c);
  document.querySelector('#reuseCollectionRules').onclick=()=>{
    saveViewState('collections',{screen:'builder',draft:{id:`${Date.now()}-${Math.random()}`,name:'',query:c.preset_query||(c.included_tags||[]).join(' '),requested_count:Number(c.requested_count||c.items.length||10),preset_id:c.preset_id||null,preset_name:c.preset_name||'',preview:null,rejectedIds:[]}});
    appState.navigate('collections?screen=builder');
  };
  document.querySelector('#deleteSavedCollection').onclick=async()=>{
    if(!confirm('Delete this collection? Library files are kept.'))return;
    try{
      await api(`/api/v1/collections/${c.id}`,{method:'DELETE'});
      toast('Collection deleted');
      appState.navigate('collections?screen=list');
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

export async function showCollectionBuilder() {
  const epoch=appState.renderEpoch;
  setHeader('Collection builder','Draft saved in this tab',button('New draft','file-plus'));
  const [presets]=await Promise.all([api('/api/v1/collection-presets'), loadShelvesCatalog()]);
  if(epoch!==appState.renderEpoch)return;
  let draft=viewState('collections').draft || {id:`${Date.now()}-${Math.random()}`,name:'',query:'',requested_count:10,preset_id:null,preset_name:'',preview:null,rejectedIds:[]};
  saveViewState('collections',{screen:'builder',draft});
  let preview=draft.preview;
  let rejectedIds=[...(draft.rejectedIds||[])];
  let operation=0;
  appState.workspace.innerHTML = `<div class="page collection-builder"><section class="panel"><div class="panel-head"><i data-lucide="wand-sparkles"></i>Selection rules</div><div class="panel-body builder-fields"><div class="form-row"><label>Preset</label><select id="builderPreset" class="control"><option value="">No preset</option>${presets.items.map(item => `<option value="${item.id}">${esc(item.name)}</option>`).join('')}</select></div><div class="form-row"><label>Preset name</label><input id="builderPresetName" class="control" maxlength="120" placeholder="Name for a new preset"></div><div class="form-row"><label>Collection name</label><input id="builderName" class="control" maxlength="120"></div><div class="form-row"><label>Count</label><input id="builderCount" class="control" type="number" min="1" max="1000" value="10"></div><div class="form-row builder-search"><label>Search</label><div class="search-wrap has-leading-single"><button id="builderMediaTypeBtn" type="button" class="search-inline-btn" title="Media type: All media"><i data-lucide="layers"></i></button><div id="builderMediaTypeMenu" class="search-popover-menu media-type-popover" hidden>${MEDIA_TYPE_MODES.map(mode => `<button type="button" class="search-popover-item" data-media-type-value="${mode.value}"><span class="popover-item-label"><i data-lucide="${mode.icon}"></i><span>${esc(mode.label)}</span></span></button>`).join('')}</div><div id="builderQueryBackdrop" class="search-backdrop" aria-hidden="true"></div><input id="builderQuery" class="control search has-backdrop" placeholder="portrait blue_eyes -comic author:artist shelf:pinup" autocomplete="off" spellcheck="false"><div id="builderQuerySuggest" class="tag-suggest" hidden></div></div></div><div class="builder-actions"><button id="savePreset" class="btn"><i data-lucide="bookmark-plus"></i>Save preset</button><button id="deletePreset" class="icon-btn danger" title="Delete selected preset"><i data-lucide="trash-2"></i></button><button id="generateCollection" class="btn primary"><i data-lucide="shuffle"></i>Generate</button></div></div></section><div id="builderSummary" class="builder-summary"></div><div id="builderPreview" class="collection-preview-grid"><div class="empty">Enter tags and generate a selection</div></div><div class="builder-savebar"><button id="cancelBuilder" class="btn"><i data-lucide="chevron-left"></i>Collections</button><span id="builderStatus">No collection generated yet</span><button id="commitCollection" class="btn primary" disabled><i data-lucide="save"></i>Save collection</button></div></div>`;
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
    saveDraft();const token=++appState.collectionRequestSequence;
    appState.collectionDraftRequests.set(draft.id,token);++operation;return token;
  };
  const requestCurrent=token=>viewState('collections').draft?.id===draft.id&&appState.collectionDraftRequests.get(draft.id)===token;
  const finishRequest=(token,changes)=>{
    if(!requestCurrent(token))return false;
    appState.collectionDraftRequests.delete(draft.id);updateDraft(changes);
    if(root.isConnected)renderPreview();
    else if(appState.currentView==='collections'&&viewState('collections').screen==='builder')showCollectionBuilder();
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
  const canSave=()=>Boolean(!appState.collectionDraftRequests.has(draft.id)&&preview?.can_save&&selectionRulesMatch(draft)&&input('builderName').value.trim());
  const renderPreview=()=>{
    if(!root.isConnected)return;
    renderBuilderChips();
    input('commitCollection').disabled=!canSave();
    input('generateCollection').disabled=appState.collectionDraftRequests.has(draft.id);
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
      if(appState.collectionDraftRequests.has(draft.id))return;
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
      toast('Collection saved');if(root.isConnected)appState.navigate('collections?screen=list');
    }catch(error){if(root.isConnected){input('builderStatus').textContent=error.message;input('commitCollection').disabled=!canSave();if(/name already exists/i.test(error.message)){input('builderName').classList.add('invalid');input('builderName').focus();}toast(error.message,true);}}
  };
  input('cancelBuilder').onclick=()=>{saveDraft();appState.navigate('collections?screen=list');};
  appState.actions.querySelector('button').onclick=()=>{
    if((draft.preview||draft.name||draft.query)&&!confirm('Discard this draft and start a new collection?'))return;
    ++operation;appState.collectionDraftRequests.delete(draft.id);saveViewState('collections',{draft:null,scrollTop:0});appState.navigate('collections?screen=builder',{replace:true});
  };
  saveDraft();renderPreview();icons();
  if(preview&&!appState.collectionDraftRequests.has(draft.id)){
    const version=operation,requestSequence=appState.collectionRequestSequence;
    try{
      const checked=await api('/api/v1/collection-previews/validate',{method:'POST',body:JSON.stringify({...fields(),media_item_ids:preview.items.map(item=>item.id)})});
      if(!root.isConnected||version!==operation||requestSequence!==appState.collectionRequestSequence||viewState('collections').draft?.id!==draft.id)return;
      updateDraft({preview:{...preview,can_save:checked.can_save,items:checked.items.map((item,index)=>({...preview.items[index],...item}))}});
      renderPreview();
    }catch(error){if(root.isConnected){input('commitCollection').disabled=true;input('builderStatus').textContent=`Could not validate this draft: ${error.message}`;}}
  }
}

