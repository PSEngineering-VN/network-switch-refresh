'use strict';
const { emptyConfig, emptyInterface, maskToPrefix } = require('../../model');
const { expandVossPorts, vossPortPosition, sortVossPorts } = require('./util');

// Credentials and secrets: no migration content, and they carry hashes/keys.
const SKIP = [
  /^username /, /^password /, /^cli password /,
  /^snmp-server (community|user|host .*\bv3\b)/,
  /^radius server .*secret/i, /^radius-server .*key/i,
  /^tacacs server .*key/i, /^tacacs-server .*key/i,
];
// Fabric (SPB/ISIS) config: out of scope for a port-mapping switch refresh, but kept visible.
const FABRIC = [/^router isis\b/, /^spbm\b/, /^i-sid\b/, /^isis\b/, /^smlt\b/, /^ipv6 /];
const NOISE = [/^!/, /^#/, /^\S+>\s*$/, /^\S+#\s*$/];

function parse(text) {
  let src = String(text || '').replace(/\r/g, '');
  // Terminal captures often hold prompt chatter or a partial earlier dump; keep the last full one.
  const marker = 'show running-config';
  const start = src.lastIndexOf(marker);
  if (start > 0) src = src.slice(src.indexOf('\n', start) + 1);

  const cfg = emptyConfig('extreme', 'voss');
  const ports = new Map();           // name -> Interface
  const members = new Map();         // port -> Set<vlan>  (vlan members add, tagged-capable)
  const defaultVlanId = new Map();   // port -> native/access vlan
  const trunkEncap = new Set();      // ports with "encapsulation dot1q"
  const mltId = new Map();           // mlt id -> {members:[], name, lacp:false}
  const portLagKey = new Set();      // ports with "lacp key" configured
  const sviIps = new Map();          // vlan id -> ip/prefix
  const sviDesc = new Map();

  const get = (name) => {
    if (!ports.has(name)) ports.set(name, emptyInterface(name, 'physical'));
    return ports.get(name);
  };
  const touch = (list) => expandVossPorts(list).map(get);

  let ctx = null; // {type:'if', names:[...]} | {type:'svi', id} | {type:'mlt', id}
  for (const raw of src.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (NOISE.some((re) => re.test(l))) continue;
    if (SKIP.some((re) => re.test(l))) continue;
    let m;

    if (ctx) {
      if (l === 'exit') { ctx = null; continue; }
      if (ctx.type === 'if') {
        for (const name of ctx.names) {
          const p = get(name);
          if (l === 'encapsulation dot1q') trunkEncap.add(name);
          else if ((m = l.match(/^default-vlan-id (\d+)$/))) defaultVlanId.set(name, +m[1]);
          else if ((m = l.match(/^name "?([^"]*)"?$/))) p.description = m[1];
          else if (l === 'no shutdown') p.enabled = true;
          else if (l === 'shutdown') p.enabled = false;
          else if (/^spanning-tree mstp edge-port true/.test(l)) p.edgePort = true;
          else if (/^spanning-tree mstp force-port-state enable/.test(l)) p.edgePort = true;
          else if (/^lacp key \d+/.test(l)) portLagKey.add(name);
          else if (/^lacp enable/.test(l)) portLagKey.add(name);
          else if ((m = l.match(/^speed (\d+)$/))) p.speed = m[1];
          else if (FABRIC.some((re) => re.test(l))) cfg.unparsed.push(`fabric (SPB/ISIS): ${l}`);
          else p.extra.push(l);
        }
        continue;
      }
      if (ctx.type === 'svi') {
        if ((m = l.match(/^ip address (\d+\.\d+\.\d+\.\d+)[ /](\S+)$/))) {
          sviIps.set(ctx.id, `${m[1]}/${m[2].includes('.') ? maskToPrefix(m[2]) : m[2]}`);
        } else if ((m = l.match(/^name "?([^"]*)"?$/))) sviDesc.set(ctx.id, m[1]);
        else if (FABRIC.some((re) => re.test(l))) cfg.unparsed.push(`fabric (SPB/ISIS): ${l}`);
        else cfg.unparsed.push(`vlan ${ctx.id}: ${l}`);
        continue;
      }
    }

    if ((m = l.match(/^interface GigabitEthernet (\S+)$/))) { ctx = { type: 'if', names: touch(m[1]).map((p) => p.name) }; continue; }
    if ((m = l.match(/^interface vlan (\d+)$/))) { ctx = { type: 'svi', id: +m[1] }; continue; }

    if ((m = l.match(/^(?:snmp-server name|prompt) "?([^"]*)"?$/))) { if (!cfg.hostname) cfg.hostname = m[1]; }
    else if ((m = l.match(/^vlan create (\d+) name "?([^"]*)"?(?: type \S+ \d+)?$/))) {
      if (!cfg.vlans.find((v) => v.id === +m[1])) cfg.vlans.push({ id: +m[1], name: m[2] || null });
    }
    else if ((m = l.match(/^vlan members add (\d+) (\S+) portmember$/))) {
      for (const p of touch(m[2])) {
        if (!members.has(p.name)) members.set(p.name, new Set());
        members.get(p.name).add(+m[1]);
      }
    }
    else if ((m = l.match(/^mlt (\d+) enable name "?([^"]*)"?$/))) {
      if (!mltId.has(m[1])) mltId.set(m[1], { members: [], name: m[2] });
      else mltId.get(m[1]).name = m[2];
    }
    else if ((m = l.match(/^mlt (\d+) member (\S+)$/))) {
      if (!mltId.has(m[1])) mltId.set(m[1], { members: [], name: null });
      mltId.get(m[1]).members.push(...expandVossPorts(m[2]));
    }
    else if ((m = l.match(/^ip route 0\.0\.0\.0 0\.0\.0\.0 (\S+)(?: weight \d+)?$/))) cfg.global.defaultGateway = m[1];
    else if ((m = l.match(/^ntp server (\S+)/))) cfg.global.ntp.push(m[1]);
    else if ((m = l.match(/^syslog host (\S+)/))) cfg.global.syslog.push(m[1]);
    else if ((m = l.match(/^ip domain-name "?([^"]*)"?$/))) cfg.global.domain = m[1];
    else if ((m = l.match(/^ip name-server (\S+)/))) cfg.global.dns.push(m[1]);
    else if ((m = l.match(/^clock time-zone (.+)$/))) cfg.global.timezone = m[1];
    else if (FABRIC.some((re) => re.test(l))) cfg.unparsed.push(`fabric (SPB/ISIS): ${l}`);
    else cfg.unparsed.push(l);
  }

  // LAG logical interfaces, one per MLT.
  for (const [id, { members: mem, name }] of mltId) {
    const lag = emptyInterface(id, 'lag');
    lag.lag = id;
    lag.description = name || '';
    lag.lagMode = mem.some((p) => portLagKey.has(p)) ? 'active' : 'static';
    ports.set(`mlt:${id}`, lag);
    for (const p of mem) { const i = get(p); i.lag = id; }
  }

  // Resolve per-port mode from encapsulation + default-vlan-id + vlan membership.
  for (const [name, p] of ports) {
    if (p.kind !== 'physical') continue;
    const native = defaultVlanId.get(name) ?? 1;
    const mem = members.get(name) || new Set();
    if (trunkEncap.has(name)) {
      const tagged = [...mem].filter((v) => v !== native).sort((a, b) => a - b);
      p.mode = 'trunk'; p.nativeVlan = native; p.allowedVlans = tagged;
    } else {
      p.mode = 'access'; p.accessVlan = native;
    }
  }
  // Fold onto LAG, then re-apply to members (so mapping/generation see consistent membership).
  for (const [id] of mltId) {
    const lag = ports.get(`mlt:${id}`);
    const src = [...ports.values()].find((i) => i.kind === 'physical' && i.lag === id);
    if (src) for (const k of ['mode', 'accessVlan', 'nativeVlan', 'voiceVlan', 'allowedVlans']) lag[k] = src[k];
  }

  for (const [name, p] of ports) {
    if (p.kind !== 'physical') continue;
    p.position = vossPortPosition(name);
    p.uplink = p.position ? p.position.module > 1 : false;
  }

  // Ensure every referenced VLAN exists.
  const seen = new Set(cfg.vlans.map((v) => v.id));
  for (const set of members.values()) for (const v of set) if (!seen.has(v)) { seen.add(v); cfg.vlans.push({ id: v, name: null }); }
  cfg.vlans.sort((a, b) => a.id - b.id);

  const svis = [...sviIps.keys(), ...sviDesc.keys()].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b).map((id) => {
    const s = emptyInterface(String(id), 'svi');
    s.accessVlan = id; s.mode = 'routed'; s.ipAddress = sviIps.get(id) || null; s.description = sviDesc.get(id) || '';
    return s;
  });
  const phys = sortVossPorts([...ports.keys()].filter((k) => !k.startsWith('mlt:'))).map((k) => ports.get(k));
  const lags = [...ports.values()].filter((i) => i.kind === 'lag').sort((a, b) => +a.lag - +b.lag);
  cfg.interfaces = [...phys, ...lags, ...svis];
  return cfg;
}

module.exports = { parse };
