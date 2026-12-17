'use strict';
const { emptyConfig, emptyInterface, parseVlanList } = require('../../model');
const { CX_MODELS, baseCount } = require('./util');

// Top-level stanzas recognised but with no canonical field (not reported as unparsed).
const IGNORED = /^(user |user-group|aaa |ssh |https-server|snmp-server|snmpv3|led |profile |qos |apply |router |access-list|class |policy|lldp|vrf |ntp (enable|authentication|trusted)|radius-server|tacacs-server|port-access|banner|console|system |mirror|vsx|loop-protect|interface-group|cli-session|ip ssh|ip dns host|ip icmp|ip source-interface|ipv6 |bfd|mac-address|evpn|virtual-mac|track |object-group|ip prefix-list|route-map|copp-policy|ecmp|sflow|snmp|logging (facility|severity|filter)|alias |dhcp-server|dhcpv4-relay|ip helper|lacp |spanning-tree (priority|config-name|config-revision|instance|bpdu|trap)|vsf (split|secondary|link)|ip igmp snooping$|mgmd |pim|ospf|bgp|vlan-translation|tftp|https|web-management|central|aruba-central|firmware|flow-tracking|dns |ztp|module \S+ (admin|shutdown)|power-over-ethernet|clock (datetime|daylight))/;

function routingDefault(cfg) {
  return /^(GL|LL|TL|XL|DL)\./.test(cfg.version || '') || /^8\d{3}/.test(cfg.model || '');
}

function parseSpeed(intf, args) {
  // "auto" | "1000-full" | "100-half" | "1g" | "10g" | "auto 1000" (advertise)
  const s = args.trim().toLowerCase();
  if (s === 'auto' || s.startsWith('auto ')) { intf.speed = 'auto'; return; }
  let m = s.match(/^(\d+)-(full|half)$/);
  if (m) { intf.speed = m[1]; intf.duplex = m[2]; return; }
  m = s.match(/^(\d+)([mg])(?:\s+(full|half)-duplex)?$/);
  if (m) { intf.speed = String(+m[1] * (m[2] === 'g' ? 1000 : 1)); if (m[3]) intf.duplex = m[3]; return; }
  intf.extra.push(`speed ${args}`);
}

function blocks(text) {
  const out = []; let cur = null;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    if (!raw.trim()) continue;
    if (/^!/.test(raw)) { out.push({ head: raw, body: [] }); cur = null; continue; }
    if (/^\s/.test(raw)) { if (cur) cur.body.push(raw.trim()); continue; }
    cur = { head: raw.trim(), body: [] }; out.push(cur);
  }
  return out;
}

function expandIfRange(spec) {
  // "1/1/1-1/1/4" -> names
  const m = spec.match(/^(\d+)\/(\d+)\/(\d+)-(\d+)\/(\d+)\/(\d+)$/);
  if (!m) return [spec];
  const r = [];
  for (let p = +m[3]; p <= +m[6]; p++) r.push(`${m[1]}/${m[2]}/${p}`);
  return r;
}

