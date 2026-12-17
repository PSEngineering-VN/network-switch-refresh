'use strict';
const { emptyConfig, emptyInterface, parseVlanList, maskToPrefix } = require('../../model');
const { parseTree, find, val, vals } = require('./tree');
const { lookupModel } = require('./models');

// Top-level blocks the parser understands (anything else is reported in `unparsed`).
const KNOWN_FSW = new Set([
  'system global', 'system interface', 'system dns', 'system ntp', 'log syslogd setting',
  'log syslogd2 setting', 'log syslogd3 setting', 'switch vlan', 'switch interface',
  'switch physical-port', 'switch trunk', 'router static', 'switch stp settings',
  'switch stp instance', 'switch igmp-snooping globals', 'switch global', 'system admin',
]);
const KNOWN_FGT = new Set([
  'system global', 'system interface', 'system dns', 'system ntp', 'log syslogd setting',
  'router static', 'switch-controller managed-switch', 'switch-controller igmp-snooping',
  'switch-controller global', 'switch-controller stp-settings', 'switch-controller lldp-profile',
  'switch-controller qos', 'switch-controller system', 'switch-controller storm-control',
  'switch-controller switch-group', 'switch-controller security-policy 802-1X',
]);

function toCidr(tokens) {
  if (!tokens.length) return null;
  if (tokens[0].includes('/')) return tokens[0];
  if (tokens.length >= 2 && tokens[0] !== '0.0.0.0') return `${tokens[0]}/${maskToPrefix(tokens[1])}`;
  return null;
}

function parseSpeed(s) {
  if (!s) return { speed: null, duplex: null };
  if (s === 'auto') return { speed: 'auto', duplex: 'auto' };
  const m = s.match(/^(\d+)(full|half|auto)?/);
  if (!m) return { speed: null, duplex: null };
  return { speed: m[1], duplex: m[2] || null };
}

const isOn = (v) => typeof v === 'string' && /^enable/.test(v);
const isOff = (v) => typeof v === 'string' && /^disable/.test(v);
const portNum = (name) => { const m = /^port(\d+)$/.exec(name); return m ? +m[1] : null; };

