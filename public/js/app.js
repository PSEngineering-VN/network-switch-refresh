'use strict';

const $ = (id) => document.getElementById(id);
let srcSeq = 0, tgtSeq = 0;
const sampleLoadTokens = {}; // src id -> latest sample-load request token, to discard stale in-flight responses
const state = {
  catalog: null,
  sources: [], // { id, name, raw, detection, config }
  targets: [], // { id, hostname, vendor, modelId, members }
  plan: null,  // { merged, targets: [{spec, target, warnings, unmappedSource}], warnings, unmappedSource }
  planStale: false, // true once sources/targets change after a plan has been built
  activeTarget: 0,
  activeReview: 0,
  selected: new Set(),
  generated: {}, // target index -> {text, filename}
};
const VENDOR_LABEL = { cisco: 'Cisco', fortinet: 'Fortinet', aruba: 'Aruba', arista: 'Arista', juniper: 'Juniper', meraki: 'Meraki', dell: 'Dell', comware: 'HPE Comware', extreme: 'Extreme' };

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (o) => JSON.parse(JSON.stringify(o));

function parseVlanList(str) {
  const s = String(str ?? '').trim().toLowerCase();
  if (s === 'all') return 'all';
  const out = new Set();
  for (const part of s.split(/[,\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const a = +m[1], b = m[2] ? +m[2] : a;
    for (let v = Math.min(a, b); v <= Math.max(a, b) && v <= 4094; v++) out.add(v);
  }
  return [...out].sort((x, y) => x - y);
}
function formatVlanList(list) {
  if (list === 'all') return 'all';
  if (!list?.length) return '';
  const v = [...new Set(list)].sort((a, b) => a - b), parts = [];
  for (let i = 0; i < v.length; i++) {
    let j = i;
    while (j + 1 < v.length && v[j + 1] === v[j] + 1) j++;
    parts.push(j > i ? `${v[i]}-${v[j]}` : `${v[i]}`);
    i = j;
  }
  return parts.join(',');
}
const isConfigured = (p) => p.mode !== 'unknown' || !!p.description || p.enabled === false || !!p.lag;

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { msg = (await res.json()).error || msg; } catch { /* non-JSON */ }
    throw new Error(msg);
  }
  return res;
}

function toast(msg, duration = 3600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), duration);
}

function setStep(n) {
  document.querySelectorAll('#stepper li').forEach((li) => {
    const s = +li.dataset.step;
    li.classList.toggle('active', s === n);
    li.classList.toggle('done', s < n);
  });
}

// Step pills double as back-navigation once a later step has been reached.
const STEP_PANELS = { 1: 'p-import', 2: 'p-review', 3: 'p-map', 4: 'p-output' };
$('stepper').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-step]');
  if (!li || !(li.classList.contains('done') || li.classList.contains('active'))) return;
  const n = +li.dataset.step;
  const panel = $(STEP_PANELS[n]);
  if (!panel || panel.hidden) return;
  setStep(n);
  panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// Once a plan has been built, any further source/target edit invalidates it:
// the mapping/output panels are stale until "Build mapping" runs again.
function markPlanStale() {
  if (!state.plan || state.planStale) return;
  state.planStale = true;
  updateStaleBanners();
}
function updateStaleBanners() {
  $('mapStale').hidden = !state.planStale;
  $('outputStale').hidden = !state.planStale;
  $('generateBtn').disabled = state.planStale;
}

function busy(btn, on, label) {
  if (on) {
    btn.dataset.label = btn.textContent;
    btn.style.minWidth = `${btn.offsetWidth}px`; // hold the button's own width so the row doesn't reflow
    btn.innerHTML = `<span class="spinner"></span> ${esc(label)}`;
    btn.disabled = true;
  } else {
    btn.textContent = btn.dataset.label;
    btn.disabled = false;
    btn.style.minWidth = '';
  }
}

