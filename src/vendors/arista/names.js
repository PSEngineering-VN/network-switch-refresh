'use strict';

// EOS names: Ethernet1, Ethernet49/1 (QSFP lane / breakout), Ethernet3/1/1 (modular chassis),
// Port-Channel10, Vlan100, Management1, Loopback0.
function classify(raw) {
  const name = raw.replace(/\s+/g, '');
  let m;
  if ((m = name.match(/^Port-?Channel(\d+)$/i))) return { kind: 'lag', name: m[1] };
  if ((m = name.match(/^Vlan(\d+)$/i))) return { kind: 'svi', name: m[1] };
  if (/^Loopback\d+$/i.test(name)) return { kind: 'loopback', name };
  if (/^Management\d+(\/\d+)?$/i.test(name)) return { kind: 'mgmt', name };
  if ((m = name.match(/^Ethernet(\d+(?:\/\d+)*)$/i))) {
    const nums = m[1].split('/').map(Number);
    // Ethernet<port>, Ethernet<port>/<lane>, Ethernet<slot>/<port>/<lane>.
    // Lanes share the front-panel port's position; mapping keeps config order for ties.
    const module = nums.length === 3 ? nums[0] : 0;
    const port = nums.length === 3 ? nums[1] : nums[0];
    // A lane suffix means a QSFP/OSFP cage, i.e. a high-speed uplink.
    const uplink = nums.length >= 2;
    return { kind: 'physical', name: `Ethernet${m[1]}`, position: { member: 1, module, port }, uplink };
  }
  return { kind: 'other', name };
}

module.exports = { classify };
