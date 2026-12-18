'use strict';
const { emptyConfig, emptyInterface, maskToPrefix } = require('../../model');
const { expandExosPorts, exosPortPosition, sortExosPorts } = require('./util');

// Credentials and secrets: no migration content, and they carry hashes/keys.
const SKIP = [
  /^configure account /, /^create account /,
  /^configure snmp (add (community|v3)|community|v3)/,
  /^configure radius .*shared-secret/i, /^configure radius-accounting .*shared-secret/i,
  /^configure tacacs .*shared-secret/i,
];
// Terminal/banner noise: never meaningful config, dropped without going to unparsed.
const NOISE = [/^#/, /^\*?\s*\S+\.\d+\s*#\s*$/, /^\S+:\s*#\s*$/];

function parse(text) {
  let src = String(text || '').replace(/\r/g, '');
  // Terminal captures often hold prompt chatter or a partial earlier dump; keep the last full one.
  const marker = '# Module devmgr configuration';
  const start = src.lastIndexOf(marker);
  if (start > 0) src = src.slice(start);

  const cfg = emptyConfig('extreme', 'exos');
  const vlanByName = new Map(); // name -> id (Default=1 implicit)
  vlanByName.set('Default', 1);
  cfg.vlans.push({ id: 1, name: 'Default' });

  const ports = new Map(); // name -> Interface
  const untagged = new Map(); // port -> vlan id
  const tagged = new Map();   // port -> Set<vlan id>
  const noUntagV1 = new Set();
  const sharingMaster = new Map(); // master port -> {members, mode}
  const sviIps = new Map(); // vlan id -> ip/prefix
  const voiceByVlanName = new Map(); // deferred: port list -> vlan name (resolve at end)

  const get = (name) => {
    if (!ports.has(name)) ports.set(name, emptyInterface(name, 'physical'));
    return ports.get(name);
  };
  const touch = (list) => expandExosPorts(list).map(get);

  for (const raw of src.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (NOISE.some((re) => re.test(l))) continue;
    if (SKIP.some((re) => re.test(l))) continue;
    let m;

    if ((m = l.match(/^configure snmp sysName "?([^"]*)"?/))) cfg.hostname = m[1];
    else if ((m = l.match(/^create vlan "?([^"]+)"?$/))) { if (!vlanByName.has(m[1])) { vlanByName.set(m[1], null); } }
    else if ((m = l.match(/^configure vlan "?([^"]+)"? tag (\d+)$/))) {
      const id = +m[2];
      vlanByName.set(m[1], id);
      if (!cfg.vlans.find((v) => v.id === id)) cfg.vlans.push({ id, name: m[1] });
      else { const v = cfg.vlans.find((v) => v.id === id); v.name = m[1]; }
    }
    else if ((m = l.match(/^configure vlan "?([^"]+)"? add ports (\S+) (untagged|tagged)$/))) {
      const name = m[1], list = m[2], tag = m[3];
      let id = vlanByName.get(name);
      if (id == null) { id = cfg.vlans.length ? Math.max(...cfg.vlans.map((v) => v.id)) + 1000 : 2; vlanByName.set(name, id); cfg.vlans.push({ id, name }); }
      for (const p of expandExosPorts(list)) {
        get(p);
        if (tag === 'untagged') untagged.set(p, id);
        else { if (!tagged.has(p)) tagged.set(p, new Set()); tagged.get(p).add(id); }
      }
    }
    else if ((m = l.match(/^configure vlan "?([^"]+)"? delete ports (\S+)$/))) {
      const id = vlanByName.get(m[1]);
      for (const p of expandExosPorts(m[2])) { get(p); if (id === 1) noUntagV1.add(p); }
    }
    else if ((m = l.match(/^configure vlan "?([^"]+)"? ipaddress (\d+\.\d+\.\d+\.\d+) (\d+\.\d+\.\d+\.\d+)$/))) {
      const id = vlanByName.get(m[1]);
      if (id != null) sviIps.set(id, `${m[2]}/${maskToPrefix(m[3])}`);
    }
    else if ((m = l.match(/^configure ports? (\S+) (?:display-string|description-string) "?([^"]*)"?$/))) {
      for (const p of touch(m[1])) p.description = m[2];
    }
    else if ((m = l.match(/^disable ports? (\S+)$/))) { for (const p of touch(m[1])) p.enabled = false; }
    else if ((m = l.match(/^enable ports? (\S+)$/))) { for (const p of touch(m[1])) p.enabled = true; }
    else if ((m = l.match(/^configure ports? (\S+) auto off speed (\d+) duplex (full|half)$/))) {
      for (const p of touch(m[1])) { p.speed = m[2]; p.duplex = m[3]; }
    }
    else if ((m = l.match(/^configure ports? (\S+) auto on$/))) { for (const p of touch(m[1])) { p.speed = 'auto'; p.duplex = null; } }
    else if ((m = l.match(/^enable sharing (\S+) grouping (\S+) algorithm (\S+) (L2|L3)(?: (lacp))?$/))) {
      const master = m[1];
      const members = expandExosPorts(m[2]);
      const mode = m[5] === 'lacp' ? 'active' : 'static';
      sharingMaster.set(master, { members, mode });
      for (const p of members) { const i = get(p); i.lag = master; i.lagMode = mode; }
    }
    else if ((m = l.match(/^configure vlan "?([^"]+)"? ipaddress (\d+\.\d+\.\d+\.\d+)\/(\d+)$/))) {
      const id = vlanByName.get(m[1]);
      if (id != null) sviIps.set(id, `${m[2]}/${m[3]}`);
    }
    else if (l === 'configure iproute add default ') { /* malformed, ignore */ }
    else if ((m = l.match(/^configure iproute add default (\S+)/))) cfg.global.defaultGateway = m[1];
    else if ((m = l.match(/^configure ntp server add (\S+)/))) cfg.global.ntp.push(m[1]);
    else if ((m = l.match(/^configure syslog add (\S+)(?: vr \S+)?(?: (\S+))?$/))) cfg.global.syslog.push(m[1]);
    else if ((m = l.match(/^configure dns-client add name-server (\S+)/))) cfg.global.dns.push(m[1]);
    else if ((m = l.match(/^configure dns-client add domain-suffix (\S+)/))) cfg.global.domain = m[1];
    else if ((m = l.match(/^configure timezone (.+)$/))) cfg.global.timezone = m[1];
    else if ((m = l.match(/^enable inline-power ports? (\S+)/))) { for (const p of touch(m[1])) p.poe = true; }
    else if ((m = l.match(/^disable inline-power ports? (\S+)/))) { for (const p of touch(m[1])) p.poe = false; }
    else if ((m = l.match(/^configure stpd (\S+) ports edge-safeguard enable (\S+)/))) { for (const p of touch(m[2])) p.edgePort = true; }
    else if ((m = l.match(/^configure stpd (\S+) ports link-type edge (\S+)/))) { for (const p of touch(m[2])) p.edgePort = true; }
    else if ((m = l.match(/^configure stpd (\S+) ports bpdu-restrict enable (\S+)/))) { for (const p of touch(m[2])) p.bpduGuard = true; }
    else if ((m = l.match(/^configure stpd (\S+) mode (dot1w|mstp|dot1d)/))) {
      cfg.global.stpMode = cfg.global.stpMode || (m[2] === 'dot1w' ? 'rstp' : m[2] === 'mstp' ? 'mstp' : 'stp');
    }
    else if ((m = l.match(/^enable ip-security dhcp-snooping vlan "?([^"\s]+)"? ports (\S+) violation-action \S+$/))) {
      cfg.global.dhcpSnooping.enabled = true;
      const id = vlanByName.get(m[1]);
      if (id != null) cfg.global.dhcpSnooping.vlans.push(id);
    }
    else if ((m = l.match(/^configure trusted-ports (\S+) trust-for dhcp-server$/))) { for (const p of touch(m[1])) p.dhcpSnoopingTrust = true; }
    else if ((m = l.match(/^configure lldp ports (\S+) advertise vendor-specific med policy application voice vlan "?([^"\s]+)"? dscp (\d+)$/))) {
      voiceByVlanName.set(m[1], m[2]);
    }
    else cfg.unparsed.push(l);
  }

  // Resolve voice vlans now that all `create vlan`/`tag` lines have been seen.
  for (const [list, vlanName] of voiceByVlanName) {
    const id = vlanByName.get(vlanName);
    if (id != null) for (const p of touch(list)) p.voiceVlan = id;
  }

  // LAG logical interfaces: one per sharing master, named/lag'd by the master port string.
  for (const [master, { mode }] of sharingMaster) {
    const lag = emptyInterface(master, 'lag');
    lag.lag = master;
    lag.lagMode = mode;
    ports.set(`lag:${master}`, lag);
  }

  // Invert VLAN membership into per-port mode. LAG members inherit from the LAG's own entry.
  for (const [name, intf] of ports) {
    if (intf.kind === 'lag') continue;
    const u = untagged.has(name) ? untagged.get(name) : (noUntagV1.has(name) ? null : 1);
    let t = [...(tagged.get(name) || [])].filter((v) => v !== u).sort((a, b) => a - b);
    // A port tagged only for its own voice VLAN is access+voice, not trunk.
    if (intf.voiceVlan != null) t = t.filter((v) => v !== intf.voiceVlan);
    if (!t.length) { intf.mode = u == null ? 'unknown' : 'access'; intf.accessVlan = u; }
    else { intf.mode = 'trunk'; intf.nativeVlan = u; intf.allowedVlans = t; }
  }
  // Fold VLAN membership of the sharing master port (if it also appeared in `add ports`) onto the LAG.
  for (const [master] of sharingMaster) {
    const lag = ports.get(`lag:${master}`);
    const memberWithVlan = [...ports.values()].find((i) => i.kind === 'physical' && i.lag === master && (i.mode !== 'unknown'));
    if (memberWithVlan) {
      for (const k of ['mode', 'accessVlan', 'nativeVlan', 'voiceVlan', 'allowedVlans']) lag[k] = memberWithVlan[k];
    }
    for (const i of ports.values()) {
      if (i.kind === 'physical' && i.lag === master) {
        for (const k of ['mode', 'accessVlan', 'nativeVlan', 'voiceVlan', 'allowedVlans']) i[k] = lag[k];
      }
    }
  }

  for (const [name, intf] of ports) {
    if (intf.kind !== 'physical') continue;
    intf.position = exosPortPosition(name);
  }

  cfg.vlans.sort((a, b) => a.id - b.id);
  const svis = [...sviIps.entries()].sort((a, b) => a[0] - b[0]).map(([id, ip]) => {
    const s = emptyInterface(String(id), 'svi');
    s.accessVlan = id; s.mode = 'routed'; s.ipAddress = ip;
    return s;
  });
  const phys = sortExosPorts([...ports.keys()].filter((k) => !k.startsWith('lag:'))).map((k) => ports.get(k));
  const lags = [...ports.values()].filter((i) => i.kind === 'lag').sort((a, b) => +a.lag - +b.lag);
  cfg.global.dhcpSnooping.vlans = [...new Set(cfg.global.dhcpSnooping.vlans)].sort((a, b) => a - b);
  cfg.interfaces = [...phys, ...lags, ...svis];
  return cfg;
}

module.exports = { parse };
