// Provider diagnostics, review verdicts, and toast helpers.
import {esc} from './preferences.js';

// Provider diagnostics and review verdict helpers.
export const diagnosticStageHeadings = {
  metadata: 'Metadata',
  exact_search: 'Exact search (file hash)',
  exact_download: 'Candidate download',
  perceptual_search: 'Similarity search (reverse image)',
};
export const diagnosticStatusLabels = {
  matched: 'matched', no_result: 'no result', network_error: 'network error',
  authorization_error: 'authorization required', unavailable: 'unavailable',
  timeout: 'timed out', skipped: 'skipped', not_configured: 'not configured',
  not_supported: 'not supported',
};
// Sources whose account credentials widen the search: they either need a login
// outright or answer fewer results while anonymous.  Used to explain an empty
// search instead of claiming that nothing exists anywhere.
export const AUTH_CAPABLE_PROVIDERS = new Set(['danbooru','e621','e926','gelbooru','rule34','furaffinity']);
export const ERROR_DIAGNOSTIC_STATUSES = new Set(['network_error','timeout','unavailable','skipped']);
export const diagnosticStatusIcons = {
  matched: 'check-circle', no_result: 'minus-circle', network_error: 'triangle-alert',
  authorization_error: 'key-round', unavailable: 'triangle-alert',
  timeout: 'clock', skipped: 'circle-slash', not_configured: 'key-round',
  not_supported: 'circle-slash',
};
export function diagnosticCapabilities(diagnostics) {
  const list = (Array.isArray(diagnostics) ? diagnostics : []).filter(item => item && item.stage);
  const authProviders = new Set();
  const limitedProviders = new Set();
  const errorProviders = new Set();
  const okProviders = new Set();
  let checked = 0;
  const checkedStatuses = new Set(['matched','no_result','not_configured','authorization_error','network_error','timeout','unavailable','skipped']);
  list.forEach(item => {
    const name = String(item.provider || 'unknown').toLowerCase();
    const status = String(item.status || '');
    const code = String(item.code || '');
    if (checkedStatuses.has(status)) checked += 1;
    if (status === 'matched' || status === 'no_result') okProviders.add(name);
    const authRelated = status === 'authorization_error' || status === 'not_configured'
      || /auth|credential|access_denied/i.test(code);
    if (authRelated) authProviders.add(name);
    else if (status === 'no_result' && item.anonymous && AUTH_CAPABLE_PROVIDERS.has(name)) limitedProviders.add(name);
    const isUnresolvedLink = code === 'import.source_link_unresolved';
    if (!isUnresolvedLink && (
      ERROR_DIAGNOSTIC_STATUSES.has(status)
      || status === 'authorization_error'
      || /candidate_unavailable|hash_mismatch/i.test(code)
    )) {
      errorProviders.add(name);
    }
  });
  return {authProviders, limitedProviders, errorProviders, okProviders, checked};
}
export function sourceBadge(tone, icon, text, title) {
  return `<span class="source-badge source-badge-${tone}" title="${esc(title)}"><i data-lucide="${icon}"></i>${text ? `<span>${esc(text)}</span>` : ''}</span>`;
}
export function providerLabel(providers) {
  // Naming the providers on the badge is what makes a partial search visible at
  // a glance: an icon alone leaves "another source was never checked" hidden
  // until the search log is opened.
  const names = [...providers];
  const shown = names.slice(0, 3).join(', ');
  return names.length > 3 ? `${shown} +${names.length - 3}` : shown;
}
export function reviewCardVerdictBadge({found = false, count = 0, diagnostics = [], outcome = ''} = {}) {
  const caps = diagnosticCapabilities(diagnostics);
  const badges = [];
  if (found) {
    badges.push(sourceBadge('found', 'check-circle', count ? String(count) : '',
      count ? `Source found: ${count} candidate${count === 1 ? '' : 's'} to confirm` : 'Source found'));
  }
  if (caps.errorProviders.size || outcome === 'unavailable') {
    const label = caps.errorProviders.size
      ? `Search incomplete (${[...caps.errorProviders].join(', ')}) — recheck to retry remaining sources.`
      : 'Search could not be completed — recheck to retry.';
    badges.push(sourceBadge('error', 'triangle-alert', '', label));
  } else if (!found && (outcome === 'no_source' || caps.checked || caps.okProviders.size)) {
    badges.push(sourceBadge('none', 'search-x', '',
      'No source found: every configured source was checked.'));
  }
  return badges.join('');
}
export function sourceVerdictBadges({found = false, count = 0, diagnostics = [], outcome = ''} = {}) {
  const caps = diagnosticCapabilities(diagnostics);
  const badges = [];
  if (found) {
    badges.push(sourceBadge('found', 'check-circle', count ? String(count) : '',
      count ? `Source found: ${count} candidate${count === 1 ? '' : 's'} to confirm` : 'Source found'));
  }
  if (caps.authProviders.size) {
    badges.push(sourceBadge('auth', 'key-round', providerLabel(caps.authProviders),
      `Not checked without authorization: ${[...caps.authProviders].join(', ')}. Add credentials in Settings to search them.`));
  } else if (caps.limitedProviders.size) {
    badges.push(sourceBadge('limited', 'shield-question', providerLabel(caps.limitedProviders),
      `Searched anonymously on ${[...caps.limitedProviders].join(', ')}; signing in may find more.`));
  }
  if (caps.errorProviders.size) {
    badges.push(sourceBadge('error', 'triangle-alert', providerLabel(caps.errorProviders),
      `Source error while checking: ${[...caps.errorProviders].join(', ')}. Open the search log for details.`));
  }
  const clean = !found && !caps.errorProviders.size;
  if (clean && (outcome === 'no_source' || caps.okProviders.size || (!caps.authProviders.size && !caps.limitedProviders.size && caps.checked))) {
    badges.push(sourceBadge('none', 'search-x', '',
      'No source found: every configured source was checked.'));
  }
  return badges.join('');
}
export function sourceOutcomeLabel(outcome, diagnostics) {
  const caps = diagnosticCapabilities(diagnostics);
  if (outcome === 'accepted') return 'Source found and verified';
  if (outcome === 'candidates') {
    return caps.errorProviders.size
      ? `Source candidates found · ${providerLabel(caps.errorProviders)} did not finish`
      : 'Source candidates found';
  }
  if (outcome === 'unavailable') return 'Search could not be completed';
  const errors = caps.errorProviders.size > 0;
  if (errors) return `Checked, but ${providerLabel(caps.errorProviders)} did not finish`;
  if (caps.limitedProviders.size) return 'Not found anonymously';
  return 'No source found · every source checked';
}
export function historyDiagnostics(details) {
  const diagnostics = Array.isArray(details.provider_diagnostics) ? details.provider_diagnostics.map(item => ({...item})) : [];
  if (diagnostics.length) return diagnostics;
  return (Array.isArray(details.provider_errors) ? details.provider_errors : []).map(error => ({
    stage: 'provider', provider: error.provider || 'unknown', status: /auth|credential|access/i.test(error.code || '') ? 'authorization_error' : /candidate_(unavailable|hash_mismatch)/i.test(error.code || '') ? 'unavailable' : 'network_error',
    candidate_count: 0, code: error.code, message: error.message, remote_id: error.remote_id,
  }));
}
export function historyDiagnosticSummary(details, diagnostics) {
  const status = details.search_status || details.search_state || details.search_outcome || (diagnostics.some(item => item.status === 'authorization_error') ? 'authorization_error' : diagnostics.some(item => item.status === 'network_error') ? 'network_error' : diagnostics.some(item => item.status === 'unavailable') ? 'candidate_download_failed' : 'no_result');
  const caps = diagnosticCapabilities(diagnostics);
  const tbibDownload = diagnostics.some(item => String(item.provider || '').toLowerCase() === 'tbib' && item.stage === 'exact_download' && item.status === 'unavailable');
  const tbibNetwork = diagnostics.some(item => {
    if (String(item.provider || '').toLowerCase() !== 'tbib') return false;
    return ['network_error', 'timeout', 'skipped'].includes(item.status);
  });
  if (status === 'candidate_download_failed') {
    if (tbibDownload) return 'TBIB returned a post, but the file could not be downloaded';
    const count = Number(details.exact_candidates_checked || 0);
    return count ? `Found ${count} candidates, but none passed verification` : 'A source was found, but its file could not be downloaded';
  }
  if (status === 'authorization_error' || caps.authProviders.size) return 'Source requires authorization';
  if (status === 'network_error' || caps.errorProviders.size) return tbibNetwork ? 'TBIB unavailable over the network' : 'A source was unavailable over the network';
  if (status === 'resolved') return 'Source found and verified';
  if (caps.limitedProviders.size) return 'Exact source not found anonymously - sign in for more';
  return 'Exact source not found';
}
export function historyDiagnosticsHtml(details, item) {
  if (item.event_type === 'import.pending') {
    return '<details class="history-diagnostics"><summary>Provider diagnostics</summary><p>Resolving providers...</p></details>';
  }
  const diagnostics = historyDiagnostics(details);
  if (item.event_type === 'import.failed' && !diagnostics.length) return '';
  if (!diagnostics.length && !details.search_status && !details.search_state && !details.search_outcome) return '';
  const summary = historyDiagnosticSummary(details, diagnostics);
  return `<details class="history-diagnostics"><summary>${esc(summary)}</summary><ul>${diagnosticRowsHtml(diagnostics)}</ul></details>`;
}

