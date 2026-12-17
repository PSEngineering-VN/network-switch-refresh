'use strict';
const { emptyConfig, emptyInterface, parseVlanList, maskToPrefix } = require('../../model');
const { normalizeName, classify } = require('./names');
const { detect } = require('./detect');

const ALL_VLANS = Array.from({ length: 4094 }, (_, i) => i + 1);

// Top-level blocks/lines that carry no migration-relevant content.
const NOISE = [
  /^!/, /^end$/, /^Building configuration/, /^Current configuration/, /^Last configuration change/,
  /^NVRAM config last updated/, /^show running-config/i, /^!Command:/, /^!Time:/, /^\S+[#>]\s*show /,
];
const SKIP_BLOCKS = [/^line (con|vty|aux)/, /^crypto pki certificate chain/, /^crypto pki trustpoint/, /^license /, /^switch \d+ provision/];

function toCidr(ip, mask) {
  if (ip.includes('/')) return ip;
  return `${ip}/${maskToPrefix(mask)}`;
}

function applyAllowed(cur, args) {
  const [op, ...rest] = args;
  const list = rest.join(',');
  const full = (v) => (v === 'all' ? ALL_VLANS : v);
  switch (op) {
    case 'all': return 'all';
    case 'none': return [];
    case 'add': {
      const add = parseVlanList(list);
      if (cur === 'all') return 'all';
      return [...new Set([...cur, ...add])].sort((a, b) => a - b);
    }
    case 'remove': {
      const rm = new Set(parseVlanList(list));
      return full(cur).filter((v) => !rm.has(v));
    }
    case 'except': {
      const ex = new Set(parseVlanList(list));
      return ALL_VLANS.filter((v) => !ex.has(v));
    }
    default: return parseVlanList(args.join(','));
  }
}

function normSpeed(args) {
  if (!args.length || args[0] === 'auto') return 'auto';
  return args[0];
}

function parseInterface(header, body, cfg) {
  const name = normalizeName(header);
  const c = classify(name);
  const iface = emptyInterface(c.name, c.kind);
  if (c.kind === 'physical') { iface.position = c.position; iface.uplink = c.uplink; }
  let explicitMode = null;
  let sawAccessVlan = false, sawNative = false, sawAllowed = false, sawIp = false;

  for (const line of body) {
    const t = line.trim();
    const w = t.split(/\s+/);
    let m;
    if (t.startsWith('description ')) iface.description = t.slice(12).trim();
    else if (t === 'shutdown') iface.enabled = false;
    else if (t === 'no shutdown') iface.enabled = true;
    else if (t === 'no switchport') explicitMode = 'routed';
    else if (t === 'switchport') { /* NX-OS: L2 port marker */ }
    else if ((m = t.match(/^switchport mode (access|trunk|dynamic (auto|desirable)|private-vlan .*|dot1q-tunnel)$/))) {
      if (m[1] === 'access' || m[1] === 'trunk') explicitMode = m[1];
      else { explicitMode = 'access'; iface.extra.push(t); }
    } else if ((m = t.match(/^switchport access vlan (\d+)$/))) { iface.accessVlan = +m[1]; sawAccessVlan = true; }
    else if ((m = t.match(/^switchport voice vlan (\d+)$/))) iface.voiceVlan = +m[1];
    else if ((m = t.match(/^switchport trunk native vlan (\d+)$/))) { iface.nativeVlan = +m[1]; sawNative = true; }
    else if ((m = t.match(/^switchport trunk allowed vlan (.+)$/))) {
      iface.allowedVlans = applyAllowed(sawAllowed ? iface.allowedVlans : 'all', m[1].trim().split(/\s+/));
      sawAllowed = true;
    } else if (/^switchport trunk encapsulation /.test(t) || t === 'switchport nonegotiate') { /* implied on targets */ }
    else if ((m = t.match(/^channel-group (\d+)(?: mode (\S+))?/))) {
      iface.lag = m[1];
      const mode = m[2] || 'on';
      iface.lagMode = mode === 'active' || mode === 'passive' ? mode : 'static';
      if (mode === 'desirable' || mode === 'auto') iface.extra.push(`${t} (PAgP mapped to static)`);
    } else if (w[0] === 'speed') iface.speed = normSpeed(w.slice(1));
    else if ((m = t.match(/^duplex (full|half|auto)$/))) iface.duplex = m[1];
    else if (/^spanning-tree (portfast|port type edge)/.test(t) && !/disable/.test(t)) iface.edgePort = true;
    else if (/^spanning-tree bpduguard enable/.test(t)) iface.bpduGuard = true;
    else if (t === 'ip dhcp snooping trust') iface.dhcpSnoopingTrust = true;
    else if (t === 'power inline never') iface.poe = false;
    else if (/^power inline (auto|static|consumption|port)/.test(t)) { if (iface.poe === null) iface.poe = true; if (!/^power inline (auto|static)$/.test(t)) iface.extra.push(t); }
    else if ((m = t.match(/^ip address (\S+)(?: (\d+\.\d+\.\d+\.\d+))?( secondary)?$/)) && m[1] !== 'dhcp') {
      if (m[3] || sawIp) iface.extra.push(t);
      else { iface.ipAddress = toCidr(m[1], m[2]); sawIp = true; }
    } else if (t === 'no ip address') { /* default */ }
    else if (/^vrf (forwarding|member) /.test(t)) {
      if (/mgmt/i.test(t) && iface.kind === 'physical') { iface.kind = 'mgmt'; iface.position = null; iface.uplink = false; }
      iface.extra.push(t);
    } else iface.extra.push(t);
  }

  if (iface.kind === 'lag') iface.lag = iface.name;
  if (iface.kind === 'svi') { iface.accessVlan = +iface.name; iface.mode = 'routed'; return iface; }
  if (iface.kind !== 'physical' && iface.kind !== 'lag') { iface.mode = iface.ipAddress ? 'routed' : 'unknown'; return iface; }

  iface.mode = explicitMode || (cfg.os === 'nx-os' && iface.ipAddress ? 'routed' : 'access');
  if (iface.mode === 'access') {
    if (!sawAccessVlan) iface.accessVlan = 1;
    iface.allowedVlans = [];
  } else if (iface.mode === 'trunk') {
    if (!sawNative) iface.nativeVlan = 1;
    if (!sawAllowed) iface.allowedVlans = 'all';
    iface.accessVlan = null;
  } else {
    iface.accessVlan = null; iface.allowedVlans = [];
  }
  return iface;
}

// Groups lines into top-level statements with their indented children.
function blocks(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const out = [];
  let banner = null;
  for (const raw of lines) {
    if (banner) { if (raw.includes(banner)) banner = null; continue; }
    if (!raw.trim()) continue;
    const bm = raw.match(/^banner \S+ (\^C|\S)/);
    if (bm) {
      const rest = raw.slice(raw.indexOf(bm[1]) + bm[1].length);
      if (!rest.includes(bm[1])) banner = bm[1];
      continue;
    }
    if (/^\s/.test(raw) && out.length) out[out.length - 1].body.push(raw);
    else out.push({ head: raw.trim(), body: [] });
  }
  return out;
}

function parse(text) {
  const det = detect(text);
  const cfg = emptyConfig('cisco', det.os || 'ios');
  const members = new Set();
  const vlanMap = new Map();
  let igmpGlobal = true;
  const igmpExcluded = new Set();
  let sawDefaultRoute = false;

  for (const { head, body } of blocks(text)) {
    const t = head;
    let m;
    if ((m = t.match(/model(?: number)?\s*:\s*(\S+)/i))) { cfg.model = cfg.model || m[1].toUpperCase(); continue; }
    if ((m = t.match(/^cisco ((?:WS-|C9|N\d|IE-)\S+) \(/i))) { cfg.model = cfg.model || m[1].toUpperCase(); continue; }
    if ((m = t.match(/^switch (\d+) provision (\S+)/))) { members.add(+m[1]); cfg.model = cfg.model || m[2].toUpperCase(); continue; }
    if (NOISE.some((re) => re.test(t))) continue;
    if (SKIP_BLOCKS.some((re) => re.test(t))) continue;

    if ((m = t.match(/^(?:hostname|switchname) (\S+)/))) cfg.hostname = m[1].replace(/^"|"$/g, '');
    else if ((m = t.match(/^version (\S+)/))) cfg.version = m[1];
    else if ((m = t.match(/^vlan (\d[\d,\-\s]*)$/))) {
      const ids = parseVlanList(m[1]);
      let name = null;
      for (const l of body) { const nm = l.trim().match(/^name (.+)$/); if (nm) name = nm[1].trim(); }
      for (const id of ids) vlanMap.set(id, { id, name: ids.length === 1 ? name : (name || null) });
    } else if (/^vlan (internal|dot1q|configuration|access-map|filter)/.test(t)) cfg.unparsed.push(t, ...body.map((l) => l.trim()));
    else if ((m = t.match(/^interface (.+)$/))) {
      if (/^range /.test(m[1])) { cfg.unparsed.push(t, ...body.map((l) => l.trim())); continue; }
      cfg.interfaces.push(parseInterface(m[1], body, cfg));
    } else if (t === 'ip dhcp snooping') cfg.global.dhcpSnooping.enabled = true;
    else if ((m = t.match(/^ip dhcp snooping vlan (.+)$/))) {
      const v = parseVlanList(m[1]);
      cfg.global.dhcpSnooping.vlans = [...new Set([...cfg.global.dhcpSnooping.vlans, ...(v === 'all' ? [] : v)])].sort((a, b) => a - b);
    } else if (/^(no )?ip dhcp snooping /.test(t) || t === 'feature dhcp') { /* option-82/database knobs: target defaults apply */ }
    else if (t === 'no ip igmp snooping') igmpGlobal = false;
    else if (t === 'ip igmp snooping') igmpGlobal = true;
    else if ((m = t.match(/^no ip igmp snooping vlan (\d+)$/))) igmpExcluded.add(+m[1]);
    else if (/^ip igmp snooping /.test(t)) { /* per-vlan tuning */ }
    else if ((m = t.match(/^spanning-tree mode (\S+)/))) cfg.global.stpMode = m[1] === 'mst' ? 'mstp' : m[1];
    else if (/^spanning-tree /.test(t)) { /* extend system-id, defaults */ }
    else if ((m = t.match(/^ip default-gateway (\S+)/))) cfg.global.defaultGateway = m[1];
    else if ((m = t.match(/^ip route (?:vrf \S+ )?0\.0\.0\.0(?: 0\.0\.0\.0|\/0) (\d+\.\d+\.\d+\.\d+)/))) {
      if (!/ vrf /.test(t) && !sawDefaultRoute) { cfg.global.defaultGateway = m[1]; sawDefaultRoute = true; }
    } else if ((m = t.match(/^ip name-server (?:vrf \S+ )?(.+)$/))) cfg.global.dns.push(...m[1].split(/\s+/));
    else if ((m = t.match(/^ip domain[ -]name (?:vrf \S+ )?(\S+)$/))) cfg.global.domain = m[1];
    else if (/^(no )?ip domain[ -]lookup/.test(t)) { /* resolver toggle */ }
    else if ((m = t.match(/^ntp server (?:vrf \S+ )?(\S+)/))) cfg.global.ntp.push(m[1]);
    else if ((m = t.match(/^logging (?:host |server )?(?:vrf \S+ )?(\d+\.\d+\.\d+\.\d+)/))) cfg.global.syslog.push(m[1]);
    else if ((m = t.match(/^clock timezone (.+)$/))) cfg.global.timezone = m[1].trim();
    else if (/^feature /.test(t)) { /* NX-OS feature toggles */ }
    else cfg.unparsed.push(t, ...body.map((l) => l.trim()));
  }

  cfg.vlans = [...vlanMap.values()].sort((a, b) => a.id - b.id);
  cfg.stackMembers = Math.max(members.size, ...cfg.interfaces.filter((i) => i.position).map((i) => i.position.member), 1);
  cfg.global.igmpSnooping.enabled = igmpGlobal;
  cfg.global.igmpSnooping.vlans = igmpGlobal ? cfg.vlans.map((v) => v.id).filter((id) => !igmpExcluded.has(id)) : [];
  for (const i of cfg.interfaces) {
    i.igmpSnooping = igmpGlobal && !(i.mode === 'access' && igmpExcluded.has(i.accessVlan));
  }
  return cfg;
}

module.exports = { parse, applyAllowed };
