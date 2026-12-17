'use strict';
const { emptyConfig, emptyInterface, parseVlanList, maskToPrefix } = require('../../model');
const { AOSS_MODELS, baseCount, expandPorts, normPort, sortPorts, PORT_RE } = require('./util');

const IGNORED = /^(snmp-server|snmpv3|password|aaa |console|web-management|rest-interface|include-credentials|crypto|ip ssh|ip authorized-managers|qos|mirror|no telnet-server|telnet-server|ip routing|ip-recv-mac-address|activate|allow-v2-modules|max-vlans|primary-vlan|management-vlan|ipv6|cdp|no cdp|banner|tftp|no usb-port|usb-port|device-profile|aruba-central|fault-finder|ntp enable|encrypt-credentials|switch-interconnect|router|ip access-list|ip source-lockdown|arp-protect|dhcp-relay|trunk-load-balance|timesync|sntp unicast|sntp broadcast|time daylight-time-rule|logging (facility|severity|filter|origin-id|system-module)|lldp|oobm|ip icmp|ip udp-bcast|ip helper|igmp |no dhcp-snooping|dhcp-snooping (option|authorized-server|database|max-binding)|no ip ssh|ip timep|ip ttl|ip dns host|fastboot|power-over-ethernet|rate-limit|mac-age-time|instrumentation|ip igmp|no web-management|no rest-interface|no snmp-server|no lldp|no stack|no ip|no aaa|no spanning-tree|no tftp|no telnet|loop-protect (trap|disable-timer|transmit-interval)|module \S+ type|no autorun|autorun|no dhcp (config|image)-file-update|dhcp (config|image)-file-update|exit|end)/i;

function parseSpeedDuplex(intf, v) {
  const s = v.toLowerCase();
  let m;
  if (s === 'auto') { intf.speed = 'auto'; intf.duplex = 'auto'; }
  else if ((m = s.match(/^(\d+)-(full|half)$/))) { intf.speed = m[1]; intf.duplex = m[2]; }
  else if ((m = s.match(/^auto-(\d+)(g?)$/))) { intf.speed = String(+m[1] * (m[2] ? 1000 : 1)); intf.duplex = 'auto'; }
  else { intf.speed = 'auto'; intf.extra.push(`speed-duplex ${v}`); }
}

