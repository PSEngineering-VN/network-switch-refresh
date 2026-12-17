'use strict';
const { emptyConfig, emptyInterface } = require('../../model');
const { braceToSet } = require('./brace-to-set');
const { classify } = require('./names');
const { detect } = require('./detect');
const { parseMist } = require('./parse-mist');

// Credentials and other management-plane secrets: skipped entirely, never
// surfaced in unparsed (they carry hashes/keys).
const SKIP = [
  /^set system login user /,
  /^set system root-authentication/,
  /^set snmp community /,
  /^set snmp v3 (usm|vacm)/,
  /\bsecret\s+"/,
  /^set system (radius-server|tacplus-server) \S+ secret/,
];

function stripQuotes(s) {
  return s == null ? s : s.replace(/^"(.*)"$/, '$1');
}

// Tokenizes a Junos statement, keeping quoted strings and "[a b c]" wildcard
// lists together as single tokens.
function tokenize(s) {
  const out = [];
  const re = /"[^"]*"|\[[^\]]*\]|\S+/g;
  let m;
  while ((m = re.exec(s))) out.push(m[0]);
  return out;
}

// "[DATA VOICE]" / "[ge-0/0/1-24]" -> ['DATA','VOICE'] ; bare token -> [token]
function expandBracketList(tok) {
  if (tok.startsWith('[') && tok.endsWith(']')) return tok.slice(1, -1).trim().split(/\s+/).filter(Boolean);
  return [tok];
}

// "ge-0/0/[1-24]" -> ['ge-0/0/1', ..., 'ge-0/0/24']; "ge-0/0/5" -> ['ge-0/0/5']
function expandPortBracket(tok) {
  const m = tok.match(/^(.+\/)\[(\d+)-(\d+)\]$/);
  if (!m) return [tok];
  const [, prefix, lo, hi] = m;
  const out = [];
  for (let p = +lo; p <= +hi; p++) out.push(`${prefix}${p}`);
  return out;
}

// "ge-0/0/1" .. "ge-0/0/24" (member-range form) -> expanded list, same prefix/module.
function expandPortRange(from, to) {
  const m1 = from.match(/^(.+\/)(\d+)$/);
  const m2 = to.match(/^(.+\/)(\d+)$/);
  if (!m1 || !m2 || m1[1] !== m2[1]) return [from, to];
  const out = [];
  for (let p = +m1[2]; p <= +m2[2]; p++) out.push(`${m1[1]}${p}`);
  return out;
}

function toSetLines(text) {
  const raw = String(text || '').replace(/\r/g, '');
  const looksBrace = /\{\s*$/m.test(raw) || /^\s*\}\s*$/m.test(raw);
  const lines = looksBrace ? braceToSet(raw).split('\n') : raw.split('\n');
  return lines.map((l) => l.trim()).filter((l) => l.startsWith('set '));
}

function parseJunosSpeed(tok) {
  if (!tok) return { speed: null };
  const m = String(tok).match(/^(\d+)([mg])$/i);
  if (!m) return { speed: tok === 'auto' ? 'auto' : tok };
  const mbps = m[2].toLowerCase() === 'g' ? +m[1] * 1000 : +m[1];
  return { speed: String(mbps) };
}

