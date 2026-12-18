'use strict';
const { emptyConfig, emptyInterface, parseVlanList } = require('../../model');
const { parseCSV } = require('./csv');
const { mapHeaderRow, CANON_TO_HEADER } = require('./columns');

function truthy(v) {
  const s = String(v || '').trim().toLowerCase();
  return s === 'true' || s === 'enabled' || s === 'yes' || s === '1' || s === 'on';
}
function falsy(v) {
  const s = String(v || '').trim().toLowerCase();
  return s === 'false' || s === 'disabled' || s === 'no' || s === '0' || s === 'off';
}

// "1" -> {port:1, module:0, uplink:false}; "1_MA-MOD-4X10G_1" -> module port.
function parsePortId(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d+)(?:_([^_]+)_(\d+))?$/);
  if (!m) return { name: s, port: null, uplink: false };
  const base = +m[1];
  const isModule = !!m[2] && /MA-MOD/i.test(m[2]);
  return { name: s, port: base, uplink: isModule, module: isModule ? 1 : 0 };
}

// "Auto negotiate" | "1 Gigabit full duplex" | "100 Megabit full duplex" | "10 Gigabit full duplex"
function parseLinkNegotiation(raw) {
  const s = String(raw || '').trim();
  if (!s || /^auto/i.test(s)) return { speed: 'auto', duplex: null };
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(Gigabit|Megabit)\b.*?(full|half)?/i);
  if (!m) return { speed: null, duplex: null };
  const mbps = /gigabit/i.test(m[2]) ? Math.round(+m[1] * 1000) : +m[1];
  return { speed: String(mbps), duplex: m[3] ? m[3].toLowerCase() : 'full' };
}

function parse(text) {
  const cfg = emptyConfig('meraki', 'meraki-ms');
  const rows = parseCSV(text);
  if (!rows.length) return cfg;

  const mapped = mapHeaderRow(rows[0]);
  const vlanMap = new Map();
  const memberOf = new Map(); // switch/serial key -> member index
  let hostnamePrefix = null;
  const notesIdx = rows.findIndex((r) => r.length === 1 && r[0].trim() === '');

  const body = notesIdx >= 0 ? rows.slice(1, notesIdx) : rows.slice(1);
  if (notesIdx >= 0) {
    // Trailing "Notes" section (our own generate() output): not port data,
    // never silently dropped, kept for the engineer to read.
    for (const r of rows.slice(notesIdx + 1)) if (r.join('').trim()) cfg.unparsed.push(r.join(','));
  }

  for (const row of body) {
    if (!row.join('').trim()) continue;
    const get = (canon) => {
      const idx = mapped.findIndex((m) => m.canon === canon);
      return idx >= 0 ? (row[idx] || '').trim() : '';
    };
    const unmappedExtras = [];
    mapped.forEach((m, idx) => {
      if (!m.canon && (row[idx] || '').trim() !== '') unmappedExtras.push(`${m.header}: ${row[idx].trim()}`);
    });

    const switchName = get('switch');
    const serial = get('serial');
    const key = serial || switchName || '1';
    if (!memberOf.has(key)) memberOf.set(key, memberOf.size + 1);
    const member = memberOf.get(key);
    if (!hostnamePrefix && switchName) hostnamePrefix = switchName.replace(/-\d+$/, '');

    const portInfo = parsePortId(get('port'));
    const iface = emptyInterface(portInfo.name, 'physical');
    iface.position = { member, module: portInfo.module || 0, port: portInfo.port ?? 0 };
    iface.uplink = !!portInfo.uplink;
    iface.description = get('name');
    // Physical stack-interconnect ports (named by convention, e.g. "stack-link-a")
    // aren't data ports to migrate — the new hardware has its own dedicated
    // stacking cabling/ports, so exclude them from normal port mapping.
    iface.stackLink = /stack.?link/i.test(iface.description);
    iface.enabled = !falsy(get('enabled')); // default true unless explicitly disabled

    const poeRaw = get('poe');
    iface.poe = poeRaw === '' ? null : truthy(poeRaw);

    const type = get('type').toLowerCase();
    const vlanRaw = get('vlan');
    const vlanNum = vlanRaw === '' ? null : parseInt(vlanRaw, 10);
    if (type === 'trunk') {
      iface.mode = 'trunk';
      iface.nativeVlan = vlanNum;
      iface.allowedVlans = parseVlanList(get('allowedVlans') || 'all');
    } else {
      // Meraki MS ports have no L3 routed-port concept on the pure switch-ports
      // CSV; "access" is the only non-trunk type we expect here.
      iface.mode = 'access';
      iface.accessVlan = vlanNum;
    }
    if (vlanNum != null && !vlanMap.has(vlanNum)) vlanMap.set(vlanNum, { id: vlanNum, name: null });

    const voiceRaw = get('voiceVlan');
    if (voiceRaw !== '') {
      const vv = parseInt(voiceRaw, 10);
      if (Number.isFinite(vv)) { iface.voiceVlan = vv; if (!vlanMap.has(vv)) vlanMap.set(vv, { id: vv, name: null }); }
    }

    const rstpOn = truthy(get('rstp')) || get('rstp') === '';
    const guard = get('stpGuard').toLowerCase();
    iface.bpduGuard = guard === 'bpdu guard';
    // Meraki has no explicit "portfast"/admin-edge toggle on this export. We
    // infer edgePort for access ports that have RSTP on and BPDU guard set,
    // the closest equivalent to "this is an end-host edge port" — documented
    // per the task brief, not a Dashboard field.
    iface.edgePort = iface.mode === 'access' && rstpOn && iface.bpduGuard;

    Object.assign(iface, parseLinkNegotiation(get('linkNegotiation')));

    const lag = get('lag');
    if (lag) { iface.lag = lag; iface.lagMode = 'static'; }

    if (get('tags')) unmappedExtras.unshift(`Tags: ${get('tags')}`);
    for (const canon of ['portSchedule', 'isolation', 'trusted', 'udld', 'accessPolicy', 'status', 'mirror', 'lldpCdp']) {
      const v = get(canon);
      if (v) unmappedExtras.push(`${CANON_TO_HEADER[canon]}: ${v}`);
    }
    iface.extra = unmappedExtras;
    iface.sourceSwitch = switchName || null;

    cfg.interfaces.push(iface);
  }

  cfg.hostname = hostnamePrefix || null;
  cfg.stackMembers = memberOf.size || 1;
  cfg.vlans = [...vlanMap.values()].sort((a, b) => a.id - b.id);
  return cfg;
}

module.exports = { parse };
