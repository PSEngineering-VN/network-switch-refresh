'use strict';

// Order matters: "twe" must be tried before "tw".
const ABBREV = [
  [/^(twe|twentyfivegige)(?=\d)/i, 'TwentyFiveGigE'],
  [/^(gi|gig|gigabitethernet)(?=\d)/i, 'GigabitEthernet'],
  [/^(fa|fastethernet)(?=\d)/i, 'FastEthernet'],
  [/^(te|ten|tengigabitethernet)(?=\d)/i, 'TenGigabitEthernet'],
  [/^(tw|twogigabitethernet)(?=\d)/i, 'TwoGigabitEthernet'],
  [/^(fi|fivegigabitethernet)(?=\d)/i, 'FiveGigabitEthernet'],
  [/^(fo|fortygigabitethernet)(?=\d)/i, 'FortyGigabitEthernet'],
  [/^(hu|hundredgige)(?=\d)/i, 'HundredGigE'],
  [/^(po|port-channel)(?=\d)/i, 'Port-channel'],
  [/^(eth|ethernet)(?=\d)/i, 'Ethernet'],
  [/^(vl|vlan)(?=\d)/i, 'Vlan'],
  [/^(lo|loopback)(?=\d)/i, 'Loopback'],
];

function normalizeName(raw) {
  const s = raw.replace(/\s+/g, '');
  for (const [re, full] of ABBREV) if (re.test(s)) return s.replace(re, full);
  return s;
}

const PHYSICAL = /^(GigabitEthernet|FastEthernet|TenGigabitEthernet|TwoGigabitEthernet|FiveGigabitEthernet|TwentyFiveGigE|FortyGigabitEthernet|HundredGigE|Ethernet)(\d+(?:\/\d+)*)$/;
const UPLINK_PREFIX = /^(TenGigabitEthernet|TwentyFiveGigE|FortyGigabitEthernet|HundredGigE)/;

// Returns {kind, name, position?, uplink?} for a normalized Cisco interface name.
function classify(name) {
  let m;
  if ((m = name.match(/^Port-channel(\d+)$/i))) return { kind: 'lag', name: m[1] };
  if ((m = name.match(/^Vlan(\d+)$/i))) return { kind: 'svi', name: m[1] };
  if (/^Loopback\d+$/i.test(name)) return { kind: 'loopback', name };
  if (/^mgmt\d+$/i.test(name) || /^FastEthernet\d+$/.test(name)) return { kind: 'mgmt', name };
  if ((m = name.match(PHYSICAL))) {
    const nums = m[2].split('/').map(Number);
    if (nums.length === 1) return { kind: 'mgmt', name };
    const [member, module, port] = nums.length >= 3 ? nums.slice(-3) : [1, 0, nums[1]];
    // Fixed 48-port Catalysts number their SFP uplinks Gi1/0/49-52.
    const uplink = UPLINK_PREFIX.test(name) || module > 0 ||
      (/^(GigabitEthernet|FastEthernet)/.test(name) && nums.length >= 3 && port > 48);
    return { kind: 'physical', name, position: { member, module, port }, uplink };
  }
  return { kind: 'other', name };
}

module.exports = { normalizeName, classify };
