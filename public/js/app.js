'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  catalog: null, raw: '', detection: null, source: null,
  targetModel: null, members: 1, target: null, warnings: [], generated: null,
  selected: new Set(),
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

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2200);
}

function setStep(n) {
  document.querySelectorAll('#stepper li').forEach((li) => {
    const s = +li.dataset.step;
    li.classList.toggle('active', s === n);
    li.classList.toggle('done', s < n);
  });
}

function busy(btn, on, label) {
  if (on) { btn.dataset.label = btn.textContent; btn.innerHTML = `<span class="spinner"></span> ${esc(label)}`; btn.disabled = true; }
  else { btn.textContent = btn.dataset.label; btn.disabled = false; }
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

// ---------- init ----------
async function init() {
  state.catalog = await (await api('/api/catalog')).json();
  const samples = await (await api('/api/samples')).json();
  $('sampleSelect').insertAdjacentHTML('beforeend', samples.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''));
  const vOpts = state.catalog.vendors.map((v) => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('');
  $('vendorOverride').insertAdjacentHTML('beforeend', vOpts);
  $('tgtVendor').innerHTML = vOpts;
  fillModels();
}

function fillModels() {
  const v = $('tgtVendor').value;
  $('tgtModel').innerHTML = state.catalog.models.filter((m) => m.vendor === v)
    .map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
  clampMembers();
}

function clampMembers() {
  const m = state.catalog.models.find((x) => x.id === $('tgtModel').value);
  if (!m) return;
  $('tgtMembers').max = m.maxMembers;
  $('tgtMembers').disabled = m.maxMembers === 1;
  if (+$('tgtMembers').value > m.maxMembers) $('tgtMembers').value = m.maxMembers;
}

// ---------- step 1: import ----------
$('sampleSelect').addEventListener('change', async (e) => {
  if (!e.target.value) return;
  $('configText').value = await (await api(`/api/samples/${encodeURIComponent(e.target.value)}`)).text();
});

function readFile(file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => { $('configText').value = r.result; toast(`Loaded ${file.name}`); };
  r.readAsText(file);
}
$('fileInput').addEventListener('change', (e) => readFile(e.target.files[0]));
const dz = $('dropzone');
dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('drag'); readFile(e.dataTransfer.files[0]); });

$('analyzeBtn').addEventListener('click', async () => {
  const btn = $('analyzeBtn');
  $('importError').hidden = true;
  busy(btn, true, 'Analyzing…');
  try {
    state.raw = $('configText').value;
    const data = await (await api('/api/parse', { text: state.raw, vendor: $('vendorOverride').value || undefined })).json();
    state.detection = data.detection;
    state.source = data.config;
    state.target = null;
    state.generated = null;
    renderReview();
    $('p-review').hidden = false;
    $('p-map').hidden = false;
    $('mapBody').hidden = true;
    $('p-output').hidden = true;
    $('tgtHostname').value = state.source.hostname || '';
    setStep(2);
    $('p-review').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    $('importError').textContent = err.message;
    $('importError').hidden = false;
  } finally {
    busy(btn, false);
  }
});

