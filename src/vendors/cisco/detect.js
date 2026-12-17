'use strict';

const SIGNALS = [
  [/^interface (GigabitEthernet|FastEthernet|TenGigabitEthernet|TwoGigabitEthernet|TwentyFiveGigE|FortyGigabitEthernet|Port-channel)\d/m, 0.35, 'Cisco-style interface names (GigabitEthernet/Port-channel)'],
  [/^\s+switchport (mode|access vlan|trunk allowed vlan)/m, 0.2, 'IOS "switchport" port syntax'],
  [/^(Building configuration|Current configuration :)/m, 0.25, '"show running-config" header'],
  [/^spanning-tree mode (pvst|rapid-pvst|mst)$/m, 0.1, 'spanning-tree mode pvst/rapid-pvst/mst'],
  [/^version \d+\.\d+/m, 0.1, 'IOS "version" line'],
  [/^end\s*$/m, 0.05, 'trailing "end"'],
  [/^!\s*$/m, 0.05, '"!" separators'],
];
const NXOS = [
  [/^!Command: show running-config/m, 0.3, 'NX-OS "!Command:" header'],
  [/^feature (lacp|interface-vlan|vpc|dhcp|lldp)/m, 0.3, 'NX-OS "feature" statements'],
  [/^interface Ethernet\d+\/\d+/m, 0.3, 'NX-OS Ethernet<slot>/<port> interfaces'],
  [/^(switchname|vdc) /m, 0.1, 'NX-OS switchname/vdc'],
];

function detect(text) {
  const evidence = [];
  let score = 0, nx = 0;
  for (const [re, w, why] of SIGNALS) if (re.test(text)) { score += w; evidence.push(why); }
  for (const [re, w, why] of NXOS) if (re.test(text)) { nx += w; evidence.push(why); }
  if (nx >= 0.3) score = Math.max(score, 0) + nx;

  if (/^config (system|switch|vlan)/m.test(text) || /^\s+set \S+/m.test(text)) { score *= 0.2; evidence.push('penalty: FortiOS "config/set" syntax present'); }
  if (/^\s+vlan (access|trunk) /m.test(text) || /^hostname "/m.test(text)) { score *= 0.3; evidence.push('penalty: Aruba syntax present'); }
  if (/^! device: .*\bEOS-/m.test(text) || /^interface (Ethernet|Port-Channel|Vlan)\S*\n {3}\S/m.test(text)) { score *= 0.3; evidence.push('penalty: Arista EOS syntax present'); }
  if (/^sysname \S+/m.test(text) || /^\s*port link-type (access|trunk|hybrid)/m.test(text)) { score *= 0.3; evidence.push('penalty: HPE Comware syntax present'); }

  let os = 'ios';
  if (nx >= 0.3) os = 'nx-os';
  else {
    const ver = text.match(/^version (\d+)\.(\d+)/m);
    if (/^switch \d+ provision c9/im.test(text) || /Mgmt-vrf/.test(text) || /^license boot level network-/m.test(text) ||
        (ver && +ver[1] >= 16)) { os = 'ios-xe'; evidence.push('IOS-XE markers (Catalyst 9k / 16.x+ / Mgmt-vrf)'); }
  }
  return { score: Math.min(1, +score.toFixed(2)), os, evidence };
}

module.exports = { detect };
