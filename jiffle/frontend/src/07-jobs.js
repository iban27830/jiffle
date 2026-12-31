// Background job polling and scan/import monitors.
async function runJob(start, onCreated) {
  const created = await start();
  onCreated?.(created);
  const job = await waitForJob(created.status_url, value => {
    if (value.type === 'source_set_import') renderSetStatus(value);
    else jobStatus.textContent = value.message || `${value.type}: ${value.progress}%`;
  });
  jobStatus.textContent = '';
  return job;
}

function renderSetStatus(current) {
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
  jobStatus.innerHTML = `<span>${esc(name)}: ${esc(phase)} · ${current.progress ?? 0}% · ${processed}/${total}${elapsed}${active}${last}${stopping ? ' · stopping after current post' : ''}</span><button id="stopSetImport" class="status-stop" title="Stop set import" ${stopping ? 'disabled' : ''}><i data-lucide="square"></i></button>`;
  const stop = document.querySelector('#stopSetImport');
  if (stop && !stopping) stop.onclick = async () => { stop.disabled = true; jobStatus.querySelector('span').textContent += ' · stopping after current post'; await api(`/api/v1/set-import-jobs/${current.id}/cancel`, {method:'POST'}); };
  icons();
}

async function monitorSetImport(job) {
  if (!job || monitoredSetJob === job.id) return;
  monitoredSetJob = job.id;
  try {
    let current = job;
    for (;;) {
      renderSetStatus(current);
      const state = await api(`/api/v1/jobs/${job.id}`);
      if (state.status === 'completed' || state.status === 'failed') break;
      current = state;
      await new Promise(resolve => setTimeout(resolve, 700));
    }
  } catch {}
  if (monitoredSetJob === job.id) { monitoredSetJob = null; jobStatus.textContent = ''; refreshCounts(); if (currentView === 'import') showImport(); }
}

async function restoreSetImportMonitor() {
  try {
    const active = await api('/api/v1/set-import-jobs/active');
    if (active.job) monitorSetImport(active.job);
  } catch {}
}

async function monitorCropScan(job) {
  if (!job || monitoredCropJob === job.id) return;
  monitoredCropJob = job.id;
  const render = current => {
    jobStatus.innerHTML = `<span>Crop scan: ${current.progress}% · ${current.scanned ?? 0}/${current.total ?? '?'} · ${current.candidates ?? 0} found</span><button id="stopCropScan" class="status-stop" title="Stop crop scan"><i data-lucide="square"></i></button>`;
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
  if(monitoredCropJob===job.id){monitoredCropJob=null;jobStatus.textContent='';refreshCounts();}
}

async function restoreCropScanMonitor(){try{const active=await api('/api/v1/crop-scan-jobs/active');if(active.job)monitorCropScan(active.job)}catch{}}

async function monitorBackgroundScan(job) {
  if (!job || monitoredBackgroundJob === job.id) return;
  monitoredBackgroundJob = job.id;
  const render = current => {
    jobStatus.innerHTML = `<span>Background scan: ${current.progress ?? 0}% · ${current.scanned ?? 0}/${current.total ?? '?'} · ${current.candidates ?? 0} found</span><button id="stopBackgroundScan" class="status-stop" title="Stop background scan"><i data-lucide="square"></i></button>`;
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
  if(monitoredBackgroundJob===job.id){
    monitoredBackgroundJob=null;
    jobStatus.textContent='';
    if(reloadBackgroundCandidates)reloadBackgroundCandidates();
  }
}

async function restoreBackgroundScanMonitor(){try{const active=await api('/api/v1/background-scan-jobs/active');if(active.job)monitorBackgroundScan(active.job)}catch{}}

