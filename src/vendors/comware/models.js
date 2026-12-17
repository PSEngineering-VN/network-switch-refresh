'use strict';
// Catalog entries for HPE Comware replacement models, in the exact shape
// src/lib/catalog.js MODELS uses. Not registered there (out of scope for this
// module) - the coordinator folds this into the shared catalog.

function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; }

function block(member, module, ports, nameFn, speed, uplink, poe) {
  return ports.map((p) => ({
    name: nameFn(member, p), position: { member, module, port: p }, speed, uplink, poe,
  }));
}

const MODELS = [
  {
    id: 'comware-5130-48g-poe-4sfp', vendor: 'comware', os: 'comware7',
    label: 'HPE 5130-48G-PoE+-4SFP+ (JG937A)', maxMembers: 9,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `GigabitEthernet${m}/0/${p}`, '1000', false, true),
      ...block(m, 0, range(49, 52), (m, p) => `Ten-GigabitEthernet${m}/0/${p}`, '10000', true, false),
    ],
  },
  {
    id: 'comware-5140-48g-poe-4sfp', vendor: 'comware', os: 'comware7',
    label: 'HPE 5140-48G-PoE+-4SFP+', maxMembers: 9,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `GigabitEthernet${m}/0/${p}`, '1000', false, true),
      ...block(m, 0, range(49, 52), (m, p) => `Ten-GigabitEthernet${m}/0/${p}`, '10000', true, false),
    ],
  },
];

module.exports = { MODELS };