export function diagnosticResultCount(item) {
  // A source that was never queried (unsupported, unconfigured, or skipped)
  // has no meaningful result count to show.
  if (['not_supported', 'not_configured', 'skipped'].includes(item.status)) return '';
  const raw = item.raw_count != null ? Number(item.raw_count) : null;
  const threshold = item.min_confidence != null ? Number(item.min_confidence) : null;
  if (raw != null && threshold != null && (raw > 0 || item.status === 'matched')) {
    // A similarity provider can answer with hits that all sit below the kept
    // threshold, so show both numbers instead of a single confusing count.
    const above = item.above_threshold != null ? Number(item.above_threshold) : 0;
    let text = ` · ${raw} found, ${above} at ≥${threshold}%`;
    const kept = Number(item.candidate_count || 0);
    if (kept) text += ` · ${kept} candidate${kept === 1 ? '' : 's'}`;
    return text;
  }
  if (item.candidate_count == null) return '';
  const count = Number(item.candidate_count);
  // Older rows recorded only the raw hit count, so name the kept threshold
  // instead of letting a below-threshold match look like a candidate.
  const hint = item.stage === 'perceptual_search' && item.status === 'matched'
    ? ' (only ≥80% similarity are kept)' : '';
  return ` · ${count} result${count === 1 ? '' : 's'}${hint}`;
}
export function diagnosticRowHtml(row) {
  const status = row.already_checked && row.status === 'no_result'
    ? 'no result (already checked)'
    : (diagnosticStatusLabels[row.status] || row.status || 'unknown');
  const count = row.already_checked ? '' : diagnosticResultCount(row);
  const remote = row.remote_id ? ` · #${esc(row.remote_id)}` : '';
  const confidence = row.confidence != null ? ` · ${Math.round(Number(row.confidence))}%` : '';
  const author = row.author ? ` · by ${esc(row.author)}` : '';
  const technical = row.code ? ` <code>${esc(row.code)}</code>` : '';
  const message = row.message ? `: ${esc(row.message)}` : '';
  const sourceLink = row.source_url
    ? ` · <a href="${esc(row.source_url)}" target="_blank" rel="noopener noreferrer">${esc(row.source_url)}</a>`
    : '';
  const icon = diagnosticStatusIcons[row.status] || 'info';
  return `<li class="diagnostic-row diagnostic-${esc(row.status || 'unknown')}"><i class="diagnostic-icon" data-lucide="${icon}"></i><span><strong>${esc(row.provider || 'unknown')}</strong> · ${esc(status)}${count}${remote}${confidence}${author}${technical}${message}${sourceLink}</span></li>`;
}
export function diagnosticRowsHtml(diagnostics) {
  if (!diagnostics.length) return '<li>No provider diagnostics were recorded.</li>';
  const order = ['metadata', 'exact_search', 'exact_download', 'perceptual_search'];
  const byStage = new Map();
  diagnostics.forEach(item => {
    const stage = item.stage || 'provider';
    if (!byStage.has(stage)) byStage.set(stage, []);
    byStage.get(stage).push(item);
  });
  const stages = [...byStage.keys()].sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia === -1 ? order.length : ia) - (ib === -1 ? order.length : ib);
  });
  return stages.map(stage => {
    const heading = diagnosticStageHeadings[stage] || stage;
    return `<li class="diagnostic-stage">${esc(heading)}</li>`
      + byStage.get(stage).map(diagnosticRowHtml).join('');
  }).join('');
}

export function toast(message, variant = false) {
  const node = document.querySelector('#toast');
  const savebar = document.querySelector('.builder-savebar');
  node.style.bottom = savebar ? `${window.innerHeight-savebar.getBoundingClientRect().top+10}px` : '';
  node.textContent = message;
  const tone = variant === true ? ' error' : variant === 'warn' ? ' warn' : '';
  node.className = `toast visible${tone}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.className = 'toast', 2600);
}

export async function copyTextToClipboard(value) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {}
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  let copied = false;
  try {
    textarea.select();
    copied = document.execCommand('copy');
  } catch {}
  textarea.remove();
  if (!copied) throw new Error('Clipboard access is unavailable.');
}

