// Background job polling and scan/import monitors.
import {api} from '../api.js';
import {formatDuration} from '../time.js';
import {waitForJob} from './core.js';
import {showImport} from './import-view.js';
import {esc, icons} from './preferences.js';
import {appState} from './state.js';

// Background job polling and scan/import monitors.
export async function runJob(start, onCreated) {
  const created = await start();
  onCreated?.(created);
  const job = await waitForJob(created.status_url, value => {
    if (value.type === 'source_set_import') renderSetStatus(value);
    else appState.jobStatus.textContent = value.message || `${value.type}: ${value.progress}%`;
  });
  appState.jobStatus.textContent = '';
  return job;
}

export function renderSetStatus(current) {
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
  appState.jobStatus.innerHTML = `<span>${esc(name)}: ${esc(phase)} · ${current.progress ?? 0}% · ${processed}/${total}${elapsed}${active}${last}${stopping ? ' · stopping after current post' : ''}</span><button id="stopSetImport" class="status-stop" title="Stop set import" ${stopping ? 'disabled' : ''}><i data-lucide="square"></i></button>`;
  const stop = document.querySelector('#stopSetImport');
  if (stop && !stopping) stop.onclick = async () => { stop.disabled = true; appState.jobStatus.querySelector('span').textContent += ' · stopping after current post'; await api(`/api/v1/set-import-jobs/${current.id}/cancel`, {method:'POST'}); };
  icons();
}

export async function monitorSetImport(job) {
  if (!job || appState.monitoredSetJob === job.id) return;
  appState.monitoredSetJob = job.id;
  try {
    let current = job;
    for (;;) {
      renderSetStatus(current);
      const jobData = await api(`/api/v1/jobs/${job.id}`);
      if (jobData.status === 'completed' || jobData.status === 'failed') break;
      current = jobData;
      await new Promise(resolve => setTimeout(resolve, 700));
    }
  } catch {}
  if (appState.monitoredSetJob === job.id) { appState.monitoredSetJob = null; appState.jobStatus.textContent = ''; appState.refreshCounts(); if (appState.currentView === 'import') showImport(); }
}

export async function restoreSetImportMonitor() {
  try {
    const active = await api('/api/v1/set-import-jobs/active');
    if (active.job) monitorSetImport(active.job);
  } catch {}
}

export async function monitorCropScan(job) {
  if (!job || appState.monitoredCropJob === job.id) return;
  appState.monitoredCropJob = job.id;
  const render = current => {
    appState.jobStatus.innerHTML = `<span>Crop scan: ${current.progress}% · ${current.scanned ?? 0}/${current.total ?? '?'} · ${current.candidates ?? 0} found</span><button id="stopCropScan" class="status-stop" title="Stop crop scan"><i data-lucide="square"></i></button>`;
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
  if(appState.monitoredCropJob===job.id){appState.monitoredCropJob=null;appState.jobStatus.textContent='';appState.refreshCounts();}
}

export async function restoreCropScanMonitor(){try{const active=await api('/api/v1/crop-scan-jobs/active');if(active.job)monitorCropScan(active.job)}catch{}}

export async function monitorBackgroundScan(job) {
  if (!job || appState.monitoredBackgroundJob === job.id) return;
  appState.monitoredBackgroundJob = job.id;
  const render = current => {
    appState.jobStatus.innerHTML = `<span>Background scan: ${current.progress ?? 0}% · ${current.scanned ?? 0}/${current.total ?? '?'} · ${current.candidates ?? 0} found</span><button id="stopBackgroundScan" class="status-stop" title="Stop background scan"><i data-lucide="square"></i></button>`;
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
  if(appState.monitoredBackgroundJob===job.id){
    appState.monitoredBackgroundJob=null;
    appState.jobStatus.textContent='';
    if(appState.reloadBackgroundCandidates)appState.reloadBackgroundCandidates();
  }
}

export async function restoreBackgroundScanMonitor(){try{const active=await api('/api/v1/background-scan-jobs/active');if(active.job)monitorBackgroundScan(active.job)}catch{}}