// ---------- step 2: review ----------
function renderReview() {
  const s = state.source, d = state.detection || {};
  const phys = s.interfaces.filter((i) => i.kind === 'physical');
  const card = (k, v, mono) => `<div class="card"><div class="k">${esc(k)}</div><div class="v${mono ? ' mono' : ''}">${esc(v)}</div></div>`;
  $('summaryCards').innerHTML = [
    card('Manufacturer', VENDOR_LABEL[s.vendor] || s.vendor),
    card('Model', s.model || 'Not stated in config'),
    card('Operating system', `${s.os}${s.version ? ` · ${s.version}` : ''}`),
    card('Hostname', s.hostname || '—', true),
    card('Stack members', s.stackMembers),
    card('Ports (configured / total)', `${phys.filter(isConfigured).length} / ${phys.length}`),
    card('Trunks · LAGs', `${phys.filter((p) => p.mode === 'trunk').length} · ${s.interfaces.filter((i) => i.kind === 'lag').length}`),
    card('VLANs · SVIs', `${s.vlans.length} · ${s.interfaces.filter((i) => i.kind === 'svi').length}`),
  ].join('');

  const pct = Math.round((d.score || 0) * 100);
  $('confidence').innerHTML = `<span class="pill ${pct >= 70 ? 'ok' : pct >= 40 ? 'warn' : 'bad'}">Detection confidence ${pct}%</span>`;
  $('evidence').innerHTML = (d.evidence || []).map((e) => `<span class="chip">${esc(e)}</span>`).join('') || '<span class="hint">Vendor chosen manually.</span>';

  const svi = new Map(s.interfaces.filter((i) => i.kind === 'svi').map((i) => [i.accessVlan, i.ipAddress]));
  $('vlanChips').innerHTML = s.vlans.map((v) => `<span class="chip"><b>${v.id}</b>${esc(v.name || '')}${svi.get(v.id) ? ` · ${esc(svi.get(v.id))}` : ''}</span>`).join('') || '<span class="hint">None defined.</span>';

  const g = s.global, chip = (k, v) => `<span class="chip"><b>${esc(k)}</b>${esc(v)}</span>`;
  const snoop = (x) => (x?.enabled ? `on${x.vlans?.length ? ` (VLAN ${formatVlanList(x.vlans)})` : ''}` : 'off');
  $('globalChips').innerHTML = [
    chip('DHCP snooping', snoop(g.dhcpSnooping)), chip('IGMP snooping', snoop(g.igmpSnooping)),
    g.stpMode && chip('STP', g.stpMode), g.defaultGateway && chip('Gateway', g.defaultGateway),
    g.dns?.length && chip('DNS', g.dns.join(', ')), g.ntp?.length && chip('NTP', g.ntp.join(', ')),
    g.syslog?.length && chip('Syslog', g.syslog.join(', ')), g.domain && chip('Domain', g.domain),
  ].filter(Boolean).join('');

  renderSourceTable();
  const un = s.unparsed || [];
  $('unparsedBox').hidden = !un.length;
  $('unparsedSummary').textContent = `${un.length} line(s) not mapped to a field — review manually`;
  $('unparsedLines').textContent = un.join('\n');
}

function renderSourceTable() {
  const only = $('srcConfiguredOnly').checked;
  const phys = state.source.interfaces.filter((i) => i.kind !== 'svi');
  const rows = phys.filter((p) => !only || p.kind !== 'physical' || isConfigured(p));
  $('srcPortCount').textContent = `${rows.length} shown`;
  const yes = (b) => (b ? '✓' : '');
  $('srcTable').innerHTML = `<thead><tr><th>Interface</th><th>Description</th><th>Mode</th><th>VLANs</th><th>LAG</th><th>Speed</th><th>Duplex</th><th>DHCP trust</th><th>IGMP</th><th>Edge</th><th>BPDU guard</th><th>PoE</th><th>State</th></tr></thead><tbody>${
    rows.map((p) => `<tr class="${p.uplink ? 'uplink' : ''}"><td class="mono">${esc(p.kind === 'lag' ? `LAG ${p.lag || p.name}` : p.name)}</td><td>${esc(p.description)}</td><td>${esc(p.mode === 'unknown' ? '' : p.mode)}</td><td class="mono">${esc(vlanCell(p))}</td><td>${esc(p.kind === 'lag' ? p.lagMode || '' : p.lag ? `LAG ${p.lag}` : '')}</td><td>${esc(p.speed || 'auto')}</td><td>${esc(p.duplex || 'auto')}</td><td class="center">${yes(p.dhcpSnoopingTrust)}</td><td class="center">${yes(p.igmpSnooping)}</td><td class="center">${yes(p.edgePort)}</td><td class="center">${yes(p.bpduGuard)}</td><td>${p.poe === false ? 'off' : ''}</td><td>${p.enabled === false ? '<span class="pill bad">shutdown</span>' : ''}</td></tr>`).join('')
  }</tbody>`;
}
$('srcConfiguredOnly').addEventListener('change', renderSourceTable);

