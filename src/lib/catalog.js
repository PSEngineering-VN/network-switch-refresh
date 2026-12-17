'use strict';
// Replacement-hardware catalog. Each model expands to concrete port names per
// stack member, so generators never have to guess interface naming.

function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; }

function block(member, module, ports, nameFn, speed, uplink, poe) {
  return ports.map((p) => ({
    name: nameFn(member, p), position: { member, module, port: p }, speed, uplink, poe,
  }));
}

const MODELS = [
  // ---- Cisco (IOS-XE) ----
  {
    id: 'cisco-c9300-48p', vendor: 'cisco', os: 'ios-xe', label: 'Catalyst 9300-48P (48x1G PoE+, 4x10G NM)', maxMembers: 8,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `GigabitEthernet${m}/0/${p}`, '1000', false, true),
      ...block(m, 1, range(1, 4), (m, p) => `TenGigabitEthernet${m}/1/${p}`, '10000', true, false),
    ],
  },
  {
    id: 'cisco-c9300-24p', vendor: 'cisco', os: 'ios-xe', label: 'Catalyst 9300-24P (24x1G PoE+, 4x10G NM)', maxMembers: 8,
    ports: (m) => [
      ...block(m, 0, range(1, 24), (m, p) => `GigabitEthernet${m}/0/${p}`, '1000', false, true),
      ...block(m, 1, range(1, 4), (m, p) => `TenGigabitEthernet${m}/1/${p}`, '10000', true, false),
    ],
  },
  {
    id: 'cisco-c9200l-48p-4x', vendor: 'cisco', os: 'ios-xe', label: 'Catalyst 9200L-48P-4X (48x1G PoE+, 4x10G)', maxMembers: 8,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `GigabitEthernet${m}/0/${p}`, '1000', false, true),
      ...block(m, 1, range(1, 4), (m, p) => `TenGigabitEthernet${m}/1/${p}`, '10000', true, false),
    ],
  },
  {
    id: 'cisco-c9200l-24p-4g', vendor: 'cisco', os: 'ios-xe', label: 'Catalyst 9200L-24P-4G (24x1G PoE+, 4x1G)', maxMembers: 8,
    ports: (m) => [
      ...block(m, 0, range(1, 24), (m, p) => `GigabitEthernet${m}/0/${p}`, '1000', false, true),
      ...block(m, 1, range(1, 4), (m, p) => `GigabitEthernet${m}/1/${p}`, '1000', true, false),
    ],
  },
  // ---- Fortinet (FortiSwitchOS standalone CLI; no stacking) ----
  {
    id: 'fortinet-fs-148f-fpoe', vendor: 'fortinet', os: 'fortiswitch-os', label: 'FortiSwitch 148F-FPOE (48x1G PoE+, 4x10G)', maxMembers: 1,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `port${p}`, '1000', false, true),
      ...block(m, 0, range(49, 52), (m, p) => `port${p}`, '10000', true, false),
    ],
  },
  {
    id: 'fortinet-fs-124f-fpoe', vendor: 'fortinet', os: 'fortiswitch-os', label: 'FortiSwitch 124F-FPOE (24x1G PoE+, 4x10G)', maxMembers: 1,
    ports: (m) => [
      ...block(m, 0, range(1, 24), (m, p) => `port${p}`, '1000', false, true),
      ...block(m, 0, range(25, 28), (m, p) => `port${p}`, '10000', true, false),
    ],
  },
  {
    id: 'fortinet-fs-448e-fpoe', vendor: 'fortinet', os: 'fortiswitch-os', label: 'FortiSwitch 448E-FPOE (48x1G PoE+, 4x10G)', maxMembers: 1,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `port${p}`, '1000', false, true),
      ...block(m, 0, range(49, 52), (m, p) => `port${p}`, '10000', true, false),
    ],
  },
  // ---- Aruba ----
  {
    id: 'aruba-6300m-48g-poe', vendor: 'aruba', os: 'aos-cx', label: 'Aruba CX 6300M 48G PoE (JL661A, 4x SFP56)', maxMembers: 10,
    ports: (m) => [
      ...block(m, 1, range(1, 48), (m, p) => `${m}/1/${p}`, '1000', false, true),
      ...block(m, 1, range(49, 52), (m, p) => `${m}/1/${p}`, '25000', true, false),
    ],
  },
  {
    id: 'aruba-6200f-48g-poe', vendor: 'aruba', os: 'aos-cx', label: 'Aruba CX 6200F 48G PoE (JL727A, 4x SFP+)', maxMembers: 8,
    ports: (m) => [
      ...block(m, 1, range(1, 48), (m, p) => `${m}/1/${p}`, '1000', false, true),
      ...block(m, 1, range(49, 52), (m, p) => `${m}/1/${p}`, '10000', true, false),
    ],
  },
  {
    id: 'aruba-6100-48g-poe', vendor: 'aruba', os: 'aos-cx', label: 'Aruba CX 6100 48G PoE (JL675A, 4x SFP+)', maxMembers: 1,
    ports: (m) => [
      ...block(m, 1, range(1, 48), (m, p) => `${m}/1/${p}`, '1000', false, true),
      ...block(m, 1, range(49, 52), (m, p) => `${m}/1/${p}`, '10000', true, false),
    ],
  },
  {
    id: 'aruba-2930f-48g-poe', vendor: 'aruba', os: 'aos-s', label: 'Aruba 2930F 48G PoE+ (JL256A, 4x SFP+)', maxMembers: 8,
    // AOS-S: standalone ports are "1".."52"; VSF-stacked ports are "<member>/<port>".
    ports: (m, members) => [
      ...block(m, 0, range(1, 48), (m, p) => (members > 1 ? `${m}/${p}` : `${p}`), '1000', false, true),
      ...block(m, 0, range(49, 52), (m, p) => (members > 1 ? `${m}/${p}` : `${p}`), '10000', true, false),
    ],
  },
  // ---- Arista (EOS; no stacking - MLAG pairs are separate configs) ----
  {
    id: 'arista-720xp-48y6', vendor: 'arista', os: 'eos', label: 'Arista 720XP-48Y6 (48x1G PoE, 6x25G SFP)', maxMembers: 1,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `Ethernet${p}`, '1000', false, true),
      ...block(m, 0, range(49, 54), (m, p) => `Ethernet${p}`, '25000', true, false),
    ],
  },
  {
    id: 'arista-7050tx3-48c8', vendor: 'arista', os: 'eos', label: 'Arista 7050TX3-48C8 (48x10GBASE-T, 8x100G QSFP)', maxMembers: 1,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `Ethernet${p}`, '10000', false, false),
      ...block(m, 0, range(49, 56), (m, p) => `Ethernet${p}/1`, '100000', true, false),
    ],
  },
  // Vendors added later keep their models next to their parser.
  ...require('../vendors/juniper/models').MODELS,
  ...require('../vendors/meraki/models').MERAKI_MODELS,
  ...require('../vendors/dell/models').MODELS,
  ...require('../vendors/comware/models').MODELS,
  ...require('../vendors/extreme/models').EXTREME_MODELS,
];

function publicCatalog() {
  return MODELS.map(({ id, vendor, os, label, maxMembers }) => ({ id, vendor, os, label, maxMembers }));
}

function getModel(id) {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`Unknown target model: ${id}`);
  return m;
}

// Concrete port list for a target build, e.g. 2-member 9300 stack -> 104 ports.
function expandPorts(id, members = 1) {
  const m = getModel(id);
  const n = Math.max(1, Math.min(members, m.maxMembers));
  const out = [];
  for (let i = 1; i <= n; i++) out.push(...m.ports(i, n));
  return out;
}

module.exports = { MODELS, publicCatalog, getModel, expandPorts };
