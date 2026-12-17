'use strict';

// Dell SmartFabric OS10 looks a little like IOS (switchport/spanning-tree syntax) but the
// tells are: lowercase "interface ethernet<node>/<slot>/<port>", lowercase "port-channel",
// "mgmt1/1/1", "vlt-domain", and the "! Version 10.x" banner.
const SIGNALS = [
  [/^! Version 10\.\d+/m, 0.4, '"! Version 10.x" OS10 banner'],
  [/^interface ethernet\d+\/\d+\/\d+(:\d+)?\s*$/m, 0.35, 'lowercase "interface ethernetN/N/N" names'],
  [/^interface port-channel\d+/m, 0.2, 'lowercase "interface port-channel"'],
  [/^interface mgmt\d+\/\d+\/\d+/m, 0.15, '"interface mgmt1/1/1" management port'],
  [/^vlt-domain \d+/m, 0.3, 'vlt-domain block (OS10 VLT)'],
  [/^ vlt-port-channel \d+/m, 0.15, 'vlt-port-channel member'],
  [/^ switchport access vlan \d+\s*$/m, 0.1, 'lowercase "switchport access vlan"'],
];

function detect(text) {
  const t = String(text || '');
  let score = 0;
  const evidence = [];
  for (const [re, w, why] of SIGNALS) if (re.test(t)) { score += w; evidence.push(why); }

  // Other vendors' lowercase interface stanzas shouldn't be mistaken for OS10.
  if (/^interface (GigabitEthernet|FastEthernet|TenGigabitEthernet|Port-channel)\d/m.test(t)) { score *= 0.2; evidence.push('penalty: Cisco-style capitalized interface names present'); }
  if (/^! device: .*\bEOS-/m.test(t) || /^interface (Ethernet|Port-Channel|Vlan)\S*\n {3}\S/m.test(t)) { score *= 0.2; evidence.push('penalty: Arista EOS syntax present'); }
  if (/^config (system|switch|vlan)/m.test(t) || /^\s+set \S+/m.test(t)) { score *= 0.2; evidence.push('penalty: FortiOS "config/set" syntax present'); }
  if (/^\s+vlan (access|trunk) /m.test(t) || /^hostname "/m.test(t)) { score *= 0.2; evidence.push('penalty: Aruba syntax present'); }

  return { score: Math.min(1, +score.toFixed(2)), os: 'os10', evidence };
}

module.exports = { detect };