// ---------- step 3: map ----------
$('tgtVendor').addEventListener('change', fillModels);
$('tgtModel').addEventListener('change', clampMembers);

$('mapBtn').addEventListener('click', async () => {
  const btn = $('mapBtn');
  busy(btn, true, 'Mapping…');
  try {
    state.targetModel = $('tgtModel').value;
    state.members = +$('tgtMembers').value || 1;
    const data = await (await api('/api/map', { source: state.source, targetModel: state.targetModel, members: state.members })).json();
    state.target = data.target;
    state.warnings = data.warnings;
    state.selected.clear();
    const g = state.target.global;
    $('gDhcp').checked = !!g.dhcpSnooping?.enabled;
    $('gDhcpVlans').value = formatVlanList(g.dhcpSnooping?.vlans || []);
    $('gIgmp').checked = !!g.igmpSnooping?.enabled;
    $('gIgmpVlans').value = formatVlanList(g.igmpSnooping?.vlans || []);
    $('gStp').value = ['rapid-pvst', 'pvst', 'rstp', 'mstp'].includes(g.stpMode) ? g.stpMode : '';
    renderWarnings();
    renderMapTable();
    $('mapBody').hidden = false;
    setStep(3);
  } catch (err) {
    toast(err.message);
  } finally {
    busy(btn, false);
  }
});

