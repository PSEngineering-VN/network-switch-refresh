'use strict';
const { emptyConfig, emptyInterface, parseVlanList } = require('../../model');
const { applyAllowed } = require('../cisco/parse');
const { classify } = require('./names');

const NOISE = [/^!/, /^end$/, /^\S+[#>]/, /^Interface\s+IP-Address/i];
// Credentials and AAA key material: no migration content, and they carry hashes/keys.
const SKIP = [
  /^username /, /^enable password/, /^snmp-server (community|user|engineID)/,
  /^radius-server (key|host)/, /^tacacs-server (key|host)/, /^aaa /,
];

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
    else if ((m = t.match(/^switchport mode (access|trunk)$/))) explicitMode = m[1];
    else if ((m = t.match(/^switchport access vlan (\d+)$/))) {
      // On OS10 this sets the untagged VLAN: accessVlan in access mode, nativeVlan in trunk mode.
      if (explicitMode === 'trunk') { iface.nativeVlan = +m[1]; sawNative = true; }
      else { iface.accessVlan = +m[1]; sawAccess = true; }
    } else if ((m = t.match(/^switchport trunk allowed vlan (.+)$/))) {
      iface.allowedVlans = applyAllowed(sawAllowed ? iface.allowedVlans : 'all', m[1].trim().split(/\s+/));
      sawAllowed = true;
    } else if ((m = t.match(/^channel-group (\d+)(?: mode (\S+))?/))) {
      iface.lag = m[1];
      const mode = m[2] || 'on';
      iface.lagMode = mode === 'active' || mode === 'passive' ? mode : 'static';
    } else if ((m = t.match(/^speed (\d+)$/))) iface.speed = m[1];
    else if (/^spanning-tree port type edge/.test(t)) iface.edgePort = true;
    else if (/^spanning-tree bpduguard enable/.test(t)) iface.bpduGuard = true;
    else if (t === 'ip dhcp snooping trust') iface.dhcpSnoopingTrust = true;
    else if ((m = t.match(/^ip address (\d+\.\d+\.\d+\.\d+\/\d+)$/)) && !iface.ipAddress) iface.ipAddress = m[1];
    else iface.extra.push(t); // vlt-port-channel N, mtu, flowcontrol, discovery-interface...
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
  const start = src.lastIndexOf('show running-configuration');
  if (start > 0) src = src.slice(src.indexOf('\n', start) + 1);

  const cfg = emptyConfig('dell', 'os10');
  const vlanMap = new Map();
  const ifaces = new Map(); // last definition wins if a capture repeats a stanza
  const seenVlanIds = new Set();

  for (const { head: t, body } of blocks(src)) {
    let m;
    if ((m = t.match(/^! Version (\S+)/))) { cfg.version = m[1]; continue; }
    if (NOISE.some((re) => re.test(t)) || SKIP.some((re) => re.test(t))) continue;

    if ((m = t.match(/^hostname (\S+)/))) cfg.hostname = m[1];
    else if ((m = t.match(/^interface (.+)$/))) {
      const i = parseInterface(m[1], body);
      if (i.kind === 'svi' && i.accessVlan != null) {
        // "interface vlanN" both creates the VLAN and (with an IP) is its SVI; description doubles as the name.
        seenVlanIds.add(i.accessVlan);
        vlanMap.set(i.accessVlan, { id: i.accessVlan, name: i.description || null });
        if (!i.ipAddress) continue;
      }
      ifaces.set(`${i.kind}:${i.name}`, i);
    } else if (t === 'ip dhcp snooping') cfg.global.dhcpSnooping.enabled = true;
    else if ((m = t.match(/^ip dhcp snooping vlan (.+)$/))) {
      const v = parseVlanList(m[1]);
      cfg.global.dhcpSnooping.vlans = v === 'all' ? [] : v;
    } else if ((m = t.match(/^spanning-tree mode (\S+)/))) {
      cfg.global.stpMode = m[1] === 'mst' ? 'mstp' : m[1] === 'pvst' ? 'pvst' : m[1];
    } else if (/^(no )?spanning-tree /.test(t)) { /* priorities, per-vlan disables */ }
    else if ((m = t.match(/^ip route 0\.0\.0\.0\/0 (\d+\.\d+\.\d+\.\d+)/))) cfg.global.defaultGateway = cfg.global.defaultGateway || m[1];
    else if ((m = t.match(/^ip name-server (.+)$/))) cfg.global.dns.push(...m[1].split(/\s+/));
    else if ((m = t.match(/^ip domain-name (\S+)$/))) cfg.global.domain = m[1];
    else if ((m = t.match(/^ntp server (\S+)/))) cfg.global.ntp.push(m[1]);
    else if ((m = t.match(/^logging server (\S+)/))) cfg.global.syslog.push(m[1]);
    else if ((m = t.match(/^clock timezone (\S+)$/))) cfg.global.timezone = m[1];
    else if (t.startsWith('vlt-domain')) cfg.unparsed.push(t, ...body.map((l) => l.trim()));
    else cfg.unparsed.push(t, ...body.map((l) => l.trim()));
  }

  cfg.interfaces = [...ifaces.values()];
  cfg.vlans = [...vlanMap.values()].sort((a, b) => a.id - b.id);
  cfg.global.igmpSnooping.enabled = false;
  return cfg;
}

module.exports = { parse };
