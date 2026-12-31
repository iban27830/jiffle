// Settings view and form wiring.
import {api} from '../api.js';
import {toast} from './diagnostics.js';
import {runJob} from './jobs.js';
import {allowedFontSizes, applyFontSize, applyLibraryPrefs, esc, icons, libraryPrefs, savedFontSize, saveLibraryPrefs} from './preferences.js';
import {appState, restoreScrollState, saveViewState, viewState} from './state.js';
import {setHeader} from './ui-helpers.js';

// Settings view and form wiring.
export async function showSettingsPage() {
  const epoch=appState.renderEpoch;
  setHeader('Settings', 'Interface, limits, and connections');
  const [data, tagConfig] = await Promise.all([
    api('/api/v1/settings'), api('/api/v1/tag-rules'),
  ]);
  if(epoch!==appState.renderEpoch)return;
  const prefs = libraryPrefs();
  const fontSize = savedFontSize();
  const defaultPaths = {media_path:'media', thumbnail_path:'thumbnails', import_staging_path:'import-staging', export_path:'collections'};
  const field = (name, label, options = {}) => `<div class="form-row"><label for="setting-${name}">${label}</label>${options.hint ? `<small class="field-hint">${options.hint}</small>` : ''}<div class="${options.pathPicker ? 'path-control' : ''}"><input id="setting-${name}" class="control" name="${name}" type="${options.type || 'text'}" value="${options.secret ? '' : esc(data[name] || '')}" placeholder="${options.secret && data[`${name}_configured`] ? 'Configured - leave blank to keep unchanged' : esc(options.placeholder || (defaultPaths[name] ? `Default: folder ${defaultPaths[name]} next to the application` : ''))}">${options.pathPicker ? `<button type="button" class="icon-btn choose-directory" data-target="setting-${name}" title="Choose folder"><i data-lucide="folder-open"></i></button>` : ''}</div></div>`;
  const provider = (name, label, description, fields, extra = '') => `<details class="settings-subsection"><summary><span><strong>${label}</strong><small>${description}</small></span><i data-lucide="chevron-down"></i></summary><div class="settings-subsection-body">${fields.join('')}<div class="section-actions"><button type="button" class="btn test-source" data-provider="${name}"><i data-lucide="plug-zap"></i>Test</button>${extra}</div></div></details>`;
  appState.workspace.innerHTML = `<div class="settings-page"><form id="settingsForm" class="settings-form">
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
      appState.serverSearchDefaultMode = updated.search_default_mode === 'exact' ? 'exact' : 'contains';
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