function highlight(text) {
  return text.split('\n').map((l) => {
    const t = l.trim();
    if (/^(!|#|;)/.test(t)) return `<span class="c">${esc(l)}</span>`;
    return esc(l).replace(/^(\s*)(interface|vlan|config|edit|end|next|hostname|trunk|set|switchport|spanning-tree)\b/, '$1<span class="kw">$2</span>');
  }).join('\n');
}

function vlanCell(p) {
  if (p.mode === 'trunk') return `N:${p.nativeVlan ?? 1} T:${p.allowedVlans === 'all' ? 'all' : formatVlanList(p.allowedVlans) || '-'}`;
  if (p.mode === 'access') return `${p.accessVlan ?? 1}${p.voiceVlan ? ` · V${p.voiceVlan}` : ''}`;
  if (p.mode === 'routed') return p.ipAddress || 'routed';
  return '';
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- init ----------
async function init() {
  state.catalog = await (await api('/api/catalog')).json();
  state.samples = await (await api('/api/samples')).json();
  try {
    const v = await (await api('/api/version')).json();
    $('versionTag').textContent = `v${v.version} · ${v.commit}${v.builtAt ? ` · ${v.builtAt.slice(0, 16).replace('T', ' ')} UTC` : ''}`;
    $('versionTag').title = v.builtAt ? `Built ${v.builtAt}` : 'Local development build (no build metadata)';
  } catch { $('versionTag').textContent = 'version unknown'; }
  addSource();
  addTarget();
}

const vendorOptions = () => state.catalog.vendors.map((v) => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('');
const modelOptions = (vendor, selected) => state.catalog.models.filter((m) => m.vendor === vendor)
  .map((m) => `<option value="${esc(m.id)}"${m.id === selected ? ' selected' : ''}>${esc(m.label)}</option>`).join('');

// ---------- step 1: import (N sources) ----------
function addSource() {
  state.sources.push({ id: ++srcSeq, name: `Switch ${state.sources.length + 1}`, raw: '', detection: null, config: null, vendorOverride: '' });
  markPlanStale();
  renderSources();
}
function removeSource(id) {
  state.sources = state.sources.filter((s) => s.id !== id);
  markPlanStale();
  if (!state.sources.length) addSource(); else renderSources();
}

function renderSources() {
  $('sourcesList').innerHTML = state.sources.map((s, idx) => `
    <div class="source-card" data-id="${s.id}">
      <div class="source-card-head">
        <input class="src-name" data-id="${s.id}" data-f="name" value="${esc(s.name)}" placeholder="Switch name">
        ${s.config ? `<span class="pill ok">${esc(VENDOR_LABEL[s.config.vendor] || s.config.vendor)} · ${esc(s.config.model || s.config.os)}</span>` : '<span class="pill">Not analyzed</span>'}
        <button type="button" class="btn btn-secondary btn-sm remove-x" data-remove="${s.id}" ${state.sources.length < 2 ? 'disabled' : ''}>Remove</button>
      </div>
      <div class="dropzone">
        <textarea class="config src-raw" data-id="${s.id}" spellcheck="false" placeholder="Paste switch configuration here, or drag a .txt / .cfg / .conf / .csv / .json file onto this box…">${esc(s.raw)}</textarea>
      </div>
      <div class="row" style="margin-top:0.6rem; justify-content:space-between">
        <div class="row">
          <label class="field"><span>Load sample</span>
            <select class="src-sample" data-id="${s.id}"><option value="">— choose a sample —</option>${state.samples.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('')}</select>
          </label>
          <label class="field"><span>Upload file</span>
            <input type="file" class="src-file" data-id="${s.id}" accept=".txt,.cfg,.conf,.log,.csv,.json,text/plain,text/csv,application/json">
          </label>
          <label class="field"><span>Vendor</span>
            <select class="src-vendor" data-id="${s.id}"><option value="">Auto-detect</option>${s.vendorOverride ? vendorOptions().replace(`value="${esc(s.vendorOverride)}"`, `value="${esc(s.vendorOverride)}" selected`) : vendorOptions()}</select>
          </label>
        </div>
        <button type="button" class="btn btn-secondary src-split" data-id="${s.id}" title="If this paste actually contains more than one switch's config, split it into separate source cards.">Detect multiple switches in this paste</button>
        <button type="button" class="btn btn-primary src-analyze" data-id="${s.id}">Analyze this switch</button>
      </div>
      <div class="notice error src-error" data-id="${s.id}" hidden></div>
    </div>
  `).join('');
}

$('addSourceBtn').addEventListener('click', addSource);

$('sourcesList').addEventListener('click', async (e) => {
  const rm = e.target.closest('[data-remove]');
  if (rm) return removeSource(+rm.dataset.remove);

  const splitBtn = e.target.closest('.src-split');
  if (splitBtn) {
    const id = +splitBtn.dataset.id;
    const raw = document.querySelector(`.src-raw[data-id="${id}"]`).value;
    if (!raw.trim()) return toast('Paste a configuration first.');
    busy(splitBtn, true, 'Checking…');
    try {
      const { chunks } = await (await api('/api/split', { text: raw })).json();
      if (chunks.length < 2) { toast('Only one switch detected in this paste.'); return; }
      const idx = state.sources.findIndex((s) => s.id === id);
      const replacement = chunks.map((c, i) => ({ id: ++srcSeq, name: c.name || `Switch ${idx + i + 1}`, raw: c.text, detection: null, config: null, vendorOverride: '' }));
      state.sources.splice(idx, 1, ...replacement);
      markPlanStale();
      renderSources();
      toast(`Split into ${chunks.length} switches.`);
    } catch (err) {
      console.error(err);
      toast(err.message);
    } finally {
      busy(splitBtn, false);
    }
    return;
  }

  const btn = e.target.closest('.src-analyze');
  if (!btn) return;
  const id = +btn.dataset.id;
  const s = state.sources.find((x) => x.id === id);
  const raw = document.querySelector(`.src-raw[data-id="${id}"]`).value;
  const vendorOverride = document.querySelector(`.src-vendor[data-id="${id}"]`).value;
  s.vendorOverride = vendorOverride;
  const errBox = document.querySelector(`.src-error[data-id="${id}"]`);
  errBox.hidden = true;
  if (!raw.trim()) { errBox.textContent = 'Paste or upload a configuration first.'; errBox.hidden = false; return; }
  busy(btn, true, 'Analyzing…');
  try {
    const data = await (await api('/api/parse', { text: raw, vendor: vendorOverride || undefined })).json();
    s.raw = raw;
    s.detection = data.detection;
    s.config = data.config;
    markPlanStale();
    renderSources();
    const pct = Math.round((data.detection?.score || 0) * 100);
    const portCount = (data.config.interfaces || []).filter((i) => i.kind === 'physical').length;
    if (pct === 0 || portCount === 0) toast(`${s.name}: this vendor doesn't match the pasted config (0% confidence / 0 ports).`);
    else toast(`${s.name}: ${VENDOR_LABEL[s.config.vendor] || s.config.vendor} detected`);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
  } finally {
    busy(btn, false);
  }
});

$('sourcesList').addEventListener('change', (e) => {
  const id = +e.target.dataset.id;
  if (!id) return;
  const s = state.sources.find((x) => x.id === id);
  if (e.target.classList.contains('src-name')) { s.name = e.target.value.trim() || s.name; markPlanStale(); }
  else if (e.target.classList.contains('src-sample')) {
    if (!e.target.value) return;
    const token = (sampleLoadTokens[id] = (sampleLoadTokens[id] || 0) + 1);
    api(`/api/samples/${encodeURIComponent(e.target.value)}`).then((r) => r.text()).then((text) => {
      if (sampleLoadTokens[id] !== token) return; // a newer sample load superseded this one
      s.raw = text;
      document.querySelector(`.src-raw[data-id="${id}"]`).value = text;
      markPlanStale();
    });
  }
});

$('sourcesList').addEventListener('input', (e) => {
  if (e.target.classList.contains('src-raw')) {
    const id = +e.target.dataset.id;
    const s = state.sources.find((x) => x.id === id);
    s.raw = e.target.value;
    if (s.detection || s.config) {
      s.detection = null;
      s.config = null;
      const pill = document.querySelector(`.source-card[data-id="${id}"] .pill`);
      if (pill) { pill.textContent = 'Not analyzed (stale — re-analyze)'; pill.className = 'pill'; }
    }
    markPlanStale();
  }
});

function readFileInto(id, file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => {
    state.sources.find((x) => x.id === id).raw = r.result;
    document.querySelector(`.src-raw[data-id="${id}"]`).value = r.result;
    markPlanStale();
    toast(`Loaded ${file.name}`);
  };
  r.readAsText(file);
}
$('sourcesList').addEventListener('change', (e) => {
  if (e.target.classList.contains('src-file')) readFileInto(+e.target.dataset.id, e.target.files[0]);
});

$('continueToReviewBtn').addEventListener('click', () => {
  const unanalyzed = state.sources.filter((s) => !s.config);
  if (unanalyzed.length) return toast(`Analyze every switch first (${unanalyzed.map((s) => s.name).join(', ')} not done).`);
  state.activeReview = 0;
  renderReview();
  $('p-review').hidden = false;
  $('p-targets').hidden = false;
  setStep(2);
  $('p-review').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// ---------- step 2: review ----------
function renderReview() {
  $('reviewTabs').innerHTML = state.sources.map((s, i) => `<button type="button" class="tab${i === state.activeReview ? ' active' : ''}" data-review-tab="${i}">${esc(s.name)}</button>`).join('');
  const s = state.sources[state.activeReview];
  const d = s.detection || {};
  const phys = s.config.interfaces.filter((i) => i.kind === 'physical');
  const card = (k, v, mono) => `<div class="card"><div class="k">${esc(k)}</div><div class="v${mono ? ' mono' : ''}">${esc(v)}</div></div>`;
  $('summaryCards').innerHTML = [
    card('Manufacturer', VENDOR_LABEL[s.config.vendor] || s.config.vendor),
    card('Model', s.config.model || 'Not stated in config'),
    card('Operating system', `${s.config.os}${s.config.version ? ` · ${s.config.version}` : ''}`),
    card('Hostname', s.config.hostname || '—', true),
    card('Stack members', s.config.stackMembers),
    card('Ports (configured / total)', `${phys.filter(isConfigured).length} / ${phys.length}`),
    card('Trunks · LAGs', `${phys.filter((p) => p.mode === 'trunk').length} · ${new Set([...phys.filter((p) => p.lag).map((p) => String(p.lag)), ...s.config.interfaces.filter((i) => i.kind === 'lag').map((i) => String(i.lag ?? i.name))]).size}`),
    card('VLANs · SVIs', `${s.config.vlans.length} · ${s.config.interfaces.filter((i) => i.kind === 'svi').length}`),
  ].join('');

  const pct = Math.round((d.score || 0) * 100);
  $('confidence').innerHTML = `<span class="pill ${pct >= 70 ? 'ok' : pct >= 40 ? 'warn' : 'bad'}">Detection confidence ${pct}%</span>`;
  $('evidence').innerHTML = (d.evidence || []).map((e) => `<span class="chip">${esc(e)}</span>`).join('') || '<span class="hint">Vendor chosen manually.</span>';

  const svi = new Map(s.config.interfaces.filter((i) => i.kind === 'svi').map((i) => [i.accessVlan, i.ipAddress]));
  $('vlanChips').innerHTML = s.config.vlans.map((v) => `<span class="chip"><b>${v.id}</b>${esc(v.name || '')}${svi.get(v.id) ? ` · ${esc(svi.get(v.id))}` : ''}</span>`).join('') || '<span class="hint">None defined.</span>';

  const g = s.config.global, chip = (k, v) => `<span class="chip"><b>${esc(k)}</b>${esc(v)}</span>`;
  const notCaptured = s.config.vendor === 'meraki';
  const snoop = (x) => (x?.enabled ? `on${x.vlans?.length ? ` (VLAN ${formatVlanList(x.vlans)})` : ''}` : notCaptured ? 'not captured in source' : 'off');
  $('globalChips').innerHTML = [
    chip('DHCP snooping', snoop(g.dhcpSnooping)), chip('IGMP snooping', snoop(g.igmpSnooping)),
    g.stpMode && chip('STP', g.stpMode), g.defaultGateway && chip('Gateway', g.defaultGateway),
    g.dns?.length && chip('DNS', g.dns.join(', ')), g.ntp?.length && chip('NTP', g.ntp.join(', ')),
    g.syslog?.length && chip('Syslog', g.syslog.join(', ')), g.domain && chip('Domain', g.domain),
  ].filter(Boolean).join('');

  renderSourceTable();
  const un = s.config.unparsed || [];
  $('unparsedBox').hidden = !un.length;
  $('unparsedSummary').textContent = `${un.length} line(s) not mapped to a field — review manually`;
  $('unparsedLines').textContent = un.join('\n');
}
$('reviewTabs').addEventListener('click', (e) => {
  const t = e.target.closest('[data-review-tab]');
  if (!t) return;
  state.activeReview = +t.dataset.reviewTab;
  renderReview();
});

function renderSourceTable() {
  const only = $('srcConfiguredOnly').checked;
  const config = state.sources[state.activeReview].config;
  const phys = config.interfaces.filter((i) => i.kind !== 'svi');
  const rows = phys.filter((p) => !only || p.kind !== 'physical' || isConfigured(p));
  const physTotal = phys.filter((p) => p.kind === 'physical').length;
  const physShown = rows.filter((p) => p.kind === 'physical').length;
  $('srcPortCount').textContent = `${physShown} of ${physTotal} ports shown`;
  const yes = (b) => (b ? '✓' : '');
  $('srcTable').innerHTML = `<thead><tr><th>Interface</th><th>Description</th><th>Mode</th><th>VLANs</th><th>LAG</th><th>Speed</th><th>Duplex</th><th>DHCP trust</th><th>IGMP</th><th>Edge</th><th>BPDU guard</th><th>PoE</th><th>State</th></tr></thead><tbody>${
    rows.map((p) => `<tr class="${p.uplink ? 'uplink' : ''}"><td class="mono">${esc(p.kind === 'lag' ? `LAG ${p.lag || p.name}` : p.name)}</td><td>${esc(p.description)}</td><td>${esc(p.mode === 'unknown' ? '' : p.mode)}</td><td class="mono">${esc(vlanCell(p))}</td><td>${esc(p.kind === 'lag' ? p.lagMode || '' : p.lag ? `LAG ${p.lag}` : '')}</td><td>${esc(p.speed || 'auto')}</td><td>${esc(p.duplex || 'auto')}</td><td class="center">${yes(p.dhcpSnoopingTrust)}</td><td class="center">${yes(p.igmpSnooping)}</td><td class="center">${yes(p.edgePort)}</td><td class="center">${yes(p.bpduGuard)}</td><td>${p.poe === false ? 'off' : ''}</td><td>${p.enabled === false ? '<span class="pill bad">shutdown</span>' : ''}</td></tr>`).join('')
  }</tbody>`;
}
$('srcConfiguredOnly').addEventListener('change', renderSourceTable);

// ---------- step 3a: targets (M targets) ----------
function addTarget() {
  const v = state.catalog.vendors[0]?.id;
  state.targets.push({ id: ++tgtSeq, hostname: '', vendor: v, modelId: state.catalog.models.find((m) => m.vendor === v)?.id, members: 1 });
  markPlanStale();
  renderTargets();
}
function removeTarget(id) {
  state.targets = state.targets.filter((t) => t.id !== id);
  markPlanStale();
  if (!state.targets.length) addTarget(); else renderTargets();
}
function renderTargets() {
  $('targetsList').innerHTML = state.targets.map((t, idx) => {
    const model = state.catalog.models.find((m) => m.id === t.modelId);
    return `<div class="target-row" data-id="${t.id}">
      <label class="field"><span>Hostname</span><input class="tgt-hostname" data-id="${t.id}" value="${esc(t.hostname)}" placeholder="switch-${idx + 1} (auto)"></label>
      <label class="field"><span>Vendor</span><select class="tgt-vendor" data-id="${t.id}">${vendorOptions().replace(`value="${esc(t.vendor)}"`, `value="${esc(t.vendor)}" selected`)}</select></label>
      <label class="field"><span>Model</span><select class="tgt-model" data-id="${t.id}">${modelOptions(t.vendor, t.modelId)}</select></label>
      <label class="field"><span>Stack members</span><input type="number" class="tgt-members" data-id="${t.id}" min="1" max="${model?.maxMembers || 1}" value="${t.members}" ${model?.maxMembers === 1 ? 'disabled' : ''} style="width:5rem"></label>
      <button type="button" class="btn btn-secondary btn-sm remove-x" data-remove-target="${t.id}" ${state.targets.length < 2 ? 'disabled' : ''}>Remove</button>
    </div>`;
  }).join('');
}
$('addTargetBtn').addEventListener('click', addTarget);
$('targetsList').addEventListener('click', (e) => {
  const rm = e.target.closest('[data-remove-target]');
  if (rm) removeTarget(+rm.dataset.removeTarget);
});
$('targetsList').addEventListener('change', (e) => {
  const id = +e.target.dataset.id;
  if (!id) return;
  const t = state.targets.find((x) => x.id === id);
  if (e.target.classList.contains('tgt-hostname')) t.hostname = e.target.value.trim() || t.hostname;
  else if (e.target.classList.contains('tgt-vendor')) {
    t.vendor = e.target.value;
    t.modelId = state.catalog.models.find((m) => m.vendor === t.vendor)?.id;
    renderTargets();
  } else if (e.target.classList.contains('tgt-model')) {
    t.modelId = e.target.value;
    renderTargets();
  } else if (e.target.classList.contains('tgt-members')) {
    t.members = +e.target.value || 1;
  }
  markPlanStale();
});
$('targetsList').addEventListener('input', (e) => {
  if (e.target.classList.contains('tgt-hostname')) {
    const id = +e.target.dataset.id;
    state.targets.find((x) => x.id === id).hostname = e.target.value;
    markPlanStale();
  }
});

// ---------- step 3b: build the plan + per-target grid ----------
$('mapBtn').addEventListener('click', async () => {
  const btn = $('mapBtn');
  busy(btn, true, 'Mapping…');
  try {
    const sources = state.sources.map((s) => ({ name: s.name, config: s.config }));
    const targets = state.targets.map((t) => ({ hostname: t.hostname, modelId: t.modelId, members: t.members }));
    state.plan = await (await api('/api/plan', { sources, targets })).json();
    state.planStale = false;
    updateStaleBanners();
    state.activeTarget = 0;
    state.selected.clear();
    state.generated = {};
    renderTargetTabs();
    loadGlobalsForActiveTarget();
    renderPlanWarnings();
    renderMapTable();
    $('p-map').hidden = false;
    $('mapBody').hidden = false;
    setStep(3);
    $('p-map').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    console.error(err);
    toast(err.message);
  } finally {
    busy(btn, false);
  }
});

function renderTargetTabs() {
  $('targetTabs').innerHTML = state.plan.targets.map((t, i) =>
    `<button type="button" class="tab${i === state.activeTarget ? ' active' : ''}" data-target-tab="${i}">${esc(t.target.hostname)}</button>`).join('');
}
$('targetTabs').addEventListener('click', (e) => {
  const t = e.target.closest('[data-target-tab]');
  if (!t) return;
  state.activeTarget = +t.dataset.targetTab;
  state.selected.clear();
  loadGlobalsForActiveTarget();
  renderMapTable();
});

function activeTarget() { return state.plan.targets[state.activeTarget].target; }

function loadGlobalsForActiveTarget() {
  const g = activeTarget().global;
  $('gDhcp').checked = !!g.dhcpSnooping?.enabled;
  $('gDhcpVlans').value = formatVlanList(g.dhcpSnooping?.vlans || []);
  $('gIgmp').checked = !!g.igmpSnooping?.enabled;
  $('gIgmpVlans').value = formatVlanList(g.igmpSnooping?.vlans || []);
  $('gStp').value = ['rapid-pvst', 'pvst', 'rstp', 'mstp'].includes(g.stpMode) ? g.stpMode : '';
  $('tgtHostnameEdit').value = activeTarget().hostname || '';
}

function renderPlanWarnings() {
  const w = state.plan.warnings;
  $('mapWarnings').hidden = !w.length;
  $('mapWarnings').innerHTML = `<strong>${w.length} source-merge note(s)</strong><ul>${w.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
}

function renderTargetScopedWarnings() {
  const w = state.plan.targets[state.activeTarget].warnings;
  $('targetWarnings').hidden = !w.length;
  $('targetWarnings').innerHTML = `<strong>${w.length} mapping note(s) for this target</strong><ul>${w.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
}

// Every physical port across every source, labeled by switch, for the reassignment dropdown.
// Keyed by index within the source's interface list (not by name): stack-member
// parsers don't always prefix the member into the port name, so two interfaces
// can share a name and a name-based key would collide.
// Built once per renderMapTable() call (not once per row — the port list is
// the same for every row, only which option is "selected" differs) to keep
// the mapping page's generated HTML from growing with target-port-count ×
// source-port-count.
function buildSrcOptionsBase() {
  const opts = [];
  for (const s of state.sources) {
    s.config.interfaces.forEach((i, idx) => {
      if (i.kind !== 'physical') return;
      const key = `${s.name}|${idx}`;
      opts.push(`<option value="${esc(key)}">${esc(s.name)} / ${esc(i.name)}${i.description ? ` — ${esc(i.description.slice(0, 16))}` : ''}</option>`);
    });
  }
  return `<option value="">— unused —</option>${opts.join('')}`;
}
function srcOptions(base, current) {
  if (!current) return base;
  const needle = `value="${esc(current)}">`;
  return base.replace(needle, `value="${esc(current)}" selected>`);
}

function renderMapTable() {
  renderTargetScopedWarnings();
  const only = $('mapConfiguredOnly').checked;
  const ifs = activeTarget().interfaces;
  let shown = 0;
  const cb = (i, f, v) => `<input type="checkbox" data-i="${i}" data-f="${f}"${v ? ' checked' : ''}>`;
  const srcOptionsBase = buildSrcOptionsBase();
  const body = ifs.map((p, i) => {
    if (p.kind !== 'physical' || (only && !isConfigured(p))) return '';
    shown++;
    const m = p.mode;
    const current = p.sourceName != null ? `${p.sourceSwitch}|${p.sourceIdx}` : '';
    return `<tr class="${p.uplink ? 'uplink' : ''}${m === 'unknown' ? ' unused' : ''}">
      <td class="center"><input type="checkbox" data-sel="${esc(p.name)}"${state.selected.has(p.name) ? ' checked' : ''}></td>
      <td><select class="src" data-i="${i}" data-f="sourceName">${srcOptions(srcOptionsBase, current)}</select></td>
      <td class="tgt">${esc(p.name)}</td>
      <td><input class="w-md" data-i="${i}" data-f="description" value="${esc(p.description)}"></td>
      <td><select data-i="${i}" data-f="mode">${['access', 'trunk', 'routed', 'unknown'].map((x) => `<option value="${x}"${x === m ? ' selected' : ''}>${x === 'unknown' ? 'unused' : x}</option>`).join('')}</select></td>
      <td><input class="w-xs mono" data-i="${i}" data-f="accessVlan" value="${m === 'access' ? esc(p.accessVlan ?? 1) : ''}"${m === 'access' ? '' : ' disabled'}></td>
      <td><input class="w-xs mono" data-i="${i}" data-f="voiceVlan" value="${esc(p.voiceVlan ?? '')}"${m === 'access' ? '' : ' disabled'}></td>
      <td><input class="w-xs mono" data-i="${i}" data-f="nativeVlan" value="${m === 'trunk' ? esc(p.nativeVlan ?? 1) : ''}"${m === 'trunk' ? '' : ' disabled'}></td>
      <td><input class="w-sm mono" data-i="${i}" data-f="allowedVlans" value="${m === 'trunk' ? esc(p.allowedVlans === 'all' ? 'all' : formatVlanList(p.allowedVlans)) : ''}"${m === 'trunk' ? '' : ' disabled'}></td>
      <td><input class="w-xs mono" data-i="${i}" data-f="lag" value="${esc(p.lag ?? '')}"></td>
      <td class="center">${cb(i, 'dhcpSnoopingTrust', p.dhcpSnoopingTrust)}</td>
      <td class="center">${cb(i, 'igmpSnooping', p.igmpSnooping)}</td>
      <td class="center">${cb(i, 'edgePort', p.edgePort)}</td>
      <td class="center">${cb(i, 'bpduGuard', p.bpduGuard)}</td>
      <td><select data-i="${i}" data-f="poe"><option value=""${p.poe == null ? ' selected' : ''}>default</option><option value="true"${p.poe === true ? ' selected' : ''}>on</option><option value="false"${p.poe === false ? ' selected' : ''}>off</option></select></td>
      <td class="center">${cb(i, 'enabled', p.enabled !== false)}</td>
    </tr>`;
  }).join('');
  $('mapTable').innerHTML = `<thead><tr><th><input type="checkbox" id="selAll"></th><th>Source switch / port</th><th>Target port</th><th>Description</th><th>Mode</th><th>Access</th><th>Voice</th><th>Native</th><th>Allowed (trunk)</th><th>LAG</th><th>DHCP trust</th><th>IGMP</th><th>Edge</th><th>BPDU grd</th><th>PoE</th><th>Enabled</th></tr></thead><tbody>${body}</tbody>`;
  const total = ifs.filter((p) => p.kind === 'physical').length;
  $('mapCount').textContent = `${shown} of ${total} target ports · ${ifs.filter((p) => p.kind === 'physical' && p.sourceName).length} carry source config`;
  $('selAll').addEventListener('change', (e) => {
    document.querySelectorAll('#mapTable [data-sel]').forEach((c) => {
      c.checked = e.target.checked;
      if (c.checked) state.selected.add(c.dataset.sel); else state.selected.delete(c.dataset.sel);
    });
  });
}
$('mapConfiguredOnly').addEventListener('change', renderMapTable);

function findSourcePort(switchName, idx) {
  const s = state.sources.find((x) => x.name === switchName);
  const i = s?.config.interfaces[idx];
  return i && i.kind === 'physical' ? i : null;
}

// Move a source port's settings onto a target slot (swapping with whatever row held it).
function fromSource(switchName, idx, slot) {
  const blank = {
    kind: 'physical', description: '', enabled: true, mode: 'unknown', accessVlan: null, nativeVlan: null, voiceVlan: null,
    allowedVlans: [], lag: null, lagMode: null, speed: null, duplex: null, dhcpSnoopingTrust: false, igmpSnooping: true,
    edgePort: false, bpduGuard: false, poe: null, ipAddress: null, extra: [],
  };
  const src = idx != null ? findSourcePort(switchName, idx) : null;
  return { ...(src ? clone(src) : blank), name: slot.name, position: slot.position, uplink: slot.uplink, sourceName: src?.name || null, sourceSwitch: src ? switchName : null, sourceIdx: src ? idx : null };
}

$('mapTable').addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.sel) { if (el.checked) state.selected.add(el.dataset.sel); else state.selected.delete(el.dataset.sel); return; }
  const i = +el.dataset.i, f = el.dataset.f;
  if (Number.isNaN(i) || !f) return;
  const ifs = activeTarget().interfaces, row = ifs[i];

  if (f === 'sourceName') {
    const [switchName, idxStr] = el.value ? el.value.split('|') : [null, null];
    const srcIdx = idxStr != null ? +idxStr : null;
    const prevKey = row.sourceName != null ? `${row.sourceSwitch}|${row.sourceIdx}` : '';
    const other = el.value ? ifs.findIndex((p, j) => j !== i && p.kind === 'physical' && p.sourceName != null && `${p.sourceSwitch}|${p.sourceIdx}` === el.value) : -1;
    ifs[i] = fromSource(switchName, srcIdx, row);
    if (other >= 0) {
      const [pSwitch, pIdxStr] = prevKey ? prevKey.split('|') : [null, null];
      ifs[other] = fromSource(pSwitch, pIdxStr != null ? +pIdxStr : null, ifs[other]);
    }
    renderMapTable();
    return;
  }
  if (el.type === 'checkbox') row[f] = el.checked;
  else if (f === 'allowedVlans') row[f] = parseVlanList(el.value);
  else if (['accessVlan', 'nativeVlan', 'voiceVlan'].includes(f)) row[f] = el.value.trim() ? Number(el.value) : null;
  else if (f === 'poe') row[f] = el.value === '' ? null : el.value === 'true';
  else if (f === 'lag') row[f] = el.value.trim() || null;
  else row[f] = el.value;

  if (f === 'mode') {
    if (row.mode === 'access' && row.accessVlan == null) row.accessVlan = 1;
    if (row.mode === 'trunk') { if (row.nativeVlan == null) row.nativeVlan = 1; if (!row.allowedVlans?.length) row.allowedVlans = 'all'; }
    renderMapTable();
  }
  if (f === 'lag') syncLags();
});

// Keep LAG interface objects in step with member edits, for the active target only.
function syncLags() {
  const ifs = activeTarget().interfaces;
  const ids = new Set(ifs.filter((p) => p.kind === 'physical' && p.lag).map((p) => String(p.lag)));
  for (const id of ids) {
    if (!ifs.some((p) => p.kind === 'lag' && String(p.lag) === id)) {
      const member = ifs.find((p) => p.kind === 'physical' && String(p.lag) === id);
      ifs.push({ ...clone(member), kind: 'lag', name: id, lag: id, position: null, uplink: false, description: member.description, lagMode: member.lagMode || 'active', sourceName: null, sourceSwitch: null, sourceIdx: null });
    }
  }
}

document.querySelectorAll('[data-bulk]').forEach((b) => b.addEventListener('click', () => {
  if (!state.selected.size) return toast('Select rows first (left checkbox).');
  const [f, v] = b.dataset.bulk.split(':');
  activeTarget().interfaces.forEach((p) => { if (p.kind === 'physical' && state.selected.has(p.name)) p[f] = v === 'true'; });
  renderMapTable();
  toast(`Updated ${state.selected.size} port(s)`);
}));

function applyGlobals() {
  const g = activeTarget().global;
  g.dhcpSnooping = { enabled: $('gDhcp').checked, vlans: parseVlanList($('gDhcpVlans').value) || [] };
  const igmpV = parseVlanList($('gIgmpVlans').value);
  g.igmpSnooping = { enabled: $('gIgmp').checked, vlans: igmpV === 'all' ? [] : igmpV };
  g.stpMode = $('gStp').value || null;
  activeTarget().hostname = $('tgtHostnameEdit').value.trim() || activeTarget().hostname;
}
['gDhcp', 'gDhcpVlans', 'gIgmp', 'gIgmpVlans', 'gStp', 'tgtHostnameEdit'].forEach((id) => $(id).addEventListener('change', applyGlobals));

// ---------- step 4: output (every target) ----------
$('generateBtn').addEventListener('click', async () => {
  const btn = $('generateBtn');
  busy(btn, true, 'Generating…');
  try {
    applyGlobals();
    syncLags();
    for (let idx = 0; idx < state.plan.targets.length; idx++) {
      const { spec, target } = state.plan.targets[idx];
      state.generated[idx] = await (await api('/api/generate', { target, targetModel: spec.modelId, members: spec.members })).json();
    }
    renderOutput();
    $('p-output').hidden = false;
    setStep(4);
    $('p-output').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    console.error(err);
    toast(err.message);
  } finally {
    busy(btn, false);
  }
});

function renderOutput() {
  $('outputTabs').innerHTML = state.plan.targets.map((t, i) =>
    `<button type="button" class="tab${i === state.activeTarget ? ' active' : ''}" data-output-tab="${i}">${esc(t.target.hostname)}</button>`).join('');
  const t = state.plan.targets[state.activeTarget];
  const model = state.catalog.models.find((m) => m.id === t.spec.modelId);
  $('beforeLabel').textContent = state.sources.map((s) => {
    const vendorLabel = VENDOR_LABEL[s.config.vendor];
    const modelStr = s.config.model || s.config.os;
    const label = modelStr.toLowerCase().includes(vendorLabel.toLowerCase()) ? modelStr : `${vendorLabel} ${modelStr}`;
    return `${label} (${s.name})`;
  }).join(' + ');
  $('afterLabel').textContent = `${model.label} (${t.target.hostname})`;
  $('beforeCode').innerHTML = highlight(state.sources.map((s) => `! ---- ${s.name} ----\n${s.raw}`).join('\n\n'));
  $('afterCode').innerHTML = highlight(state.generated[state.activeTarget]?.text || '');
  $('beforeCode').scrollTop = 0;
  $('afterCode').scrollTop = 0;
}
$('outputTabs').addEventListener('click', (e) => {
  const t = e.target.closest('[data-output-tab]');
  if (!t) return;
  state.activeTarget = +t.dataset.outputTab;
  renderOutput();
});

// Briefly swap a button's label to confirm the click did something.
function flashLabel(btn, label) {
  const original = btn.textContent;
  btn.textContent = label;
  clearTimeout(btn._flashT);
  btn._flashT = setTimeout(() => { btn.textContent = original; }, 1400);
}

$('copyBtn').addEventListener('click', async (e) => {
  await navigator.clipboard.writeText(state.generated[state.activeTarget].text);
  flashLabel(e.currentTarget, 'Copied!');
  toast('Config copied');
});
$('downloadCfgBtn').addEventListener('click', (e) => {
  const g = state.generated[state.activeTarget];
  download(new Blob([g.text], { type: 'text/plain' }), g.filename);
  flashLabel(e.currentTarget, 'Downloaded!');
  toast(`Downloaded ${g.filename}`);
});
$('downloadAllCfgBtn').addEventListener('click', (e) => {
  state.plan.targets.forEach((_, idx) => {
    const g = state.generated[idx];
    if (g) setTimeout(() => download(new Blob([g.text], { type: 'text/plain' }), g.filename), idx * 150);
  });
  flashLabel(e.currentTarget, 'Downloaded!');
  toast(`Downloaded ${state.plan.targets.length} config(s)`);
});
$('downloadXlsxBtn').addEventListener('click', async () => {
  const btn = $('downloadXlsxBtn');
  busy(btn, true, 'Building…');
  try {
    applyGlobals();
    const t = state.plan.targets[state.activeTarget];
    const res = await api('/api/export/xlsx', { source: state.plan.merged, target: t.target, warnings: t.warnings });
    const name = (res.headers.get('Content-Disposition') || '').match(/filename="(.+)"/)?.[1] || 'as-built.xlsx';
    download(await res.blob(), name);
    toast(`Downloaded ${name}`);
  } catch (err) {
    console.error(err);
    toast(err.message);
  } finally {
    busy(btn, false);
  }
});

init().catch((err) => { $('importError').textContent = `Failed to load: ${err.message}`; $('importError').hidden = false; });