function parse(text) {
  const { root, header, stray } = parseTree(text);
  const managed = find(root, 'switch-controller managed-switch');
  const os = managed ? 'fortigate-fortilink' : 'fortiswitch-os';
  const cfg = emptyConfig('fortinet', os);
  const known = managed ? KNOWN_FGT : KNOWN_FSW;
  for (const c of root.configs) {
    if (known.has(c.name)) continue;
    // A FortiGate carries hundreds of firewall blocks; only report switch-related ones there.
    if (!managed || /^switch/.test(c.name)) cfg.unparsed.push(`config ${c.name}`);
  }
  cfg.unparsed.push(...stray);

  // --- common: system / services ---
  const glob = find(root, 'system global');
  if (val(glob, 'timezone')) cfg.global.timezone = val(glob, 'timezone');
  const dns = find(root, 'system dns');
  for (const k of ['primary', 'secondary']) if (val(dns, k) && val(dns, k) !== '0.0.0.0') cfg.global.dns.push(val(dns, k));
  if (val(dns, 'domain')) cfg.global.domain = val(dns, 'domain');
  const ntp = find(root, 'system ntp');
  for (const e of (find(ntp, 'ntpserver') || { edits: [] }).edits) if (val(e, 'server')) cfg.global.ntp.push(val(e, 'server'));
  if (val(ntp, 'server')) cfg.global.ntp.push(val(ntp, 'server'));
  for (const n of ['', '2', '3', '4']) {
    const s = find(root, `log syslogd${n} setting`);
    if (s && !isOff(val(s, 'status')) && val(s, 'server')) cfg.global.syslog.push(val(s, 'server'));
  }
  // A FortiGate's static routes are the firewall's (WAN etc.), not the switch's.
  for (const e of (managed ? [] : (find(root, 'router static') || { edits: [] }).edits)) {
    const dst = vals(e, 'dst');
    if ((!dst.length || /^0\.0\.0\.0(\/0)?$/.test(dst[0])) && val(e, 'gateway')) cfg.global.defaultGateway = val(e, 'gateway');
  }

  let info = null;
  const vlanName = new Map();
  const dhcpVlans = new Set();
  const igmpVlans = new Set();
  const ports = new Map();
  const lags = [];
  const svis = [];
  const configured = new Set();

  const getPort = (name) => {
    if (!ports.has(name)) {
      const p = emptyInterface(name, 'physical');
      const n = portNum(name);
      if (n != null) p.position = { member: 1, module: 0, port: n };
      p._native = 1; p._allowed = []; p._edgeExplicit = null;
      ports.set(name, p);
    }
    return ports.get(name);
  };

  let resolveList; // tokens -> number[] | 'all'
  let resolveOne; // token -> number | null

  if (!managed) {
    // ---------- FortiSwitchOS standalone ----------
    const hv = header.configVersion || '';
    const hm = hv.match(/^([A-Z0-9]+)-(\d+\.\d+\.\d+)-FW-build(\d+)/);
    if (hm) { info = lookupModel(hm[1]); cfg.version = `${hm[2]} build${hm[3]}`; }
    cfg.hostname = val(glob, 'hostname') || null;
    resolveList = (t) => parseVlanList(t.join(','));
    resolveOne = (t) => (t != null && /^\d+$/.test(t) ? +t : null);

    for (const e of (find(root, 'switch vlan') || { edits: [] }).edits) {
      const id = +e.id;
      if (!id) continue;
      vlanName.set(id, val(e, 'description') || null);
      if (isOn(val(e, 'dhcp-snooping'))) dhcpVlans.add(id);
      if (isOn(val(e, 'igmp-snooping'))) igmpVlans.add(id);
    }
    for (const e of (find(root, 'system interface') || { edits: [] }).edits) {
      const vid = val(e, 'vlanid');
      if (vid) {
        const s = emptyInterface(String(+vid), 'svi');
        s.accessVlan = +vid; s.mode = 'routed';
        s.description = val(e, 'description') || val(e, 'alias') || e.id;
        s.ipAddress = toCidr(vals(e, 'ip'));
        s.enabled = val(e, 'status') !== 'down';
        svis.push(s);
        if (!vlanName.has(+vid)) vlanName.set(+vid, null);
      } else if (e.id === 'mgmt') {
        const m = emptyInterface('mgmt', 'mgmt');
        m.mode = 'routed'; m.ipAddress = toCidr(vals(e, 'ip'));
        svis.push(m);
      }
    }
    const trunks = (find(root, 'switch trunk') || { edits: [] }).edits;
    const trunkNames = new Set(trunks.map((t) => t.id));
    const trunkIfSets = new Map();
    for (const e of (find(root, 'switch interface') || { edits: [] }).edits) {
      if (trunkNames.has(e.id)) { trunkIfSets.set(e.id, e); continue; }
      if (portNum(e.id) == null && !/^(port|__port)/.test(e.id)) { if (e.id !== 'internal') cfg.unparsed.push(`switch interface ${e.id}`); continue; }
      applyPortSets(getPort(e.id), e, resolveList, resolveOne, configured);
    }
    for (const e of (find(root, 'switch physical-port') || { edits: [] }).edits) applyPhysical(getPort(e.id), e);
    let n = 0;
    const used = new Set();
    for (const t of trunks) {
      const digits = (t.id.match(/(\d+)$/) || [])[1];
      let id = digits && !used.has(digits) ? digits : null;
      while (!id) { n++; if (!used.has(String(n))) id = String(n); }
      used.add(id);
      const lag = emptyInterface(id, 'lag');
      lag.lag = id;
      lag._native = 1; lag._allowed = []; lag._edgeExplicit = null;
      lag.lagMode = lagMode(val(t, 'mode'));
      lag.description = val(t, 'description') || (/^trunk\d+$/.test(t.id) ? '' : t.id);
      if (trunkIfSets.has(t.id)) applyPortSets(lag, trunkIfSets.get(t.id), resolveList, resolveOne, configured);
      if (!lag.description && val(trunkIfSets.get(t.id), 'description')) lag.description = val(trunkIfSets.get(t.id), 'description');
      lag._members = vals(t, 'members');
      lags.push(lag);
    }
    if (find(root, 'switch stp settings') || find(root, 'switch stp instance')) cfg.global.stpMode = 'mstp';
    if (find(root, 'switch igmp-snooping globals')) cfg.global.igmpSnooping.enabled = true;
  } else {
    // ---------- FortiGate + FortiLink-managed FortiSwitch ----------
    const nameToId = new Map([['_default', 1], ['default', 1]]);
    for (const e of (find(root, 'system interface') || { edits: [] }).edits) {
      const vid = val(e, 'vlanid');
      if (!vid) continue;
      const id = +vid;
      nameToId.set(e.id, id);
      if (e.id === 'quarantine' || /^(nac_segment|rspan|onboarding)/.test(e.id)) continue;
      vlanName.set(id, e.id);
      if (isOn(val(e, 'switch-controller-dhcp-snooping'))) dhcpVlans.add(id);
      if (isOn(val(e, 'switch-controller-igmp-snooping'))) igmpVlans.add(id);
      const s = emptyInterface(String(id), 'svi');
      s.accessVlan = id; s.mode = 'routed';
      s.description = val(e, 'description') || val(e, 'alias') || e.id;
      s.ipAddress = toCidr(vals(e, 'ip'));
      s.enabled = val(e, 'status') !== 'down';
      s.extra.push('fortigate-gateway: this IP lives on the FortiGate, not the switch');
      svis.push(s);
    }
    resolveOne = (t) => (t == null ? null : nameToId.has(t) ? nameToId.get(t) : /^\d+$/.test(t) ? +t : null);
    resolveList = (t) => t.map(resolveOne).filter((v) => v != null && v !== 4093);

    const switches = managed.edits;
    if (switches.length > 1) cfg.unparsed.push(...switches.slice(1).map((s) => `managed-switch ${s.id} (only the first switch is parsed)`));
    const sw = switches[0];
    if (sw) {
      cfg.hostname = val(sw, 'name') || val(sw, 'description') || val(sw, 'switch-id') || sw.id;
      info = lookupModel(sw.id) || lookupModel(val(sw, 'switch-id'));
      if (val(sw, 'version')) cfg.version = val(sw, 'version');
      let n = 0;
      const used = new Set();
      for (const e of (find(sw, 'ports') || { edits: [] }).edits) {
        if (val(e, 'type') === 'trunk') {
          const digits = (e.id.match(/(\d+)$/) || [])[1];
          let id = digits && !used.has(digits) ? digits : null;
          while (!id) { n++; if (!used.has(String(n))) id = String(n); }
          used.add(id);
          const lag = emptyInterface(id, 'lag');
          lag.lag = id;
          lag._native = 1; lag._allowed = []; lag._edgeExplicit = null;
          lag.lagMode = lagMode(val(e, 'mode'));
          applyPortSets(lag, e, resolveList, resolveOne, configured);
          if (!lag.description) lag.description = /^trunk\d+$/.test(e.id) ? '' : e.id;
          lag._members = vals(e, 'members');
          lags.push(lag);
        } else {
          const p = getPort(e.id);
          applyPortSets(p, e, resolveList, resolveOne, configured);
          applyPhysical(p, e);
        }
      }
    }
    if (find(root, 'switch-controller stp-settings')) cfg.global.stpMode = 'mstp';
  }

  // Materialize every front-panel port of a known model so positional mapping lines up.
  if (info && info.access) {
    for (let i = 1; i <= info.access + info.uplinks; i++) getPort(`port${i}`);
    cfg.model = info.model;
  } else if (info) cfg.model = info.model;

  const nameOf = (id) => vlanName.get(id) || '';
  for (const p of ports.values()) {
    finishMode(p, nameOf, true);
    const n = portNum(p.name);
    p.uplink = info && info.access ? n > info.access : (+p.speed || 0) >= 10000;
  }
  for (const lag of lags) {
    finishMode(lag, nameOf, false);
    for (const m of lag._members) {
      const p = getPort(m);
      p.lag = lag.lag; p.lagMode = lag.lagMode;
      if (!configured.has(p)) {
        for (const k of ['mode', 'accessVlan', 'nativeVlan', 'voiceVlan', 'allowedVlans', 'dhcpSnoopingTrust', 'edgePort']) p[k] = Array.isArray(lag[k]) ? [...lag[k]] : lag[k];
      }
    }
    delete lag._members;
  }

  const allVlans = new Set(vlanName.keys());
  for (const i of [...ports.values(), ...lags]) {
    if (i.accessVlan) allVlans.add(i.accessVlan);
    if (i.nativeVlan) allVlans.add(i.nativeVlan);
    if (i.voiceVlan) allVlans.add(i.voiceVlan);
    if (Array.isArray(i.allowedVlans)) i.allowedVlans.forEach((v) => allVlans.add(v));
  }
  cfg.vlans = [...allVlans].sort((a, b) => a - b).map((id) => ({ id, name: vlanName.get(id) || null }));
  cfg.global.dhcpSnooping = { enabled: dhcpVlans.size > 0, vlans: [...dhcpVlans].sort((a, b) => a - b) };
  cfg.global.igmpSnooping = { enabled: igmpVlans.size > 0 || cfg.global.igmpSnooping.enabled, vlans: [...igmpVlans].sort((a, b) => a - b) };

  const physical = [...ports.values()].sort((a, b) => (portNum(a.name) ?? 1e9) - (portNum(b.name) ?? 1e9) || a.name.localeCompare(b.name));
  cfg.interfaces = [...physical, ...lags, ...svis];
  for (const i of cfg.interfaces) { delete i._native; delete i._allowed; delete i._edgeExplicit; }
  return cfg;
}