function parse(text) {
  const cfg = emptyConfig('aruba', 'aos-cx');
  const ver = text.match(/^!Version ArubaOS-CX (\S+)/m);
  if (ver) cfg.version = ver[1];
  const voiceVlans = new Set();
  const members = new Set();
  const ifaces = new Map();
  const physRaw = []; // [intf, state]
  const get = (name, kind) => {
    // Keyed by kind too: "lag 10" and "vlan 10" are different interfaces.
    const key = `${kind}:${name}`;
    if (!ifaces.has(key)) ifaces.set(key, emptyInterface(name, kind));
    return ifaces.get(key);
  };

  for (const { head, body } of blocks(text)) {
    if (head.startsWith('!')) continue;
    let m;
    if ((m = head.match(/^hostname (\S+)/))) { cfg.hostname = m[1].replace(/"/g, ''); continue; }
    if ((m = head.match(/^vsf member (\d+)/))) {
      members.add(+m[1]);
      for (const l of body) { const t = l.match(/^type (\S+)/); if (t) cfg.model = cfg.model || CX_MODELS[t[1].toUpperCase()] || t[1].toUpperCase(); }
      continue;
    }
    if ((m = head.match(/^module (\d+)\/\d+ product-number (\S+)/))) {
      members.add(+m[1]); cfg.model = cfg.model || CX_MODELS[m[2].toUpperCase()] || m[2].toUpperCase(); continue;
    }
    if ((m = head.match(/^vlan ([\d,-]+)$/))) {
      const ids = parseVlanList(m[1]);
      for (const id of ids) {
        let v = cfg.vlans.find((x) => x.id === id);
        if (!v) { v = { id, name: null }; cfg.vlans.push(v); }
        for (const l of body) {
          let n;
          if ((n = l.match(/^name (.+)$/))) v.name = n[1].replace(/^"|"$/g, '');
          else if (/^ip igmp snooping enable/.test(l)) { cfg.global.igmpSnooping.enabled = true; cfg.global.igmpSnooping.vlans.push(id); }
          else if (/^dhcpv4-snooping$/.test(l)) cfg.global.dhcpSnooping.vlans.push(id);
          else if (/^voice$/.test(l)) voiceVlans.add(id);
          else if (!/^(no shutdown|description|exit)/.test(l)) cfg.unparsed.push(`vlan ${id}: ${l}`);
        }
      }
      continue;
    }
    if ((m = head.match(/^interface lag (\d+)(.*)$/))) {
      const intf = get(m[1], 'lag'); intf.lag = m[1];
      if (m[2].trim()) intf.extra.push(m[2].trim());
      physRaw.push([intf, body]); continue;
    }
    if ((m = head.match(/^interface vlan ?(\d+)$/i))) {
      const intf = get(m[1], 'svi'); intf.accessVlan = +m[1]; intf.mode = 'routed';
      for (const l of body) {
        let n;
        if ((n = l.match(/^ip address (\S+)/))) intf.ipAddress = n[1];
        else if ((n = l.match(/^description (.+)$/))) intf.description = n[1];
        else if (l === 'shutdown') intf.enabled = false;
        else if (l !== 'no shutdown') intf.extra.push(l);
      }
      continue;
    }
    if ((m = head.match(/^interface (\d+\/\d+\/\d+(?:-\d+\/\d+\/\d+)?)$/))) {
      for (const name of expandIfRange(m[1])) {
        const intf = get(name, 'physical');
        const [mem, slot, port] = name.split('/').map(Number);
        members.add(mem);
        intf.position = { member: mem, module: slot, port };
        physRaw.push([intf, body]);
      }
      continue;
    }
    if ((m = head.match(/^interface (loopback ?\d+|mgmt)$/))) {
      const intf = get(m[1], m[1] === 'mgmt' ? 'mgmt' : 'loopback'); intf.mode = 'routed';
      for (const l of body) {
        let n;
        if ((n = l.match(/^ip (?:address|static) (\S+)/))) intf.ipAddress = n[1];
        else if (l === 'shutdown') intf.enabled = false;
        else if (l !== 'no shutdown') intf.extra.push(l);
      }
      continue;
    }
    if (head === 'dhcpv4-snooping') { cfg.global.dhcpSnooping.enabled = true; continue; }
    if ((m = head.match(/^dhcpv4-snooping vlan (\S+)/))) { cfg.global.dhcpSnooping.vlans.push(...parseVlanList(m[1])); continue; }
    if ((m = head.match(/^spanning-tree(?: mode (\S+))?$/))) {
      if (m[1]) cfg.global.stpMode = m[1] === 'rpvst' ? 'rapid-pvst' : m[1];
      else cfg.global.stpMode = cfg.global.stpMode || 'mstp';
      continue;
    }
    if ((m = head.match(/^ip route 0\.0\.0\.0\/0 (\S+)/))) { cfg.global.defaultGateway = m[1]; continue; }
    if ((m = head.match(/^ip dns server-address (\S+)/))) { cfg.global.dns.push(m[1]); continue; }
    if ((m = head.match(/^ip dns domain-name (\S+)/))) { cfg.global.domain = m[1]; continue; }
    if ((m = head.match(/^ntp server (\S+)/))) { cfg.global.ntp.push(m[1]); continue; }
    if ((m = head.match(/^logging (\d[\d.]+|\S+\.\S+)(\s|$)/))) { cfg.global.syslog.push(m[1]); continue; }
    if ((m = head.match(/^clock timezone (\S+)/))) { cfg.global.timezone = m[1]; continue; }
    if (IGNORED.test(head)) continue;
    cfg.unparsed.push(head);
  }

  const l3Default = routingDefault(cfg);
  for (const [intf, body] of physRaw) {
    let routing = intf.kind === 'lag' ? false : l3Default;
    let native = null, allowed = null, access = null, trunk = false;
    for (const l of body) {
      let n;
      if ((n = l.match(/^description (.+)$/))) intf.description = n[1];
      else if (l === 'shutdown') intf.enabled = false;
      else if (l === 'no shutdown') intf.enabled = true;
      else if (l === 'no routing') routing = false;
      else if (l === 'routing') routing = true;
      else if ((n = l.match(/^vlan access (\d+)/))) { access = +n[1]; routing = false; }
      else if ((n = l.match(/^vlan trunk native (\d+)(\s+tag)?/))) { native = +n[1]; trunk = true; routing = false; if (n[2]) intf.extra.push('vlan trunk native tag'); }
      else if ((n = l.match(/^vlan trunk allowed (\S+)/))) {
        trunk = true; routing = false;
        const v = parseVlanList(n[1]);
        allowed = v === 'all' || allowed === 'all' ? 'all' : [...(allowed || []), ...v];
      }
      else if ((n = l.match(/^lag (\d+)/))) intf.lag = n[1];
      else if ((n = l.match(/^lacp mode (active|passive)/))) intf.lagMode = n[1];
      else if ((n = l.match(/^speed (.+)$/))) parseSpeed(intf, n[1]);
      else if ((n = l.match(/^duplex (full|half|auto)/))) intf.duplex = n[1];
      else if (/^spanning-tree port-type admin-edge/.test(l)) intf.edgePort = true;
      else if (/^spanning-tree bpdu-guard/.test(l)) intf.bpduGuard = true;
      else if (/^dhcpv4-snooping trust/.test(l)) intf.dhcpSnoopingTrust = true;
      else if (/^no ip igmp snooping|^ip igmp snooping blocked/.test(l)) intf.igmpSnooping = false;
      else if (l === 'no power-over-ethernet') intf.poe = false;
      else if (/^power-over-ethernet/.test(l)) intf.poe = true;
      else if ((n = l.match(/^ip address (\S+)/))) { intf.ipAddress = n[1]; routing = true; }
      else intf.extra.push(l);
    }
    if (intf.ipAddress || (routing && !trunk && access == null)) { intf.mode = 'routed'; continue; }
    if (trunk) {
      const nativeTagged = intf.extra.includes('vlan trunk native tag');
      if (nativeTagged) intf.extra = intf.extra.filter((e) => e !== 'vlan trunk native tag');
      intf.nativeVlan = nativeTagged ? null : native ?? 1;
      allowed = allowed == null ? 'all' : allowed === 'all' ? 'all' : [...new Set(allowed)].filter((v) => v !== intf.nativeVlan).sort((a, b) => a - b);
      if (Array.isArray(allowed) && allowed.length === 1 && voiceVlans.has(allowed[0]) && !nativeTagged) {
        intf.mode = 'access'; intf.accessVlan = intf.nativeVlan; intf.voiceVlan = allowed[0];
        intf.nativeVlan = null; intf.allowedVlans = [];
      } else { intf.mode = 'trunk'; intf.allowedVlans = allowed; }
    } else if (!intf.lag || intf.kind === 'lag') {
      intf.mode = 'access'; intf.accessVlan = access ?? 1;
    }
  }

  // LAG members inherit LAG L2 settings for display; lag mode defaults to static.
  for (const intf of ifaces.values()) {
    if (intf.kind === 'lag') { intf.lagMode = intf.lagMode || 'static'; continue; }
    if (intf.kind !== 'physical' || !intf.lag) continue;
    const lag = ifaces.get(`lag:${intf.lag}`);
    if (!lag) continue;
    intf.lagMode = lag.lagMode;
    for (const k of ['mode', 'accessVlan', 'nativeVlan', 'voiceVlan', 'allowedVlans', 'dhcpSnoopingTrust']) {
      if (k === 'dhcpSnoopingTrust') intf[k] = intf[k] || lag[k]; else intf[k] = lag[k];
    }
  }

  const base = baseCount(cfg.model) || 48;
  for (const intf of ifaces.values()) if (intf.position) intf.uplink = intf.position.port > base;

  cfg.stackMembers = Math.max(1, members.size);
  cfg.global.dhcpSnooping.vlans = [...new Set(cfg.global.dhcpSnooping.vlans)].sort((a, b) => a - b);
  cfg.global.igmpSnooping.vlans = [...new Set(cfg.global.igmpSnooping.vlans)].sort((a, b) => a - b);
  cfg.vlans.sort((a, b) => a.id - b.id);
  cfg.interfaces = [...ifaces.values()];
  return cfg;
}

module.exports = { parse };
