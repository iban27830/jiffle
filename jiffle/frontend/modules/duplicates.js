// Duplicates view.
import {api} from '../api.js';
import {libraryLinkClick} from './core.js';
import {toast} from './diagnostics.js';
import {runJob} from './jobs.js';
import {icons} from './preferences.js';
import {openMediaLightbox} from './review-helpers.js';
import {duplicateSideHtml} from './review.js';
import {appState, saveViewState, viewState} from './state.js';
import {setHeader} from './ui-helpers.js';

// Duplicates view.
export async function showDuplicates() {
  const epoch = appState.renderEpoch;
  setHeader('Duplicates','');
  const duplicateState=viewState('duplicates');
  const threshold=Math.min(100,Math.max(70,Number(duplicateState.threshold)||90));
  const data = await api('/api/v1/duplicate-matches');
  if (epoch !== appState.renderEpoch || appState.currentView !== 'duplicates') return;
  appState.meta.textContent = `${data.items.length} matches`;
  const duplicatesCount = document.querySelector('#duplicatesCount');
  if (duplicatesCount) duplicatesCount.textContent = data.items.length || '';
  appState.workspace.innerHTML = `<div class="duplicates-toolbar"><label for="duplicateThreshold">Similarity threshold</label><input id="duplicateThreshold" type="range" min="70" max="100" step="1" value="${threshold}"><output id="duplicateThresholdValue" for="duplicateThreshold">${threshold}%</output><button id="scanDuplicates" class="btn primary"><i data-lucide="scan-search"></i>Scan</button></div><div class="page item-list">${data.items.length ? data.items.map(match => `<section class="panel"><div class="panel-head">Match ${match.confidence}%</div><div class="panel-body"><div class="compare">${duplicateSideHtml(match.left, match.right)}${duplicateSideHtml(match.right, match.left)}</div><div class="actions" style="margin-top:10px"><button class="btn resolve" data-id="${match.id}" data-keep="left">Keep left (#${match.left.id})</button><button class="btn resolve" data-id="${match.id}" data-keep="right">Keep right (#${match.right.id})</button><button class="btn family" data-id="${match.id}"><i data-lucide="users-round"></i>Family</button><button class="btn ignore" data-id="${match.id}">Ignore</button></div></div></section>`).join('') : '<div class="empty">No matches</div>'}</div>`;
  const slider=document.querySelector('#duplicateThreshold');
  slider.oninput=()=>{document.querySelector('#duplicateThresholdValue').value=`${slider.value}%`;saveViewState('duplicates',{threshold:Number(slider.value)});};
  document.querySelector('#scanDuplicates').onclick = async () => { try { await runJob(() => api('/api/v1/duplicate-scan-jobs',{method:'POST',body:JSON.stringify({threshold:Number(slider.value)})})); await appState.refreshCounts(); showDuplicates(); } catch(error){toast(error.message,true);} };
  document.querySelectorAll('[data-open-duplicate]').forEach(node => node.onclick = () => openMediaLightbox({contentUrl: node.dataset.openDuplicate, type: node.dataset.duplicateType || 'image', title: node.dataset.duplicateTitle || 'Preview'}));
  document.querySelectorAll('.open-duplicate-library').forEach(node => node.onclick = libraryLinkClick);
  const runDuplicateAction = async (node, action) => {
    const buttons = [...(node.closest('.panel')?.querySelectorAll('button') || [node])];
    if (buttons.some(btn => btn.disabled)) return;
    buttons.forEach(btn => { btn.disabled = true; });
    try {
      await action();
      await appState.refreshCounts();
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

