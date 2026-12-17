'use strict';

const EXOS_SIGNS = [
  [/^#\s*Module devmgr configuration/m, 0.3, 'EXOS "show configuration" devmgr header'],
  [/^create vlan /m, 0.4, '"create vlan" (EXOS vlan-centric syntax)'],
  [/^configure vlan \S+ (add|delete) ports/m, 0.5, '"configure vlan ... add/delete ports"'],
  [/^configure ports? \S+ display-string/m, 0.3, '"configure ports display-string"'],
  [/^enable sharing \d+ grouping/m, 0.3, '"enable sharing ... grouping" (EXOS LACP syntax)'],
  [/^configure stpd /m, 0.25, '"configure stpd" spanning-tree domain syntax'],
  [/^enable inline-power ports/m, 0.15, 'EXOS inline-power syntax'],
  [/^configure snmp sysName/m, 0.2, '"configure snmp sysName"'],
];

const VOSS_SIGNS = [
  [/^vlan create \d+ name /m, 0.4, '"vlan create ... name" (VOSS vlan syntax)'],
  [/^vlan members add \d+ /m, 0.5, '"vlan members add"'],
  [/^interface GigabitEthernet \d+\/\d+\s*$/m, 0.3, '"interface GigabitEthernet M/P" slot/port block'],
  [/^mlt \d+ enable name/m, 0.3, '"mlt ... enable name" (VOSS MLT LAG)'],
  [/^spanning-tree mstp /m, 0.2, 'VOSS "spanning-tree mstp" port commands'],
  [/^router isis$/m, 0.25, 'VOSS "router isis" (SPB fabric)'],
  [/^spbm \d+/m, 0.25, 'VOSS "spbm" fabric config'],
  [/^default-vlan-id \d+/m, 0.25, '"default-vlan-id" (VOSS port native vlan)'],
];

function score(text, signs) {
  let s = 0; const ev = [];
  for (const [re, w, why] of signs) if (re.test(text)) { s += w; ev.push(why); }
  return { s: Math.min(1, s), ev };
}

function detect(text) {
  const t = String(text || '');
  const exos = score(t, EXOS_SIGNS);
  const voss = score(t, VOSS_SIGNS);
  if (exos.s === 0 && voss.s === 0) return { score: 0, os: null, evidence: [] };
  return exos.s >= voss.s
    ? { score: exos.s, os: 'exos', evidence: exos.ev }
    : { score: voss.s, os: 'voss', evidence: voss.ev };
}

module.exports = { detect };
