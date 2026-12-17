'use strict';
// Extreme replacement-hardware catalog entries, in the same shape as src/lib/catalog.js MODELS.
// Not registered into the shared catalog (that file is owned by another agent) - tests push
// these into a local copy of MODELS before running mapConfig.

function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; }

function block(member, module, ports, nameFn, speed, uplink, poe) {
  return ports.map((p) => ({
    name: nameFn(member, p), position: { member, module, port: p }, speed, uplink, poe,
  }));
}

const EXTREME_MODELS = [
  // ---- EXOS / Switch Engine ----
  // High confidence: well-documented SummitStack platform. Standalone ports are "1".."52";
  // stacked (SummitStack, up to 8 members) ports are "<member>:<port>", matching the AOS-S
  // stacked-vs-standalone naming trick in src/lib/catalog.js (aruba-2930f-48g-poe).
  {
    id: 'extreme-x440-g2-48p-10ge4', vendor: 'extreme', os: 'exos', label: 'Extreme X440-G2-48p-10GE4 (48x1G PoE+, 4x10G uplink module)', maxMembers: 8,
    ports: (m, members) => [
      ...block(m, 0, range(1, 48), (m, p) => (members > 1 ? `${m}:${p}` : `${p}`), '1000', false, true),
      ...block(m, 0, range(49, 52), (m, p) => (members > 1 ? `${m}:${p}` : `${p}`), '10000', true, false),
    ],
  },
  // Medium confidence: 5420F ships Fabric Engine (VOSS) by default but is a dual-personality
  // ("Universal Hardware") platform that can run Switch Engine (EXOS) after conversion.
  // "4XE" = 4x fixed 25GbE SFP28 uplinks; treated here as 10/25G-capable uplinks.
  {
    id: 'extreme-5420f-48p-4xe-exos', vendor: 'extreme', os: 'exos', label: 'Extreme 5420F-48P-4XE running Switch Engine (48x1G PoE+, 4x25G uplink)', maxMembers: 8,
    ports: (m, members) => [
      ...block(m, 0, range(1, 48), (m, p) => (members > 1 ? `${m}:${p}` : `${p}`), '1000', false, true),
      ...block(m, 0, range(49, 52), (m, p) => (members > 1 ? `${m}:${p}` : `${p}`), '25000', true, false),
    ],
  },
  // ---- VOSS / Fabric Engine ----
  // 5520-48T-8XE: 48x1GbE RJ45 (slot 1) + 8 fixed 10/25GbE SFP28 uplinks (1/49-1/56).
  // Medium confidence on exact front-panel numbering - verify against the datasheet.
  {
    id: 'extreme-5520-48t-voss', vendor: 'extreme', os: 'voss', label: 'Extreme 5520-48T-8XE (Fabric Engine/VOSS, 48x1G, 8x25G uplink)', maxMembers: 8,
    ports: (m) => [
      ...block(m, 1, range(1, 48), (m, p) => `${m}/${p}`, '1000', false, true),
      ...block(m, 1, range(49, 56), (m, p) => `${m}/${p}`, '25000', true, false),
    ],
  },
  // Medium confidence: 5420M-48W-4YE - 48x mGig (2.5G-capable) PoE++ ports plus 4 fixed
  // 25GbE ("4YE") uplinks. VIM-based uplinks on some 5420 SKUs appear as slot 2 (e.g. "2/1");
  // this entry fixes uplinks on slot 1 since the -4YE variant has them built in, not VIM-based.
  {
    id: 'extreme-5420m-48w-4ye-voss', vendor: 'extreme', os: 'voss', label: 'Extreme 5420M-48W-4YE (Fabric Engine/VOSS, 48x mGig PoE++, 4x25G uplink)', maxMembers: 8,
    ports: (m) => [
      ...block(m, 1, range(1, 48), (m, p) => `${m}/${p}`, '1000', false, true),
      ...block(m, 1, range(49, 52), (m, p) => `${m}/${p}`, '25000', true, false),
    ],
  },
];

module.exports = { EXTREME_MODELS };
