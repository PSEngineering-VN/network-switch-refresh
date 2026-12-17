'use strict';
const { emptyConfig, emptyInterface } = require('../../model');
const { classify, normalizeName } = require('./names');

// Terminal noise: CLI prompts ("<SW1>", "[SW1]") and the "---- More ----" pager.
const NOISE = [/^[<\[]\S+[>\]]/, /^-+\s*More\s*-+$/i, /^return$/];
// Credentials: no migration content, and they carry hashes/keys.
const SKIP_HEAD = [
  /^local-user /, /^snmp-agent (community|usm-user)/, /^radius scheme /, /^hwtacacs scheme /, /^super password/,
];

// "1 10 to 20 30" -> [1,10..20,30]; "all" passes through.
function parseComwareVlanList(str) {
  if (str == null) return [];
  const s = String(str).trim().toLowerCase();
  if (s === 'all') return 'all';
  if (!s) return [];
  const tokens = s.split(/\s+/);
  const out = new Set();
  let i = 0;
  while (i < tokens.length) {
    const a = parseInt(tokens[i], 10);
    if (Number.isNaN(a)) { i++; continue; }
    if (tokens[i + 1] === 'to' && tokens[i + 2] != null) {
      const b = parseInt(tokens[i + 2], 10);
      for (let v = Math.min(a, b); v <= Math.max(a, b); v++) out.add(v);
      i += 3;
    } else { out.add(a); i++; }
  }
  return [...out].sort((x, y) => x - y);
}

function maskToPrefix(mask) {
  return mask.split('.').reduce((n, o) => n + ((+o).toString(2).match(/1/g) || []).length, 0);
}

function parseInterface(header, body, bpduProtectionGlobal) {
  const c = classify(header);
  const iface = emptyInterface(c.name, c.kind);
  if (c.kind === 'physical') { iface.position = c.position; iface.uplink = c.uplink; }
  let explicitMode = null;
  let sawAccess = false, sawNative = false, sawAllowed = false;
  let hybridUntagged = null;
  const hybridTagged = [];

  for (const raw of body) {
    const t = raw.trim();
    if (!t) continue;
    let m;
    if (t.startsWith('description ')) iface.description = t.slice(12).trim();
    else if (t === 'shutdown') iface.enabled = false;
    else if (t === 'undo shutdown') iface.enabled = true;
    else if ((m = t.match(/^port link-type (access|trunk|hybrid)$/))) explicitMode = m[1];
    else if ((m = t.match(/^port access vlan (\d+)$/))) { iface.accessVlan = +m[1]; sawAccess = true; }
    else if ((m = t.match(/^port trunk pvid vlan (\d+)$/))) { iface.nativeVlan = +m[1]; sawNative = true; }
    else if ((m = t.match(/^port trunk permit vlan (.+)$/))) {
      const list = m[1].trim() === 'all' ? 'all' : parseComwareVlanList(m[1].replace(/^add\s+/, ''));
      iface.allowedVlans = applyAllowedList(sawAllowed ? iface.allowedVlans : 'all', list);
      sawAllowed = true;
    } else if ((m = t.match(/^port hybrid pvid vlan (\d+)$/))) { iface.nativeVlan = +m[1]; sawNative = true; }
    else if ((m = t.match(/^port hybrid vlan (.+) untagged$/))) { hybridUntagged = parseComwareVlanList(m[1]); }
    else if ((m = t.match(/^port hybrid vlan (.+) tagged$/))) { hybridTagged.push(...parseComwareVlanList(m[1])); }
    else if ((m = t.match(/^voice-vlan (\d+) enable$/))) iface.voiceVlan = +m[1];
    else if (t === 'lldp-based voice') iface.extra.push(t); // sub-command of voice-vlan mode, no canonical field
    else if ((m = t.match(/^port link-aggregation group (\d+)$/))) { iface.lag = m[1]; iface.lagMode = 'static'; }
    else if (t === 'link-aggregation mode dynamic') iface.lagMode = 'active'; // on the Bridge-Aggregation: LACP
    else if (t === 'stp edged-port enable' || t === 'stp edged-port') { iface.edgePort = true; if (bpduProtectionGlobal) iface.bpduGuard = true; }
    else if ((m = t.match(/^speed (\d+|auto)$/))) iface.speed = m[1] === 'auto' ? 'auto' : m[1];
    else if ((m = t.match(/^duplex (full|half|auto)$/))) iface.duplex = m[1];
    else if (t === 'dhcp snooping trust') iface.dhcpSnoopingTrust = true;
    else if (t === 'poe enable') iface.poe = true;
    else if (t === 'undo poe enable') iface.poe = false;
    else if ((m = t.match(/^ip address (\d+\.\d+\.\d+\.\d+) (\d+\.\d+\.\d+\.\d+)$/)) && !iface.ipAddress) {
      iface.ipAddress = `${m[1]}/${maskToPrefix(m[2])}`;
    } else iface.extra.push(t); // stp cost, broadcast-suppression, mac-address, loopback-detection...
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
  } else if (iface.mode === 'hybrid') {
    // Hybrid: untagged VLAN maps to native/access, tagged VLANs map to allowed. Recorded
    // verbatim in extra too, since "hybrid" has no single Cisco/Arista/Aruba equivalent.
    iface.extra.push('hybrid port');
    iface.nativeVlan = hybridUntagged && hybridUntagged !== 'all' && hybridUntagged.length ? hybridUntagged[0] : (sawNative ? iface.nativeVlan : 1);
    iface.allowedVlans = hybridTagged.length ? [...new Set(hybridTagged)].sort((a, b) => a - b) : [];
    iface.mode = 'trunk';
  } else { iface.accessVlan = null; iface.allowedVlans = []; }
  return iface;
}