function parse(text) {
  const cfg = emptyConfig('aruba', 'aos-s');
  const lines = text.replace(/\r/g, '').split('\n');
  const hdr = text.match(/^; (\S+) Configuration Editor; Created on release #(\S+)/m);
  if (hdr) { cfg.model = AOSS_MODELS[hdr[1].toUpperCase()] || hdr[1].toUpperCase(); cfg.version = hdr[2]; }

  const ports = new Map();          // name -> Interface (physical + Trk)
  const untagged = new Map();       // port -> vlan
  const tagged = new Map();         // port -> Set<vlan>
  const noUntagV1 = new Set();
  const voice = new Set();
  const members = new Set();
  const trkMembers = new Map();     // "Trk1" -> {members, mode}
  const sviIps = new Map();         // vlan -> {ip, extra}
  const portOps = [];               // deferred global per-port ops [fn, list]

  const get = (name) => {
    if (!ports.has(name)) {
      const trk = name.match(/^Trk(\d+)$/);
      const intf = emptyInterface(trk ? trk[1] : name, trk ? 'lag' : 'physical');
      if (trk) intf.lag = trk[1];
      ports.set(name, intf);
    }
    return ports.get(name);
  };
  const touch = (list) => expandPorts(list).map(get);

  let ctx = null; // {type:'vlan', id} | {type:'if', names} | {type:'stack'}
  for (const raw of lines) {
    if (!raw.trim() || /^;/.test(raw)) continue;
    const indented = /^\s/.test(raw);
    const l = raw.trim();
    let m;
    if (indented && ctx) {
      if (ctx.type === 'vlan') {
        const id = ctx.id;
        const v = cfg.vlans.find((x) => x.id === id);
        if ((m = l.match(/^name "?([^"]*)"?$/))) v.name = m[1];
        else if ((m = l.match(/^untagged (\S+)/))) for (const p of expandPorts(m[1])) { get(p); untagged.set(p, id); }
        else if ((m = l.match(/^tagged (\S+)/))) for (const p of expandPorts(m[1])) { get(p); if (!tagged.has(p)) tagged.set(p, new Set()); tagged.get(p).add(id); }
        else if ((m = l.match(/^no untagged (\S+)/))) { if (id === 1) for (const p of expandPorts(m[1])) { get(p); noUntagV1.add(p); } }
        else if ((m = l.match(/^ip address (\d+\.\d+\.\d+\.\d+)[ /](\S+)/))) sviIps.set(id, { ip: `${m[1]}/${m[2].includes('.') ? maskToPrefix(m[2]) : m[2]}`, extra: [] });
        else if (/^ip address dhcp-bootp/.test(l)) sviIps.set(id, { ip: null, extra: ['ip address dhcp-bootp'] });
        else if (l === 'voice') voice.add(id);
        else if (/^ip igmp$/.test(l)) { cfg.global.igmpSnooping.enabled = true; cfg.global.igmpSnooping.vlans.push(id); }
        else if ((m = l.match(/^ip igmp blocked (\S+)/))) for (const p of touch(m[1])) p.igmpSnooping = false;
        else if (/^(no ip address|exit|ip igmp |jumbo|ip helper-address|ip proxy-arp|no ip igmp)/.test(l)) { /* no canonical field */ }
        else cfg.unparsed.push(`vlan ${id}: ${l}`);
      } else if (ctx.type === 'if') {
        for (const intf of ctx.intfs) {
          if ((m = l.match(/^name "?([^"]*)"?$/))) intf.description = m[1];
          else if (l === 'disable') intf.enabled = false;
          else if (l === 'enable') intf.enabled = true;
          else if ((m = l.match(/^speed-duplex (\S+)/))) parseSpeedDuplex(intf, m[1]);
          else if (l === 'no power-over-ethernet') intf.poe = false;
          else if (/^power-over-ethernet/.test(l)) intf.poe = true;
          else if (/^dhcp-snooping trust/.test(l)) intf.dhcpSnoopingTrust = true;
          else if (/^spanning-tree admin-edge-port/.test(l)) intf.edgePort = true;
          else if (/^spanning-tree bpdu-protection/.test(l)) intf.bpduGuard = true;
          else if (l !== 'exit') intf.extra.push(l);
        }
      } else if (ctx.type === 'stack') {
        if ((m = l.match(/^member (\d+) type "?(\w+)"?/i))) {
          members.add(+m[1]);
          if (!cfg.model) cfg.model = AOSS_MODELS[m[2].toUpperCase()] || m[2].toUpperCase();
        } else if ((m = l.match(/^member (\d+)/))) members.add(+m[1]);
        else if ((m = l.match(/^type "?(\w+)"?/)) && !cfg.model) cfg.model = AOSS_MODELS[m[1].toUpperCase()] || m[1].toUpperCase();
      }
      continue;
    }
    ctx = null;
    if ((m = l.match(/^hostname "?([^"]*)"?/))) cfg.hostname = m[1];
    else if ((m = l.match(/^module (\d+) type (\w+)/i))) { members.add(+m[1]); if (!hdr) cfg.model = cfg.model || AOSS_MODELS[m[2].toUpperCase()] || m[2].toUpperCase(); }
    else if (/^(stacking|vsf)$/.test(l)) ctx = { type: 'stack' };
    else if ((m = l.match(/^trunk (\S+) (trk\d+)(?: (lacp|trunk|dt-lacp|dt-trunk))?/i))) {
      const trk = normPort(m[2]);
      const mode = /lacp/i.test(m[3] || 'trunk') ? 'active' : 'static';
      get(trk).lagMode = mode;
      trkMembers.set(trk, { members: expandPorts(m[1]), mode });
      for (const p of expandPorts(m[1])) { const i = get(p); i.lag = trk.slice(3); i.lagMode = mode; }
    }
    else if ((m = l.match(/^interface (\S+)(?: (.+))?$/))) {
      const intfs = touch(m[1]);
      const rest = m[2];
      if (rest) {
        const nm = rest.match(/^name "?([^"]*)"?$/);
        for (const intf of intfs) {
          if (rest === 'disable') intf.enabled = false;
          else if (nm) intf.description = nm[1];
          else intf.extra.push(rest);
        }
      } else ctx = { type: 'if', intfs };
    }
    else if ((m = l.match(/^vlan (\d+)(?: name "?([^"]*)"?)?$/))) {
      const id = +m[1];
      if (!cfg.vlans.find((x) => x.id === id)) cfg.vlans.push({ id, name: m[2] || null });
      ctx = { type: 'vlan', id };
    }
    else if (l === 'dhcp-snooping') cfg.global.dhcpSnooping.enabled = true;
    else if ((m = l.match(/^dhcp-snooping vlan (.+)$/))) cfg.global.dhcpSnooping.vlans.push(...parseVlanList(m[1].replace(/\s+/g, ',')));
    else if ((m = l.match(/^dhcp-snooping trust (\S+)/))) portOps.push([(i) => { i.dhcpSnoopingTrust = true; }, m[1]]);
    else if (l === 'spanning-tree') cfg.global.stpMode = cfg.global.stpMode || 'mstp';
    else if ((m = l.match(/^spanning-tree mode (\S+)/))) cfg.global.stpMode = m[1];
    else if (/^spanning-tree force-version rstp-operation/.test(l)) cfg.global.stpMode = 'rstp';
    else if ((m = l.match(/^spanning-tree (\S+) admin-edge-port/))) portOps.push([(i) => { i.edgePort = true; }, m[1]]);
    else if ((m = l.match(/^spanning-tree (\S+) bpdu-protection/))) portOps.push([(i) => { i.bpduGuard = true; }, m[1]]);
    else if ((m = l.match(/^spanning-tree (\S+) (.+)$/)) && /^[\dA-Za-z/,-]+$/.test(m[1]) && expandPorts(m[1]).length) {
      const extra = `spanning-tree ${m[2]}`; portOps.push([(i) => i.extra.push(extra), m[1]]);
    }
    else if ((m = l.match(/^loop-protect (\S+)$/)) && expandPorts(m[1]).length) portOps.push([(i) => i.extra.push('loop-protect'), m[1]]);
    else if ((m = l.match(/^aaa port-access (authenticator|mac-based) (\S+)$/)) && expandPorts(m[2]).length) {
      const extra = `aaa port-access ${m[1]}`; portOps.push([(i) => i.extra.push(extra), m[2]]);
    }
    else if ((m = l.match(/^ip default-gateway (\S+)/))) cfg.global.defaultGateway = m[1];
    else if ((m = l.match(/^ip route 0\.0\.0\.0[ /]0(?:\.0\.0\.0)? (\S+)/))) cfg.global.defaultGateway = m[1];
    else if ((m = l.match(/^ip dns server-address priority \d+ (\S+)/))) cfg.global.dns.push(m[1]);
    else if ((m = l.match(/^ip dns domain-name "?([^"]*)"?/))) cfg.global.domain = m[1];
    else if ((m = l.match(/^(?:sntp server priority \d+|ntp server) (\S+)/))) cfg.global.ntp.push(m[1]);
    else if ((m = l.match(/^logging (\d[\d.]+)/))) cfg.global.syslog.push(m[1]);
    else if ((m = l.match(/^time timezone (\S+)/))) cfg.global.timezone = m[1];
    else if (IGNORED.test(l)) { /* recognised, not modelled */ }
    else cfg.unparsed.push(l);
  }
  for (const [fn, list] of portOps) for (const p of touch(list)) fn(p);

  // Port universe: every referenced port plus the model's fixed front panel.
  const memberList = members.size ? [...members] : [1];
  const stacked = memberList.length > 1 || [...ports.keys()].some((p) => /^\d+\//.test(p));
  const base = baseCount(cfg.model);
  const numericUplinks = /^(2530|2540|2930F)/.test(cfg.model || '') ? (/2SFP/.test(cfg.model) ? 2 : 4) : 0;
  if (base) for (const mem of memberList) for (let p = 1; p <= base + numericUplinks; p++) get(stacked ? `${mem}/${p}` : `${p}`);
  cfg.stackMembers = Math.max(1, memberList.length);

  const chassis = /^54/.test(cfg.model || '');
  for (const [name, intf] of ports) {
    if (intf.kind !== 'physical') continue;
    const m = name.match(PORT_RE);
    if (!m) continue;
    const letter = m[2] ? m[2].charCodeAt(0) - 64 : 0;
    intf.position = { member: m[1] ? +m[1] : 1, module: letter, port: +m[3] };
    intf.uplink = letter ? !chassis : (base ? +m[3] > base : false);
  }

  // Invert VLAN membership into per-port mode. LAG members are configured via TrkN.
  for (const [name, intf] of ports) {
    if (intf.kind === 'physical' && intf.lag) continue;
    let u = untagged.has(name) ? untagged.get(name) : (noUntagV1.has(name) ? null : 1);
    const t = [...(tagged.get(name) || [])].filter((v) => v !== u).sort((a, b) => a - b);
    if (!t.length) { intf.mode = 'access'; intf.accessVlan = u; }
    else if (u != null && t.length === 1 && voice.has(t[0])) { intf.mode = 'access'; intf.accessVlan = u; intf.voiceVlan = t[0]; }
    else { intf.mode = 'trunk'; intf.nativeVlan = u; intf.allowedVlans = t; }
  }
  for (const intf of ports.values()) {
    if (intf.kind !== 'physical' || !intf.lag) continue;
    const lag = ports.get(`Trk${intf.lag}`);
    for (const k of ['mode', 'accessVlan', 'nativeVlan', 'voiceVlan', 'allowedVlans']) intf[k] = lag[k];
    intf.dhcpSnoopingTrust = intf.dhcpSnoopingTrust || lag.dhcpSnoopingTrust;
  }

  // Ensure every referenced VLAN exists in the list.
  const seen = new Set(cfg.vlans.map((v) => v.id));
  for (const v of [...untagged.values(), ...[...tagged.values()].flatMap((s) => [...s])]) if (!seen.has(v)) { seen.add(v); cfg.vlans.push({ id: v, name: null }); }
  cfg.vlans.sort((a, b) => a.id - b.id);

  const svis = [...sviIps.entries()].sort((a, b) => a[0] - b[0]).map(([id, { ip, extra }]) => {
    const s = emptyInterface(String(id), 'svi');
    s.accessVlan = id; s.mode = 'routed'; s.ipAddress = ip; s.extra = extra;
    return s;
  });
  const phys = sortPorts([...ports.keys()].filter((k) => !/^Trk/.test(k))).map((k) => ports.get(k));
  const lags = sortPorts([...ports.keys()].filter((k) => /^Trk/.test(k))).map((k) => ports.get(k));
  cfg.global.dhcpSnooping.vlans = [...new Set(cfg.global.dhcpSnooping.vlans)].sort((a, b) => a - b);
  cfg.global.igmpSnooping.vlans = [...new Set(cfg.global.igmpSnooping.vlans)].sort((a, b) => a - b);
  cfg.interfaces = [...phys, ...lags, ...svis];
  return cfg;
}

module.exports = { parse };