function parseSet(text) {
  const cfg = emptyConfig('juniper', 'junos');
  const vlanIdByName = new Map(); // vlan name -> id
  const vlanL3Interface = new Map(); // "irb.N" / "vlan.N" -> vlan name
  const dhcpSecurityVlans = new Set();
  const ifaceLines = new Map(); // physical/ae name -> string[] (remainder after the name)
  const sviLines = new Map(); // "irb.N" / "vlan.N" -> string[]
  const mgmtLines = new Map(); // me0/em0/vme -> string[]
  const rangeMembers = new Map(); // range name -> Set(member physical names)
  const aeLacpMode = new Map(); // "ae0" -> 'active'|'passive'
  const poeDisabled = new Set();
  const edgeIfaces = new Set(); // "name.unit" or "all"
  const dhcpTrustedIfaces = new Set();
  const voipMap = new Map(); // "name.unit" or "all" -> vlan name
  const igmpVlans = new Set(); // vlan name or 'all'
  const vcMembers = new Set();
  let bpduBlockOnEdge = false;
  let stpProto = null;

  const resolveVlan = (v) => {
    if (v == null) return null;
    if (vlanIdByName.has(v)) return vlanIdByName.get(v);
    return /^\d+$/.test(v) ? +v : null;
  };

  for (const raw of toSetLines(text)) {
    if (SKIP.some((re) => re.test(raw))) continue;
    const line = raw.slice(4); // strip "set "
    const t = tokenize(line);
    const head = t[0];

    if (head === 'system') {
      if (t[1] === 'host-name') cfg.hostname = t[2];
      else if (t[1] === 'domain-name') cfg.global.domain = t[2];
      else if (t[1] === 'name-server') cfg.global.dns.push(t[2]);
      else if (t[1] === 'time-zone') cfg.global.timezone = t[2];
      else if (t[1] === 'ntp' && t[2] === 'server') cfg.global.ntp.push(t[3]);
      else if (t[1] === 'syslog' && t[2] === 'host') cfg.global.syslog.push(t[3]);
      else cfg.unparsed.push(line);
    } else if (head === 'version') {
      cfg.version = stripQuotes(t.slice(1).join(' '));
    } else if (head === 'routing-options') {
      if (t[1] === 'static' && t[2] === 'route' && t[3] === '0.0.0.0/0' && t[4] === 'next-hop') {
        if (!cfg.global.defaultGateway) cfg.global.defaultGateway = t[5];
      } else cfg.unparsed.push(line);
    } else if (head === 'virtual-chassis') {
      if (t[1] === 'member') vcMembers.add(t[2]);
      else cfg.unparsed.push(line);
    } else if (head === 'chassis') {
      if (t[1] === 'aggregated-devices') { /* ae device-count: implied by LAGs we parse, nothing to carry */ }
      else cfg.unparsed.push(line);
    } else if (head === 'vlans') {
      const name = t[1];
      const rest = t.slice(2);
      if (rest[0] === 'vlan-id') vlanIdByName.set(name, +rest[1]);
      else if (rest[0] === 'l3-interface') vlanL3Interface.set(rest[1], name);
      else if (rest[0] === 'forwarding-options' && rest[1] === 'dhcp-security') dhcpSecurityVlans.add(name);
      else cfg.unparsed.push(line);
    } else if (head === 'ethernet-switching-options' || head === 'switch-options') {
      if (t[1] === 'voip' && t[2] === 'interface') {
        const ifn = t[3];
        if (t[4] === 'vlan') voipMap.set(ifn, t[5]);
      } else if (t[1] === 'secure-access-port' && t[2] === 'interface') {
        const ifn = t[3];
        if (t.includes('dhcp-trusted')) dhcpTrustedIfaces.add(ifn);
      } else cfg.unparsed.push(line);
    } else if (head === 'poe') {
      if (t[1] === 'interface' && t[3] === 'disable') poeDisabled.add(t[2]);
      else cfg.unparsed.push(line);
    } else if (head === 'protocols') {
      const proto = t[1];
      if (proto === 'rstp' || proto === 'mstp' || proto === 'vstp') {
        stpProto = proto;
        if (t[2] === 'interface' && t[4] === 'edge') edgeIfaces.add(t[3]);
        else if (t[2] === 'bpdu-block-on-edge') bpduBlockOnEdge = true;
        else cfg.unparsed.push(line);
      } else if (proto === 'igmp-snooping') {
        if (t[2] === 'vlan') igmpVlans.add(t[3]);
        else cfg.unparsed.push(line);
      } else cfg.unparsed.push(line);
    } else if (head === 'interface-range' || (head === 'interfaces' && t[1] === 'interface-range')) {
      // "set interface-range NAME ..." (rare) or the real Junos
      // "set interfaces interface-range NAME ..." form.
      const off = head === 'interfaces' ? 1 : 0;
      const name = t[1 + off];
      const sub = t[2 + off];
      if (!rangeMembers.has(name)) rangeMembers.set(name, new Set());
      if (sub === 'member') {
        for (const n of expandPortBracket(t[3 + off])) rangeMembers.get(name).add(n);
      } else if (sub === 'member-range') {
        // tokens: member-range <from> to <to>
        for (const n of expandPortRange(t[3 + off], t[5 + off])) rangeMembers.get(name).add(n);
      } else {
        const remainder = t.slice(2 + off).join(' ');
        for (const member of rangeMembers.get(name)) {
          if (!ifaceLines.has(member)) ifaceLines.set(member, []);
          ifaceLines.get(member).push(remainder);
        }
      }
    } else if (head === 'interfaces') {
      const ifname = t[1];
      const rest = t.slice(2).join(' ');
      if (ifname === 'irb' || ifname === 'vlan') {
        const unitTok = tokenize(rest);
        if (unitTok[0] === 'unit') {
          const key = `${ifname}.${unitTok[1]}`;
          const body = unitTok.slice(2).join(' ');
          if (!sviLines.has(key)) sviLines.set(key, []);
          sviLines.get(key).push(body);
        }
      } else if (/^(me|em|vme)\d*$/.test(ifname)) {
        if (!mgmtLines.has(ifname)) mgmtLines.set(ifname, []);
        mgmtLines.get(ifname).push(rest);
      } else {
        if (!ifaceLines.has(ifname)) ifaceLines.set(ifname, []);
        ifaceLines.get(ifname).push(rest);
      }
    } else {
      cfg.unparsed.push(line);
    }
  }

  // ---- physical / ae interfaces ----
  const allIfaceNames = new Set([
    ...ifaceLines.keys(),
    ...[...poeDisabled],
    ...[...edgeIfaces].map((x) => x.replace(/\.\d+$/, '')),
    ...[...dhcpTrustedIfaces].map((x) => x.replace(/\.\d+$/, '')),
    ...[...voipMap.keys()].map((x) => x.replace(/\.\d+$/, '')),
  ]);

  for (const name of allIfaceNames) {
    const c = classify(name);
    const iface = emptyInterface(c.name, c.kind);
    if (c.kind === 'physical') { iface.position = c.position; iface.uplink = c.uplink; }

    let explicitMode = null;
    let nativeVlanId = null;
    const memberNames = [];
    let ipAddress = null;

    for (const body of ifaceLines.get(name) || []) {
      const w = tokenize(body);
      if (w[0] === 'description') iface.description = stripQuotes(w.slice(1).join(' '));
      else if (w[0] === 'disable') iface.enabled = false;
      else if (w[0] === 'speed') Object.assign(iface, parseJunosSpeed(w[1]));
      else if (w[0] === 'link-mode') iface.duplex = /full/.test(w[1]) ? 'full' : /half/.test(w[1]) ? 'half' : null;
      else if (w[0] === 'ether-options' && w[1] === '802.3ad') iface.lag = w[2].replace(/^ae/, '');
      else if (w[0] === 'aggregated-ether-options' && w[1] === 'lacp') aeLacpMode.set(name, w[2]);
      else if (w[0] === 'unit') {
        if (w[2] === 'family' && w[3] === 'ethernet-switching') {
          const rest = w.slice(4);
          if (rest[0] === 'interface-mode' || rest[0] === 'port-mode') explicitMode = rest[1];
          else if (rest[0] === 'vlan' && rest[1] === 'members') memberNames.push(...expandBracketList(rest.slice(2).join(' ')));
          else if (rest[0] === 'native-vlan-id') nativeVlanId = +rest[1];
          else iface.extra.push(body);
        } else if (w[2] === 'family' && w[3] === 'inet' && w[4] === 'address') {
          ipAddress = w[5];
          explicitMode = 'routed';
        } else iface.extra.push(body);
      } else iface.extra.push(body);
    }

    if (c.kind === 'lag') {
      iface.lag = iface.name;
      iface.lagMode = aeLacpMode.get(name) === 'passive' ? 'passive' : 'active';
    } else if (iface.lag) {
      iface.lagMode = aeLacpMode.get(`ae${iface.lag}`) === 'passive' ? 'passive' : 'active';
    }

    if (ipAddress) {
      iface.mode = 'routed';
      iface.ipAddress = ipAddress;
      iface.accessVlan = null;
      iface.allowedVlans = [];
    } else if (explicitMode === 'trunk') {
      iface.mode = 'trunk';
      iface.nativeVlan = nativeVlanId;
      if (memberNames.includes('all')) iface.allowedVlans = 'all';
      else if (memberNames.length) iface.allowedVlans = memberNames.map(resolveVlan).filter((v) => v != null);
      else iface.allowedVlans = 'all';
      iface.accessVlan = null;
    } else if (explicitMode === 'access' || memberNames.length) {
      iface.mode = 'access';
      iface.accessVlan = memberNames.length ? (resolveVlan(memberNames[0]) ?? 1) : 1;
      iface.allowedVlans = [];
    } else if (c.kind === 'physical' || c.kind === 'lag') {
      iface.mode = 'unknown';
      iface.accessVlan = null;
      iface.allowedVlans = [];
    }

    if (poeDisabled.has(name)) iface.poe = false;
    if (edgeIfaces.has('all') || [...edgeIfaces].some((x) => x.replace(/\.\d+$/, '') === name)) {
      iface.edgePort = true;
      if (bpduBlockOnEdge) iface.bpduGuard = true;
    }
    if (dhcpTrustedIfaces.has(`${name}.0`) || dhcpTrustedIfaces.has(name)) iface.dhcpSnoopingTrust = true;
    const voipEntry = voipMap.get(`${name}.0`) ?? voipMap.get(name) ?? voipMap.get('all');
    if (voipEntry) iface.voiceVlan = resolveVlan(voipEntry);

    cfg.interfaces.push(iface);
  }

  // ---- SVIs (irb.N / vlan.N) ----
  for (const [key, bodies] of sviLines) {
    const unit = key.split('.')[1];
    const vlanName = vlanL3Interface.get(key) || null;
    const accessVlan = vlanName ? (vlanIdByName.get(vlanName) ?? +unit) : +unit;
    const iface = emptyInterface(String(accessVlan), 'svi');
    iface.mode = 'routed';
    iface.accessVlan = accessVlan;
    for (const body of bodies) {
      const w = tokenize(body);
      if (w[0] === 'description') iface.description = stripQuotes(w.slice(1).join(' '));
      else if (w[0] === 'family' && w[1] === 'inet' && w[2] === 'address') iface.ipAddress = w[3];
      else if (w[0] === 'disable') iface.enabled = false;
      else iface.extra.push(body);
    }
    cfg.interfaces.push(iface);
  }

  // ---- mgmt (me0/em0/vme) ----
  for (const [name, bodies] of mgmtLines) {
    const iface = emptyInterface(name, 'mgmt');
    for (const body of bodies) {
      const w = tokenize(body);
      if (w[0] === 'description') iface.description = stripQuotes(w.slice(1).join(' '));
      else if (w[0] === 'unit' && w[2] === 'family' && w[3] === 'inet' && w[4] === 'address') iface.ipAddress = w[5];
      else if (w[0] === 'disable') iface.enabled = false;
      else iface.extra.push(body);
    }
    cfg.interfaces.push(iface);
  }

  cfg.vlans = [...vlanIdByName.entries()].map(([name, id]) => ({ id, name })).sort((a, b) => a.id - b.id);

  const igmpAll = igmpVlans.has('all');
  cfg.global.igmpSnooping.enabled = igmpVlans.size > 0;
  cfg.global.igmpSnooping.vlans = igmpAll ? cfg.vlans.map((v) => v.id) : [...igmpVlans].map(resolveVlan).filter((v) => v != null);

  if (dhcpSecurityVlans.size) {
    cfg.global.dhcpSnooping.enabled = true;
    cfg.global.dhcpSnooping.vlans = [...dhcpSecurityVlans].map((n) => vlanIdByName.get(n)).filter((v) => v != null);
  }

  if (stpProto === 'rstp') cfg.global.stpMode = 'rstp';
  else if (stpProto === 'mstp') cfg.global.stpMode = 'mstp';
  else if (stpProto === 'vstp') cfg.global.stpMode = 'pvst'; // closest analog: per-VLAN spanning tree

  cfg.stackMembers = Math.max(1, vcMembers.size || 1);

  return cfg;
}

function parse(text) {
  const d = detect(text);
  if (d.os === 'mist-json') return parseMist(text);
  return parseSet(text);
}

module.exports = { parse, parseJunosSpeed, toSetLines, tokenize };