// Comware emits the full allowed list each time (no incremental "add"/"remove" in a
// single permit statement list), but tolerate a later "... add N" continuation.
function applyAllowedList(current, list) {
  if (list === 'all') return 'all';
  if (current === 'all') return list;
  return [...new Set([...(Array.isArray(current) ? current : []), ...list])].sort((a, b) => a - b);
}

// Group lines into '#'-delimited blocks; each block's first line is the head,
// the rest (1-space indented inside interface/vlan stanzas) is the body.
function blocks(text) {
  const out = [];
  let cur = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    if (raw.trim() === '#') { if (cur.length) out.push(cur); cur = []; continue; }
    if (!raw.trim()) continue;
    cur.push(raw);
  }
  if (cur.length) out.push(cur);
  return out;
}

function parse(text) {
  let src = String(text || '');
  // Terminal captures often hold a partial earlier dump before the real one; keep the last.
  let start = -1;
  const anchor = /^[<\[]\S+[>\]]\s*display current-configuration\s*$/gm;
  let mm;
  while ((mm = anchor.exec(src))) start = mm.index + mm[0].length;
  if (start > 0) src = src.slice(start);

  const cfg = emptyConfig('comware', 'comware7');
  const vlanMap = new Map();
  const ifaces = new Map(); // last definition wins if a capture repeats a stanza
  let bpduProtectionGlobal = false;
  let igmpGlobal = false;
  let dhcpSnoopEnabled = false;

  for (const lines of blocks(src)) {
    const head = lines[0].trim();
    if (NOISE.some((re) => re.test(head))) continue;
    if (SKIP_HEAD.some((re) => re.test(head))) continue; // whole credential block skipped

    let m;
    if ((m = head.match(/^interface (.+)$/))) {
      const body = lines.slice(1);
      const i = parseInterface(m[1], body, bpduProtectionGlobal);
      ifaces.set(`${i.kind}:${i.name}`, i);
      continue;
    }
    if ((m = head.match(/^vlan (.+)$/))) {
      const ids = parseComwareVlanList(m[1]);
      let name = null;
      for (const l of lines.slice(1)) { const nm = l.trim().match(/^name (.+)$/); if (nm) name = nm[1].trim(); }
      const list = ids === 'all' ? [] : ids;
      for (const id of list) if (!vlanMap.has(id) || name) vlanMap.set(id, { id, name: name || (vlanMap.get(id) || {}).name || null });
      continue;
    }

    // Everything else: iterate every line in the block as a top-level statement
    // (Comware groups multiple related globals, e.g. "irf member", into one block).
    for (const raw of lines) {
      const t = raw.trim();
      if (!t || NOISE.some((re) => re.test(t))) continue;
      if (SKIP_HEAD.some((re) => re.test(t))) continue;
      if (/^local-user /.test(t) || /password-hash|hash-value|simple \S+$/.test(t)) continue;

      if ((m = t.match(/^sysname (\S+)$/))) cfg.hostname = m[1];
      else if ((m = t.match(/^irf member (\d+)/))) cfg.stackMembers = Math.max(cfg.stackMembers, +m[1]);
      else if (t === 'dhcp snooping enable') dhcpSnoopEnabled = true;
      else if ((m = t.match(/^dhcp snooping vlan (.+)$/))) { /* carried per-port via trust */ void m; }
      else if (t === 'igmp-snooping' || t === 'igmp-snooping enable') igmpGlobal = true;
      else if (t === 'stp bpdu-protection') bpduProtectionGlobal = true;
      else if ((m = t.match(/^stp mode (rstp|mstp|pvst)$/))) cfg.global.stpMode = m[1];
      else if ((m = t.match(/^ip route-static 0\.0\.0\.0 0(?:\.0\.0\.0)? (\d+\.\d+\.\d+\.\d+)$/))) cfg.global.defaultGateway = cfg.global.defaultGateway || m[1];
      else if ((m = t.match(/^ntp-service unicast-server (\S+)$/))) cfg.global.ntp.push(m[1]);
      else if ((m = t.match(/^info-center loghost (\S+)$/))) cfg.global.syslog.push(m[1]);
      else if ((m = t.match(/^dns server (\S+)$/))) cfg.global.dns.push(m[1]);
      else if ((m = t.match(/^dns domain (\S+)$/))) cfg.global.domain = m[1];
      else if ((m = t.match(/^clock timezone (.+)$/))) cfg.global.timezone = m[1].trim();
      else if (/^irf-port /.test(t) || /^irf-port-configuration active$/.test(t)) cfg.unparsed.push(t);
      else if (t === 'poe enable') { /* global PoE already reflected per-port; ignore duplicate */ }
      else cfg.unparsed.push(t);
    }
  }

  cfg.interfaces = [...ifaces.values()];
  // Members inherit LACP from their Bridge-Aggregation (Comware default without "mode dynamic" is static).
  for (const i of cfg.interfaces) {
    if (i.kind === 'lag') { i.lagMode = i.lagMode || 'static'; continue; }
    const agg = i.lag != null && cfg.interfaces.find((x) => x.kind === 'lag' && x.name === i.lag);
    if (agg && agg.lagMode === 'active') i.lagMode = 'active';
  }
  cfg.vlans = [...vlanMap.values()].sort((a, b) => a.id - b.id);
  cfg.global.dhcpSnooping.enabled = dhcpSnoopEnabled;
  cfg.global.igmpSnooping.enabled = igmpGlobal;
  cfg.global.igmpSnooping.vlans = igmpGlobal ? cfg.vlans.map((v) => v.id) : [];
  for (const i of cfg.interfaces) i.igmpSnooping = igmpGlobal;
  return cfg;
}

module.exports = { parse, parseComwareVlanList, normalizeName };
