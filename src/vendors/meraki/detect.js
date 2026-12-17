'use strict';
const { parseCSV } = require('./csv');
const { mapHeaderRow } = require('./columns');

// Meraki switches have no CLI; the artifact is the Dashboard "Switch ports"
// CSV export. Recognise it by header shape, not content, so it still works
// for a single-port export or an unusual column order.
function detect(text) {
  const t = String(text || '');
  const evidence = [];
  let score = 0;

  const rows = parseCSV(t);
  if (!rows.length) return { score: 0, os: 'meraki-ms', evidence };
  const mapped = mapHeaderRow(rows[0]);
  const canons = new Set(mapped.map((m) => m.canon).filter(Boolean));

  const has = (c) => canons.has(c);
  if (has('port')) { score += 0.25; evidence.push('Port column'); }
  if (has('type')) { score += 0.2; evidence.push('Type column'); }
  if (has('vlan')) { score += 0.2; evidence.push('VLAN column'); }
  if (has('switch')) { score += 0.15; evidence.push('Switch column'); }
  if (has('serial')) { score += 0.05; evidence.push('Serial column'); }
  if (has('allowedVlans')) { score += 0.1; evidence.push('Allowed VLANs column'); }
  if (has('stpGuard')) { score += 0.05; evidence.push('STP guard column'); }
  if (has('linkNegotiation')) { score += 0.05; evidence.push('Link negotiation column'); }

  // A config-file (CLI) sample is not a CSV at all: parseCSV will "succeed"
  // trivially (one field per line), so require at least a few comma-separated
  // columns on the header row to avoid false positives on plain text.
  if (rows[0].length < 3) score = Math.min(score, 0.1);

  return { score: Math.min(1, +score.toFixed(2)), os: 'meraki-ms', evidence };
}

module.exports = { detect };
