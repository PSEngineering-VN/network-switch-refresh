'use strict';

// EOS looks a lot like IOS; the reliable tells are the "! device:" banner,
// three-space indentation under Ethernet/Port-Channel/Vlan stanzas, unslotted
// "EthernetN" names, the capital-C "Port-Channel", and MLAG/EOS-only blocks.
const SIGNALS = [
  [/^! device: .*\bEOS-/m, 0.6, '"! device: ... EOS-x" banner'],
  [/^interface (Ethernet|Port-Channel|Vlan)\S*\n {3}\S/m, 0.35, 'three-space indented interface stanzas'],
  [/^interface Ethernet\d+\s*$/m, 0.3, 'unslotted EthernetN interface names'],
  [/^interface Port-Channel\d+/m, 0.2, '"Port-Channel" (capital C) LAG interfaces'],
  [/^! Command: show running-config/m, 0.15, '"! Command:" header'],
  [/^(mlag configuration|daemon TerminAttr|management api http-commands)\s*$/m, 0.2, 'EOS-only blocks (mlag/TerminAttr/eAPI)'],
  [/^(boot system flash:.*\.swi|transceiver qsfp default-mode|no aaa root)/m, 0.2, 'EOS boot image / transceiver / aaa root'],
];

function detect(text) {
  const t = String(text || '');
  let score = 0;
  const evidence = [];
  for (const [re, w, why] of SIGNALS) if (re.test(t)) { score += w; evidence.push(why); }
  return { score: Math.min(1, +score.toFixed(2)), os: 'eos', evidence };
}

module.exports = { detect };
