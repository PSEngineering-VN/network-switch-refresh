'use strict';

const SIGNALS = [
  { re: /^#config-version=(FS|S\d{3})/m, w: 0.6, os: 'fortiswitch-os', msg: 'FortiSwitch #config-version header' },
  { re: /^#config-version=FG/m, w: 0.3, os: 'fortigate-fortilink', msg: 'FortiGate #config-version header' },
  { re: /^\s*config switch-controller managed-switch\b/m, w: 0.6, os: 'fortigate-fortilink', msg: 'config switch-controller managed-switch (FortiLink)' },
  { re: /^\s*config switch (interface|physical-port|trunk)\b/m, w: 0.4, os: 'fortiswitch-os', msg: 'config switch interface/physical-port/trunk' },
  { re: /^\s*config switch vlan\b/m, w: 0.2, os: 'fortiswitch-os', msg: 'config switch vlan' },
  { re: /^\s*set fortilink enable\b/m, w: 0.2, os: 'fortigate-fortilink', msg: 'set fortilink enable' },
  { re: /^\s*config system (global|interface)\b/m, w: 0.15, os: null, msg: 'FortiOS "config system ..." block' },
  { re: /^\s*edit\s+"?[\w.-]+"?\s*$[\s\S]*?^\s*next\s*$/m, w: 0.15, os: null, msg: 'FortiOS edit/next block structure' },
];

function detect(text) {
  const t = String(text || '');
  let score = 0;
  const evidence = [];
  const osVotes = { 'fortiswitch-os': 0, 'fortigate-fortilink': 0 };
  for (const s of SIGNALS) {
    if (s.re.test(t)) {
      score += s.w;
      evidence.push(s.msg);
      if (s.os) osVotes[s.os] += s.w;
    }
  }
  // A managed-switch block wins: the text is a FortiGate even if it also has switch-ish blocks.
  const os = /config switch-controller managed-switch/.test(t) ? 'fortigate-fortilink'
    : osVotes['fortiswitch-os'] >= osVotes['fortigate-fortilink'] ? 'fortiswitch-os' : 'fortigate-fortilink';
  return { score: Math.min(1, Math.round(score * 100) / 100), os, evidence };
}

module.exports = { detect };
