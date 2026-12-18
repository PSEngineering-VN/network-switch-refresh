'use strict';
// Canonical, vendor-neutral switch model. Every vendor parser emits this shape
// and every vendor generator consumes it, so any source can map to any target.

/**
 * @typedef {Object} Position  Physical location of a port, used for mapping.
 * @property {number} member   Stack member / chassis number (1-based).
 * @property {number} module   Module/slot (0 for fixed ports; Aruba letter slots A=1, B=2...).
 * @property {number} port     Port number on that module.
 *
 * @typedef {Object} Interface
 * @property {string} name          Vendor-native name as written, e.g. "GigabitEthernet1/0/1", "port1", "1/1/1", "A1".
 * @property {'physical'|'lag'|'svi'|'loopback'|'mgmt'|'other'} kind
 * @property {Position|null} position  Physical ports only.
 * @property {boolean} uplink        Fixed/modular uplink port (SFP+/10G+ uplink module), as opposed to a front-panel access port.
 * @property {boolean} stackLink     Physical stack-interconnect port (e.g. Meraki "stack-link-a"); excluded from port mapping.
 * @property {string} description
 * @property {boolean} enabled        false when shutdown/disabled.
 * @property {'access'|'trunk'|'routed'|'unknown'} mode
 * @property {number|null} accessVlan  Untagged VLAN for access ports.
 * @property {number|null} nativeVlan  Untagged VLAN on trunks.
 * @property {number|null} voiceVlan
 * @property {number[]|'all'} allowedVlans  Tagged VLANs on trunks ([] for access).
 * @property {string|null} lag          LAG id this port is a member of, e.g. "1".
 * @property {'active'|'passive'|'static'|null} lagMode
 * @property {string|null} speed       Normalized: "auto", "10", "100", "1000", "10000", ...
 * @property {'auto'|'full'|'half'|null} duplex
 * @property {boolean} dhcpSnoopingTrust
 * @property {boolean} igmpSnooping     Per-port IGMP snooping participation (default true when globally enabled).
 * @property {boolean} edgePort         portfast / admin-edge / edge-port.
 * @property {boolean} bpduGuard
 * @property {boolean|null} poe         null when not stated.
 * @property {string|null} ipAddress   CIDR, routed ports / SVIs only, e.g. "10.0.0.1/24".
 * @property {string[]} extra          Port lines understood but with no canonical field (kept for review).
 *
 * @typedef {Object} SwitchConfig
 * @property {'cisco'|'fortinet'|'aruba'|'arista'} vendor
 * @property {string} os         e.g. "ios", "ios-xe", "nx-os", "fortiswitch-os", "fortigate-fortilink", "aos-s", "aos-cx", "eos".
 * @property {string|null} hostname
 * @property {string|null} model     Hardware model if derivable from config, e.g. "C9300-48P", "FS-148F", "JL256A / 2930F-48G".
 * @property {string|null} version
 * @property {number} stackMembers
 * @property {{id:number,name:string|null}[]} vlans
 * @property {Interface[]} interfaces  Physical ports, LAGs, SVIs, etc.
 * @property {Object} global
 * @property {{enabled:boolean, vlans:number[]}} global.dhcpSnooping
 * @property {{enabled:boolean, vlans:number[]}} global.igmpSnooping
 * @property {string|null} global.stpMode        "rstp" | "mstp" | "pvst" | "rapid-pvst" | null
 * @property {string|null} global.defaultGateway
 * @property {string[]} global.dns
 * @property {string[]} global.ntp
 * @property {string[]} global.syslog
 * @property {string|null} global.domain
 * @property {string|null} global.timezone
 * @property {string[]} unparsed  Top-level lines not understood (shown as warnings, never silently dropped).
 */

function emptyInterface(name, kind = 'physical') {
  return {
    name, kind, position: null, uplink: false, stackLink: false, description: '', enabled: true, mode: 'unknown',
    accessVlan: null, nativeVlan: null, voiceVlan: null, allowedVlans: [],
    lag: null, lagMode: null, speed: null, duplex: null,
    dhcpSnoopingTrust: false, igmpSnooping: true, edgePort: false, bpduGuard: false,
    poe: null, ipAddress: null, extra: [],
  };
}

function emptyConfig(vendor, os) {
  return {
    vendor, os, hostname: null, model: null, version: null, stackMembers: 1,
    vlans: [], interfaces: [],
    global: {
      dhcpSnooping: { enabled: false, vlans: [] },
      igmpSnooping: { enabled: false, vlans: [] },
      stpMode: null, defaultGateway: null, dns: [], ntp: [], syslog: [], domain: null, timezone: null,
    },
    unparsed: [],
  };
}

// "1,3-5,10" -> [1,3,4,5,10]; tolerates spaces and "add" prefixes stripped by caller.
function parseVlanList(str) {
  if (str == null) return [];
  const s = String(str).trim().toLowerCase();
  if (s === 'all') return 'all';
  if (s === '' || s === 'none') return [];
  const out = new Set();
  for (const part of s.split(/[,\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const a = +m[1], b = m[2] ? +m[2] : a;
    for (let v = Math.min(a, b); v <= Math.max(a, b); v++) out.add(v);
  }
  return [...out].sort((x, y) => x - y);
}

// [1,3,4,5,10] -> "1,3-5,10"
function formatVlanList(list, sep = ',') {
  if (list === 'all') return 'all';
  if (!list || !list.length) return '';
  const v = [...new Set(list)].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < v.length; i++) {
    let j = i;
    while (j + 1 < v.length && v[j + 1] === v[j] + 1) j++;
    parts.push(j > i ? `${v[i]}-${v[j]}` : `${v[i]}`);
    i = j;
  }
  return parts.join(sep);
}

function maskToPrefix(mask) {
  return mask.split('.').reduce((n, o) => n + ((+o).toString(2).match(/1/g) || []).length, 0);
}

// Add every VLAN a port or SVI references to config.vlans (unnamed). Sources like IOS create
// VLANs implicitly on "switchport access vlan 50"; targets like Junos/EXOS/OS10 need them declared.
function withReferencedVlans(config) {
  const have = new Set((config.vlans || []).map((v) => v.id));
  const add = (id) => { if (Number.isInteger(id) && id >= 1 && id <= 4094 && !have.has(id)) { have.add(id); config.vlans.push({ id, name: null }); } };
  config.vlans = config.vlans || [];
  for (const i of config.interfaces || []) {
    if (i.kind === 'svi') { add(Number(i.accessVlan ?? i.name)); continue; }
    if (i.mode === 'routed') continue;
    add(i.accessVlan); add(i.nativeVlan); add(i.voiceVlan);
    if (Array.isArray(i.allowedVlans)) i.allowedVlans.forEach(add);
  }
  config.vlans.sort((a, b) => a.id - b.id);
  return config;
}

module.exports = { emptyInterface, emptyConfig, parseVlanList, formatVlanList, maskToPrefix, withReferencedVlans };
