'use strict';

const JUNOS_SIGNALS = [
  [/^set (interfaces|vlans|system|protocols|routing-options|chassis|poe|virtual-chassis|ethernet-switching-options|switch-options|interface-range)\b/m, 0.5, '"set ..." Junos configuration mode line'],
  [/^(interfaces|vlans|system|protocols|routing-options|chassis|poe|virtual-chassis)\s*\{/m, 0.45, 'Junos top-level brace stanza'],
  [/^\s*(ge|xe|et|mge)-\d+\/\d+\/\d+\s*\{/m, 0.35, 'Junos fpc/pic/port interface stanza'],
  [/family ethernet-switching/m, 0.3, '"family ethernet-switching"'],
  [/^## Last changed:/m, 0.2, 'Junos "display set" header comment'],
  [/^\s*unit 0 \{/m, 0.1, 'Junos logical unit stanza'],
  [/^\s*ae\d+\s*\{|aggregated-ether-options/m, 0.15, 'Junos aggregated-ethernet (ae) LAG'],
  [/^\s*virtual-chassis\s*\{|^set virtual-chassis /m, 0.2, 'virtual-chassis stanza'],
  [/^\s*re0:/m, 0.1, 'Junos "re0:" routing-engine banner'],
];

function detectJunos(t) {
  let score = 0;
  const evidence = [];
  for (const [re, w, why] of JUNOS_SIGNALS) if (re.test(t)) { score += w; evidence.push(why); }
  return { score: Math.min(1, +score.toFixed(2)), os: 'junos', evidence };
}

// Mist switch template/device JSON: no brace/set syntax at all, so it needs
// its own structural check instead of a regex signal list.
function detectMist(t) {
  const trimmed = t.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  let data;
  try { data = JSON.parse(trimmed); } catch { return null; }
  const obj = Array.isArray(data) ? data[0] : data;
  if (!obj || typeof obj !== 'object') return null;
  const hasPortUsages = obj.port_usages && typeof obj.port_usages === 'object';
  const hasPortConfig = obj.port_config && typeof obj.port_config === 'object';
  const hasNetworks = obj.networks && typeof obj.networks === 'object';
  if (!(hasPortUsages || hasPortConfig) || !hasNetworks) return null;
  let score = 0.6;
  const evidence = ['Mist switch template/device JSON shape (port_config/port_usages + networks)'];
  if (hasPortUsages) { score += 0.2; evidence.push('port_usages present'); }
  if (hasPortConfig) { score += 0.1; evidence.push('port_config present'); }
  if (obj.additional_config_cmds) { score += 0.05; evidence.push('additional_config_cmds present'); }
  return { score: Math.min(1, +score.toFixed(2)), os: 'mist-json', evidence };
}

function detect(text) {
  const t = String(text || '');
  const mist = detectMist(t);
  if (mist) return mist;
  return detectJunos(t);
}

module.exports = { detect };
