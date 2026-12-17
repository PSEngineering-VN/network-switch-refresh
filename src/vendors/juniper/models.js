'use strict';
// Juniper replacement-hardware catalog entries, in the exact shape used by
// src/lib/catalog.js MODELS. Junos ports are 0-based (fpc/pic/port); member
// (1-based) = fpc + 1, matching the mapping engine's Position convention.

function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; }

function block(member, module, ports, nameFn, speed, uplink, poe) {
  return ports.map((p) => ({
    name: nameFn(member, p), position: { member, module, port: p }, speed, uplink, poe,
  }));
}

const MODELS = [
  {
    // 48x1G PoE+ (ge-<fpc>/0/0-47), 4x10G SFP+ uplinks (xe-<fpc>/2/0-3). VSF/VC up to 10 members.
    id: 'juniper-ex4100-48p', vendor: 'juniper', os: 'junos', label: 'Juniper EX4100-48P (48x1G PoE+, 4x10G SFP+, VC)', maxMembers: 10,
    ports: (m) => {
      const fpc = m - 1;
      return [
        ...block(m, 0, range(0, 47), (mm, p) => `ge-${fpc}/0/${p}`, '1000', false, true),
        ...block(m, 2, range(0, 3), (mm, p) => `xe-${fpc}/2/${p}`, '10000', true, false),
      ];
    },
  },
  {
    // 48x1G PoE+ (ge-<fpc>/0/0-47), 4x10G uplinks (xe-<fpc>/1/0-3). VC up to 4 members.
    id: 'juniper-ex2300-48p', vendor: 'juniper', os: 'junos', label: 'Juniper EX2300-48P (48x1G PoE+, 4x10G, VC)', maxMembers: 4,
    ports: (m) => {
      const fpc = m - 1;
      return [
        ...block(m, 0, range(0, 47), (mm, p) => `ge-${fpc}/0/${p}`, '1000', false, true),
        ...block(m, 1, range(0, 3), (mm, p) => `xe-${fpc}/1/${p}`, '10000', true, false),
      ];
    },
  },
];

module.exports = { MODELS };
