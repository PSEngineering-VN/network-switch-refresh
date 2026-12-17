'use strict';

// HPE Comware 7 (H3C / FlexNetwork 5xxx) `display current-configuration` dumps.
// Interface names collide with Cisco (GigabitEthernet1/0/1), so lean on the
// block-separator and verb syntax that's unique to Comware.
const SIGNALS = [
  [/^sysname \S+/m, 0.3, '"sysname" hostname declaration'],
  [/^#\s*$/m, 0.15, '"#" block separators'],
  [/^\s*port link-type (access|trunk|hybrid)\s*$/m, 0.3, '"port link-type" port syntax'],
  [/^interface Bridge-Aggregation\d+/m, 0.25, 'Bridge-Aggregation LAG interfaces'],
  [/^interface Vlan-interface\d+/m, 0.2, 'Vlan-interface SVI'],
  [/^\s*undo shutdown\s*$/m, 0.15, '"undo shutdown" (Comware ports are up by default)'],
  [/^[<\[]\S+[>\]]/m, 0.1, 'Comware CLI prompt (<SW1>/[SW1])'],
  [/^irf member \d+/m, 0.2, '"irf member" IRF statements'],
  [/display current-configuration/m, 0.15, '"display current-configuration" command'],
  [/^\s*port trunk permit vlan/m, 0.15, '"port trunk permit vlan" trunk syntax'],
  [/^\s*port link-aggregation group \d+/m, 0.15, '"port link-aggregation group" LAG membership'],
];

function detect(text) {
  const t = String(text || '');
  let score = 0;
  const evidence = [];
  for (const [re, w, why] of SIGNALS) if (re.test(t)) { score += w; evidence.push(why); }
  return { score: Math.min(1, +score.toFixed(2)), os: 'comware7', evidence };
}

module.exports = { detect };