function lagMode(m) {
  if (m === 'lacp-active') return 'active';
  if (m === 'lacp-passive') return 'passive';
  return 'static';
}

const HANDLED = new Set([
  'native-vlan', 'vlan', 'allowed-vlans', 'allowed-vlans-all', 'description', 'edge-port', 'stp-bpdu-guard',
  'dhcp-snooping', 'status', 'poe-status', 'speed', 'type', 'mode', 'members', 'untagged-vlans',
]);

function applyPortSets(p, e, resolveList, resolveOne, configured) {
  const s = e.sets;
  if (s['native-vlan'] || s.vlan) { p._native = resolveOne((s['native-vlan'] || s.vlan)[0]) ?? 1; configured.add(p); }
  if (s['allowed-vlans']) { p._allowed = resolveList(s['allowed-vlans']); configured.add(p); }
  if (isOn(val(e, 'allowed-vlans-all'))) { p._allowed = 'all'; configured.add(p); }
  if (s['untagged-vlans']) {
    const u = resolveList(s['untagged-vlans']);
    if (u.length) p.extra.push(`untagged-vlans ${u.join(',')}`);
  }
  if (val(e, 'description')) p.description = val(e, 'description');
  if (s['edge-port']) p._edgeExplicit = isOn(val(e, 'edge-port'));
  if (s['stp-bpdu-guard']) p.bpduGuard = isOn(val(e, 'stp-bpdu-guard'));
  if (s['dhcp-snooping']) p.dhcpSnoopingTrust = val(e, 'dhcp-snooping') === 'trusted';
  if (val(e, 'status') === 'down') p.enabled = false;
  if (s['poe-status']) p.poe = !isOff(val(e, 'poe-status'));
  if (s.speed) Object.assign(p, parseSpeed(val(e, 'speed')));
  for (const [k, v] of Object.entries(s)) if (!HANDLED.has(k)) p.extra.push(`${k} ${v.join(' ')}`.trim());
  for (const l of e.lines) p.extra.push(l);
}

