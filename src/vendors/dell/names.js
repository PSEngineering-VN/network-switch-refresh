'use strict';

// OS10 names: ethernet1/1/1 (node/slot/port), ethernet1/1/49:1 (breakout lane of a QSFP port),
// port-channel10, vlan10, mgmt1/1/1, loopback0.
// Uplink slots (QSFP/QSFP28 cages) are numbered above the fixed access-port range on a given
// model; names.js can't know the model's base count, so it treats any breakout lane (":N"
// suffix) as an uplink tell, same as Arista's lane suffix. Plain, non-breakout ports are left
// uplink:false here; the catalog's per-model `uplink` flag is what actually drives mapping.
function classify(raw) {
  const name = raw.replace(/\s+/g, '').toLowerCase();
  let m;
  if ((m = name.match(/^port-channel(\d+)$/))) return { kind: 'lag', name: m[1] };
  if ((m = name.match(/^vlan(\d+)$/))) return { kind: 'svi', name: m[1] };
  if (/^loopback\d+$/.test(name)) return { kind: 'loopback', name };
  if (/^mgmt\d+(\/\d+){0,2}$/.test(name)) return { kind: 'mgmt', name };
  if ((m = name.match(/^ethernet(\d+)\/(\d+)\/(\d+)(?::(\d+))?$/))) {
    const [, node, slot, port] = m;
    const uplink = m[4] != null; // breakout lane
    return {
      kind: 'physical',
      name: `ethernet${node}/${slot}/${port}${m[4] != null ? `:${m[4]}` : ''}`,
      position: { member: +node, module: +slot, port: +port },
      uplink,
    };
  }
  return { kind: 'other', name };
}

module.exports = { classify };
