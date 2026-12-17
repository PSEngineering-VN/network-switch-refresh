'use strict';
// Dell SmartFabric OS10 replacement models, in the exact shape of src/lib/catalog.js MODELS.
// Not registered in the shared catalog by this module — the caller (or test) pushes these
// into catalog.MODELS when it wants OS10 targets alongside the built-in list.

function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; }

function block(member, module, ports, nameFn, speed, uplink, poe) {
  return ports.map((p) => ({
    name: nameFn(member, p), position: { member, module, port: p }, speed, uplink, poe,
  }));
}

const MODELS = [
  // S4148T-ON: 48x10GBASE-T access + 2x40G QSFP+ + 4x100G QSFP28 uplinks, fixed 1U, no stacking on OS10.
  {
    id: 'dell-s4148t-on', vendor: 'dell', os: 'os10', label: 'Dell S4148T-ON (48x10GBASE-T, 2x40G + 4x100G QSFP28)', maxMembers: 1,
    ports: (m) => [
      ...block(m, 1, range(1, 48), (m, p) => `ethernet${m}/1/${p}`, '10000', false, false),
      ...block(m, 1, range(49, 50), (m, p) => `ethernet${m}/1/${p}`, '40000', true, false),
      ...block(m, 1, range(51, 54), (m, p) => `ethernet${m}/1/${p}`, '100000', true, false),
    ],
  },
  // S5248F-ON: 48x25G SFP28 access + 4x100G + 2x200G QSFP28 uplinks, fixed 1U, no stacking on OS10.
  {
    id: 'dell-s5248f-on', vendor: 'dell', os: 'os10', label: 'Dell S5248F-ON (48x25G SFP28, 4x100G + 2x200G QSFP28)', maxMembers: 1,
    ports: (m) => [
      ...block(m, 1, range(1, 48), (m, p) => `ethernet${m}/1/${p}`, '25000', false, false),
      ...block(m, 1, range(49, 52), (m, p) => `ethernet${m}/1/${p}`, '100000', true, false),
      ...block(m, 1, range(53, 54), (m, p) => `ethernet${m}/1/${p}`, '200000', true, false),
    ],
  },
];

module.exports = { MODELS };
