'use strict';
// Meraki MS catalog entries, same shape as src/lib/catalog.js MODELS.
// Port names are just the port number (as the Dashboard CSV shows them);
// stacking is expressed via the Switch column, not the port name.

function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; }

function block(member, module, ports, nameFn, speed, uplink, poe) {
  return ports.map((p) => ({
    name: nameFn(member, p), position: { member, module, port: p }, speed, uplink, poe,
  }));
}

const MERAKI_MODELS = [
  {
    id: 'meraki-ms130-48p', vendor: 'meraki', os: 'meraki-ms', label: 'Meraki MS130-48P (48x1G PoE+, 4x10G SFP+)', maxMembers: 1,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `${p}`, '1000', false, true),
      ...block(m, 1, range(49, 52), (m, p) => `${p}`, '10000', true, false),
    ],
  },
  {
    id: 'meraki-ms250-48fp', vendor: 'meraki', os: 'meraki-ms', label: 'Meraki MS250-48FP (48x1G PoE, 4x10G SFP+, stackable)', maxMembers: 8,
    ports: (m) => [
      ...block(m, 0, range(1, 48), (m, p) => `${p}`, '1000', false, true),
      ...block(m, 1, range(49, 52), (m, p) => `${p}`, '10000', true, false),
    ],
  },
];

module.exports = { MERAKI_MODELS };