function renderWarnings() {
  const w = state.warnings;
  $('mapWarnings').hidden = !w.length;
  $('mapWarnings').innerHTML = `<strong>${w.length} mapping note(s)</strong><ul>${w.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
}

function srcOptions(current) {
  const opts = state.source.interfaces.filter((i) => i.kind === 'physical')
    .map((i) => `<option value="${esc(i.name)}"${i.name === current ? ' selected' : ''}>${esc(i.name)}${i.description ? ` — ${esc(i.description.slice(0, 18))}` : ''}</option>`);
  return `<option value="">— unused —</option>${opts.join('')}`;
}

function renderMapTable() {
  const only = $('mapConfiguredOnly').checked;
  const ifs = state.target.interfaces;
  let shown = 0;
  const cb = (i, f, v) => `<input type="checkbox" data-i="${i}" data-f="${f}"${v ? ' checked' : ''}>`;
  const body = ifs.map((p, i) => {
    if (p.kind !== 'physical' || (only && !isConfigured(p))) return '';
    shown++;
    const m = p.mode;
    return `<tr class="${p.uplink ? 'uplink' : ''}${m === 'unknown' ? ' unused' : ''}">
      <td class="center"><input type="checkbox" data-sel="${esc(p.name)}"${state.selected.has(p.name) ? ' checked' : ''}></td>
      <td><select class="src" data-i="${i}" data-f="sourceName">${srcOptions(p.sourceName)}</select></td>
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
  $('mapTable').innerHTML = `<thead><tr><th><input type="checkbox" id="selAll"></th><th>Source port</th><th>Target port</th><th>Description</th><th>Mode</th><th>Access</th><th>Voice</th><th>Native</th><th>Allowed (trunk)</th><th>LAG</th><th>DHCP trust</th><th>IGMP</th><th>Edge</th><th>BPDU grd</th><th>PoE</th><th>Enabled</th></tr></thead><tbody>${body}</tbody>`;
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

// Move a source port's settings onto a target slot (swapping with whatever row held it).
function fromSource(srcName, slot) {
  const blank = {
    kind: 'physical', description: '', enabled: true, mode: 'unknown', accessVlan: null, nativeVlan: null, voiceVlan: null,
    allowedVlans: [], lag: null, lagMode: null, speed: null, duplex: null, dhcpSnoopingTrust: false, igmpSnooping: true,
    edgePort: false, bpduGuard: false, poe: null, ipAddress: null, extra: [],
  };
  const src = srcName ? state.source.interfaces.find((i) => i.kind === 'physical' && i.name === srcName) : null;
  return { ...(src ? clone(src) : blank), name: slot.name, position: slot.position, uplink: slot.uplink, sourceName: srcName || null };
}

$('mapTable').addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.sel) { if (el.checked) state.selected.add(el.dataset.sel); else state.selected.delete(el.dataset.sel); return; }
  const i = +el.dataset.i, f = el.dataset.f;
  if (Number.isNaN(i) || !f) return;
  const ifs = state.target.interfaces, row = ifs[i];

  if (f === 'sourceName') {
    const prev = row.sourceName, next = el.value || null;
    const other = next ? ifs.findIndex((p, j) => j !== i && p.kind === 'physical' && p.sourceName === next) : -1;
    ifs[i] = fromSource(next, row);
    if (other >= 0) ifs[other] = fromSource(prev, ifs[other]);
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

// Keep LAG interface objects in step with member edits.
function syncLags() {
  const ifs = state.target.interfaces;
  const ids = new Set(ifs.filter((p) => p.kind === 'physical' && p.lag).map((p) => String(p.lag)));
  for (const id of ids) {
    if (!ifs.some((p) => p.kind === 'lag' && String(p.lag) === id)) {
      const member = ifs.find((p) => p.kind === 'physical' && String(p.lag) === id);
      ifs.push({ ...clone(member), kind: 'lag', name: id, lag: id, position: null, uplink: false, description: member.description, lagMode: member.lagMode || 'active', sourceName: null });
    }
  }
}

document.querySelectorAll('[data-bulk]').forEach((b) => b.addEventListener('click', () => {
  if (!state.selected.size) return toast('Select rows first (left checkbox).');
  const [f, v] = b.dataset.bulk.split(':');
  state.target.interfaces.forEach((p) => { if (p.kind === 'physical' && state.selected.has(p.name)) p[f] = v === 'true'; });
  renderMapTable();
  toast(`Updated ${state.selected.size} port(s)`);
}));

function applyGlobals() {
  const g = state.target.global;
  g.dhcpSnooping = { enabled: $('gDhcp').checked, vlans: parseVlanList($('gDhcpVlans').value) || [] };
  const igmpV = parseVlanList($('gIgmpVlans').value);
  g.igmpSnooping = { enabled: $('gIgmp').checked, vlans: igmpV === 'all' ? [] : igmpV };
  g.stpMode = $('gStp').value || null;
  state.target.hostname = $('tgtHostname').value.trim() || state.source.hostname;
}

// ---------- step 4: output ----------
$('generateBtn').addEventListener('click', async () => {
  const btn = $('generateBtn');
  busy(btn, true, 'Generating…');
  try {
    applyGlobals();
    syncLags();
    state.generated = await (await api('/api/generate', { target: state.target, targetModel: state.targetModel, members: state.members })).json();
    const model = state.catalog.models.find((m) => m.id === state.targetModel);
    $('beforeLabel').textContent = `${VENDOR_LABEL[state.source.vendor]} ${state.source.model || state.source.os}`;
    $('afterLabel').textContent = model.label;
    $('beforeCode').innerHTML = highlight(state.raw);
    $('afterCode').innerHTML = highlight(state.generated.text);
    $('p-output').hidden = false;
    setStep(4);
    $('p-output').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    toast(err.message);
  } finally {
    busy(btn, false);
  }
});

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$('copyBtn').addEventListener('click', async () => {
  await navigator.clipboard.writeText(state.generated.text);
  toast('Config copied');
});
$('downloadCfgBtn').addEventListener('click', () => download(new Blob([state.generated.text], { type: 'text/plain' }), state.generated.filename));
$('downloadXlsxBtn').addEventListener('click', async () => {
  const btn = $('downloadXlsxBtn');
  busy(btn, true, 'Building…');
  try {
    applyGlobals();
    const res = await api('/api/export/xlsx', { source: state.source, target: state.target, detection: state.detection, warnings: state.warnings });
    const name = (res.headers.get('Content-Disposition') || '').match(/filename="(.+)"/)?.[1] || 'as-built.xlsx';
    download(await res.blob(), name);
  } catch (err) {
    toast(err.message);
  } finally {
    busy(btn, false);
  }
});

init().catch((err) => { $('importError').textContent = `Failed to load: ${err.message}`; $('importError').hidden = false; });
