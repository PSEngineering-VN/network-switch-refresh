'use strict';

const CX_SIGNS = [
  [/^!Version ArubaOS-CX/m, 0.6, 'ArubaOS-CX version banner'],
  [/^!export-password/m, 0.2, 'CX export-password marker'],
  [/^interface \d+\/\d+\/\d+\s*$/m, 0.25, 'member/slot/port interface names'],
  [/^\s+vlan (access|trunk allowed|trunk native) /m, 0.25, 'interface-level vlan access/trunk'],
  [/^\s+no routing\s*$/m, 0.15, '"no routing" on ports'],
  [/^interface lag \d+/m, 0.15, '"interface lag" stanza'],
  [/dhcpv4-snooping/m, 0.15, 'dhcpv4-snooping keyword'],
  [/^vsx\s*$|^vsf member/m, 0.15, 'VSX/VSF stanza'],
];

const AOSS_SIGNS = [
  [/^; \S+ Configuration Editor; Created on release #/m, 0.7, 'AOS-S "Configuration Editor" header'],
  [/^\s+(untagged|tagged) [\dA-Za-z/,-]+\s*$/m, 0.3, 'VLAN-centric untagged/tagged port lists'],
  [/^trunk [\dA-Za-z/,-]+ trk\d+ (lacp|trunk)/im, 0.2, 'trkN trunk groups'],
  [/^hostname "/m, 0.1, 'quoted hostname'],
  [/admin-edge-port|bpdu-protection/m, 0.1, 'AOS-S spanning-tree port keywords'],
  [/^(sntp|timesync) /m, 0.05, 'sntp/timesync'],
  [/^dhcp-snooping( vlan| trust|\s*$)/m, 0.1, 'AOS-S dhcp-snooping syntax'],
];

function score(text, signs) {
  let s = 0; const ev = [];
  for (const [re, w, why] of signs) if (re.test(text)) { s += w; ev.push(why); }
  return { s: Math.min(1, s), ev };
}

function detect(text) {
  const cx = score(text, CX_SIGNS);
  const s = score(text, AOSS_SIGNS);
  if (cx.s === 0 && s.s === 0) return { score: 0, os: null, evidence: [] };
  return cx.s >= s.s
    ? { score: cx.s, os: 'aos-cx', evidence: cx.ev }
    : { score: s.s, os: 'aos-s', evidence: s.ev };
}

module.exports = { detect };
