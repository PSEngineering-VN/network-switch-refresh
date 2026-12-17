'use strict';

// Comware 7 interface names: GigabitEthernet<m>/0/<p>, Ten-GigabitEthernet<m>/0/<p>,
// FortyGigE<m>/0/<p>, M-GigabitEthernet0/0/0 (mgmt), Bridge-Aggregation<N> (lag),
// Vlan-interface<N> (svi), LoopBack<N>. Pasted output may abbreviate: GE1/0/1, XGE1/0/49,
// BAGG1, Vlan-int10.
const ABBREV = [
  [/^(xge|ten-gigabitethernet)(?=\d)/i, 'Ten-GigabitEthernet'],
  [/^(fgige|fortygige)(?=\d)/i, 'FortyGigE'],
  [/^(ge|gigabitethernet)(?=\d)/i, 'GigabitEthernet'],
  [/^(bagg|bridge-aggregation)(?=\d)/i, 'Bridge-Aggregation'],
  [/^(vlan-int|vlan-interface)(?=\d)/i, 'Vlan-interface'],
  [/^(lo|loopback)(?=\d)/i, 'LoopBack'],
];

function normalizeName(raw) {
  const s = raw.replace(/\s+/g, '');
  for (const [re, full] of ABBREV) if (re.test(s)) return s.replace(re, full);
  return s;
}

const PHYSICAL = /^(GigabitEthernet|Ten-GigabitEthernet|FortyGigE)(\d+)\/(\d+)\/(\d+)$/i;
const UPLINK_PREFIX = /^(Ten-GigabitEthernet|FortyGigE)/i;

// Returns {kind, name, position?, uplink?} for a normalized Comware interface name.
function classify(raw) {
  const name = normalizeName(raw.trim());
  let m;
  if ((m = name.match(/^Bridge-Aggregation(\d+)$/i))) return { kind: 'lag', name: m[1] };
  if ((m = name.match(/^Vlan-interface(\d+)$/i))) return { kind: 'svi', name: m[1] };
  if (/^LoopBack\d+$/i.test(name)) return { kind: 'loopback', name };
  if (/^M-GigabitEthernet0\/0\/0$/i.test(name)) return { kind: 'mgmt', name };
  if ((m = name.match(PHYSICAL))) {
    const member = +m[2], module = +m[3], port = +m[4];
    const uplink = UPLINK_PREFIX.test(m[1]);
    return { kind: 'physical', name, position: { member, module, port }, uplink };
  }
  return { kind: 'other', name };
}

module.exports = { normalizeName, classify };