function applyPhysical(p, e) {
  if (val(e, 'status') === 'down') p.enabled = false;
  if (e.sets.speed) Object.assign(p, parseSpeed(val(e, 'speed')));
  if (e.sets['poe-status']) p.poe = !isOff(val(e, 'poe-status'));
  if (!p.description && val(e, 'description')) p.description = val(e, 'description');
  for (const [k, v] of Object.entries(e.sets)) {
    if (!HANDLED.has(k) && !p.extra.includes(`${k} ${v.join(' ')}`.trim())) p.extra.push(`${k} ${v.join(' ')}`.trim());
  }
}

// FortiSwitch has no access/trunk keyword: derive it from native + allowed VLANs.
function finishMode(p, nameOf, allowVoice) {
  const native = p._native ?? 1;
  const allowed = p._allowed === 'all' ? 'all' : (p._allowed || []).filter((v) => v !== native);
  if (allowed === 'all') {
    p.mode = 'trunk'; p.nativeVlan = native; p.allowedVlans = 'all';
  } else if (!allowed.length) {
    p.mode = 'access'; p.accessVlan = native; p.allowedVlans = [];
  } else if (allowVoice && allowed.length === 1 && /voice|voip|phone/i.test(nameOf(allowed[0]))) {
    p.mode = 'access'; p.accessVlan = native; p.voiceVlan = allowed[0]; p.allowedVlans = [];
  } else {
    p.mode = 'trunk'; p.nativeVlan = native; p.allowedVlans = allowed;
  }
  p.edgePort = p._edgeExplicit != null ? p._edgeExplicit : p.mode === 'access';
}

module.exports = { parse };
