'use strict';
const { emptyConfig, emptyInterface, parseVlanList } = require('../../model');
const { applyAllowed } = require('../cisco/parse');
const { classify } = require('./names');

const NOISE = [/^!/, /^end$/, /^\S+[#>]/, /^Command: /];
// Credentials and management-plane blocks: no migration content, and they carry hashes/keys.
const SKIP = [
  /^username /, /^enable (secret|password)/, /^snmp-server (user|engineID|community)/, /^aaa /, /^no aaa root/,
  /^management (api|ssh|telnet|console|security)/, /^daemon /, /^boot /, /^transceiver /,
];

// "forced 1000full" | "100full" | "40gfull" | "auto" | "auto 1000full" -> {speed, duplex}
function parseSpeed(args) {
  const a = args.filter((x) => x !== 'forced');
  const last = a[a.length - 1];
  if (!last || last === 'auto') return { speed: 'auto', duplex: null };
  const m = last.match(/^(\d+(?:\.\d+)?)(g)?(full|half)?$/i);
  if (!m) return { speed: last, duplex: null };
  const mbps = m[2] ? Math.round(+m[1] * 1000) : +m[1];
  return { speed: String(mbps), duplex: m[3] ? m[3].toLowerCase() : null };
}

function parseInterface(header, body) {
  const c = classify(header);
  const iface = emptyInterface(c.name, c.kind);
  if (c.kind === 'physical') { iface.position = c.position; iface.uplink = c.uplink; }
  let explicitMode = null;
  let sawAccess = false, sawNative = false, sawAllowed = false;

  for (const line of body) {
    const t = line.trim();
    const w = t.split(/\s+/);
    let m;
    if (t.startsWith('description ')) iface.description = t.slice(12).trim();
    else if (t === 'shutdown') iface.enabled = false;
    else if (t === 'no shutdown') iface.enabled = true;
    else if (t === 'no switchport') explicitMode = 'routed';
    else if ((m = t.match(/^switchport mode (access|trunk)(?: phone)?$/))) explicitMode = m[1];
    else if (/^switchport mode /.test(t)) { explicitMode = 'access'; iface.extra.push(t); }
    else if ((m = t.match(/^switchport access vlan (\d+)$/))) { iface.accessVlan = +m[1]; sawAccess = true; }
    else if ((m = t.match(/^switchport phone vlan (\d+)$/))) iface.voiceVlan = +m[1];
    else if ((m = t.match(/^switchport trunk native vlan (\d+)$/))) { iface.nativeVlan = +m[1]; sawNative = true; }
    else if ((m = t.match(/^switchport trunk allowed vlan (.+)$/))) {
      iface.allowedVlans = applyAllowed(sawAllowed ? iface.allowedVlans : 'all', m[1].trim().split(/\s+/));
      sawAllowed = true;
    } else if ((m = t.match(/^channel-group (\d+)(?: mode (\S+))?/))) {
      iface.lag = m[1];
      const mode = m[2] || 'on';
      iface.lagMode = mode === 'active' || mode === 'passive' ? mode : 'static';
    } else if (w[0] === 'speed') Object.assign(iface, parseSpeed(w.slice(1)));
    else if (/^spanning-tree (portfast|port type edge)/.test(t) && !/disable|network/.test(t)) iface.edgePort = true;
    else if (/^spanning-tree bpduguard enable/.test(t)) iface.bpduGuard = true;
    else if (t === 'ip dhcp snooping trust') iface.dhcpSnoopingTrust = true;
    else if (t === 'poe disabled') iface.poe = false;
    else if ((m = t.match(/^ip address (\d+\.\d+\.\d+\.\d+\/\d+)$/)) && !iface.ipAddress) iface.ipAddress = m[1];
    else iface.extra.push(t); // mlag N, trunk group, no autostate, vrf, secondary IPs...
  }

  if (iface.kind === 'lag') iface.lag = iface.name;
  if (iface.kind === 'svi') { iface.accessVlan = +iface.name; iface.mode = 'routed'; return iface; }
  if (iface.kind !== 'physical' && iface.kind !== 'lag') { iface.mode = iface.ipAddress ? 'routed' : 'unknown'; return iface; }

  iface.mode = explicitMode || 'access';
  if (iface.mode === 'access') { if (!sawAccess) iface.accessVlan = 1; iface.allowedVlans = []; }
  else if (iface.mode === 'trunk') {
    if (!sawNative) iface.nativeVlan = 1;
    if (!sawAllowed) iface.allowedVlans = 'all';
    iface.accessVlan = null;
  } else { iface.accessVlan = null; iface.allowedVlans = []; }
  return iface;
}

function blocks(text) {
  const out = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    if (!raw.trim()) continue;
    if (/^\s/.test(raw) && out.length) out[out.length - 1].body.push(raw);
    else out.push({ head: raw.trim(), body: [] });
  }
  return out;
}

function parse(text) {
  let src = String(text || '');
  // Terminal captures often hold other show output or a partial earlier dump; keep the last full one.
  const start = src.lastIndexOf('! Command: show running-config');
  if (start > 0) src = src.slice(start);

  const cfg = emptyConfig('arista', 'eos');
  const vlanMap = new Map();
  const ifaces = new Map(); // last definition wins if a capture repeats a stanza
  let igmpGlobal = true;
  const igmpExcluded = new Set();

  for (const { head: t, body } of blocks(src)) {
    let m;
    if ((m = t.match(/^! device: \S+ \(([^,]+), EOS-([^)\s]+)\)/))) { cfg.model = m[1].trim(); cfg.version = m[2]; continue; }
    if (NOISE.some((re) => re.test(t)) || SKIP.some((re) => re.test(t))) continue;

    if ((m = t.match(/^hostname (\S+)/))) cfg.hostname = m[1];
    else if ((m = t.match(/^vlan (\d[\d,\-]*)$/))) {
      let name = null;
      for (const l of body) { const nm = l.trim().match(/^name (.+)$/); if (nm) name = nm[1].trim(); }
      for (const id of parseVlanList(m[1])) vlanMap.set(id, { id, name });
    } else if ((m = t.match(/^interface (.+)$/))) {
      const i = parseInterface(m[1], body);
      ifaces.set(`${i.kind}:${i.name}`, i);
    } else if (t === 'ip dhcp snooping') cfg.global.dhcpSnooping.enabled = true;
    else if ((m = t.match(/^ip dhcp snooping vlan (.+)$/))) {
      const v = parseVlanList(m[1]);
      cfg.global.dhcpSnooping.vlans = v === 'all' ? [] : v;
    } else if (t === 'no ip igmp snooping') igmpGlobal = false;
    else if ((m = t.match(/^no ip igmp snooping vlan (\d+)$/))) igmpExcluded.add(+m[1]);
    else if ((m = t.match(/^spanning-tree mode (\S+)/))) cfg.global.stpMode = m[1] === 'mstp' ? 'mstp' : m[1] === 'rstp' ? 'rstp' : m[1];
    else if (/^(no )?spanning-tree /.test(t)) { /* priorities, per-vlan disables */ }
    else if ((m = t.match(/^ip route (?:vrf \S+ )?0\.0\.0\.0\/0 (\d+\.\d+\.\d+\.\d+)/)) && !/ vrf /.test(t)) cfg.global.defaultGateway = cfg.global.defaultGateway || m[1];
    else if ((m = t.match(/^ip name-server (?:vrf \S+ )?(.+)$/))) cfg.global.dns.push(...m[1].split(/\s+/));
    else if ((m = t.match(/^(?:dns domain|ip domain-name) (\S+)$/))) cfg.global.domain = m[1];
    else if ((m = t.match(/^ntp server (?:vrf \S+ )?(\S+)/))) cfg.global.ntp.push(m[1]);
    else if ((m = t.match(/^logging (?:vrf \S+ )?host (\S+)/))) cfg.global.syslog.push(m[1]);
    else if ((m = t.match(/^clock timezone (\S+)$/))) cfg.global.timezone = m[1];
    else if (/^(no )?ip routing$/.test(t)) { /* L3 forwarding toggle */ }
    else cfg.unparsed.push(t, ...body.map((l) => l.trim()));
  }

  cfg.interfaces = [...ifaces.values()];
  cfg.vlans = [...vlanMap.values()].sort((a, b) => a.id - b.id);
  cfg.global.igmpSnooping.enabled = igmpGlobal;
  cfg.global.igmpSnooping.vlans = igmpGlobal ? cfg.vlans.map((v) => v.id).filter((id) => !igmpExcluded.has(id)) : [];
  for (const i of cfg.interfaces) i.igmpSnooping = igmpGlobal && !(i.mode === 'access' && igmpExcluded.has(i.accessVlan));
  return cfg;
}

module.exports = { parse, parseSpeed };
