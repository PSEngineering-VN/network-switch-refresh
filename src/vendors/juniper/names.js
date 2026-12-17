'use strict';

// Junos EX/QFX interface names: ge-0/0/0, xe-0/2/0, mge-0/0/0, et-0/0/0 (physical,
// fpc/pic/port), ae0 (LAG), irb.N / vlan.N (SVI, handled by the caller, not here),
// me0 / em0 / vme (mgmt), lo0 (loopback).
function classify(raw) {
  const name = raw.trim();
  let m;
  if ((m = name.match(/^ae(\d+)$/))) return { kind: 'lag', name: m[1] };
  if (/^lo\d+$/.test(name)) return { kind: 'loopback', name };
  if (/^(me|em|vme)\d*$/.test(name)) return { kind: 'mgmt', name };
  if ((m = name.match(/^(ge|xe|et|mge)-(\d+)\/(\d+)\/(\d+)$/))) {
    const [, prefix, fpc, pic, port] = m;
    // ge-* are front-panel 1G access ports; xe-/et-/mge-* are the SFP+/QSFP uplink cages.
    const uplink = prefix !== 'ge';
    return { kind: 'physical', name, position: { member: +fpc + 1, module: +pic, port: +port }, uplink };
  }
  return { kind: 'other', name };
}

module.exports = { classify };
