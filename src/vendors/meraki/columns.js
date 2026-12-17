'use strict';
// Column header -> canonical field, matched by normalized name (lower-cased,
// punctuation/spaces stripped) so we're robust to Dashboard export revisions
// that reorder or lightly rename columns. Confidence noted per field.

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Confident (seen consistently across Dashboard "Switch ports" CSV exports):
//   Switch, Port, Name, Tags, Enabled, Type, VLAN, Voice VLAN, Allowed VLANs, RSTP, STP guard, Link negotiation
// Less certain (Dashboard version-dependent; included best-effort, see HANDOVER-style note in report):
//   Serial, PoE, Port schedule, Isolation, Trusted (DAI), UDLD, Access policy, Link aggregation/Aggregate group, Status, Mirror, LLDP/CDP
const ALIASES = {
  switch: ['switch', 'switchname', 'devicename'],
  serial: ['serial', 'deviceserial'],
  port: ['port', 'portid'],
  name: ['name', 'portname'],
  tags: ['tags'],
  enabled: ['enabled'],
  linkNegotiation: ['linknegotiation', 'speedduplex', 'speed'],
  poe: ['poe', 'poeenabled'],
  type: ['type', 'porttype'],
  vlan: ['vlan', 'accessvlan', 'nativevlan'],
  voiceVlan: ['voicevlan'],
  allowedVlans: ['allowedvlans', 'trunkvlans', 'allowedvlan'],
  rstp: ['rstp', 'rapidstp'],
  stpGuard: ['stpguard', 'spanningtreeguard'],
  lag: ['linkaggregation', 'aggregategroup', 'lag', 'lacp'],
  portSchedule: ['portschedule', 'schedule'],
  isolation: ['isolation', 'portisolation'],
  trusted: ['trusted', 'trusteddai', 'dai'],
  udld: ['udld'],
  accessPolicy: ['accesspolicy', 'accesspolicytype'],
  status: ['status', 'portstatus'],
  mirror: ['mirror', 'portmirror'],
  lldpCdp: ['lldpcdp', 'lldp', 'cdp'],
  notes: ['notes'],
};

const CANON_TO_HEADER = {
  switch: 'Switch', serial: 'Serial', port: 'Port', name: 'Name', tags: 'Tags', enabled: 'Enabled',
  linkNegotiation: 'Link negotiation', poe: 'PoE', type: 'Type', vlan: 'VLAN', voiceVlan: 'Voice VLAN',
  allowedVlans: 'Allowed VLANs', rstp: 'RSTP', stpGuard: 'STP guard', lag: 'Link aggregation',
  portSchedule: 'Port schedule', isolation: 'Isolation', trusted: 'Trusted', udld: 'UDLD',
  accessPolicy: 'Access policy', status: 'Status', mirror: 'Mirror', lldpCdp: 'LLDP/CDP',
};

// The header row we emit on generate(), in a fixed, documented order.
const OUTPUT_HEADERS = [
  'switch', 'serial', 'port', 'name', 'tags', 'enabled', 'linkNegotiation', 'poe', 'type', 'vlan',
  'voiceVlan', 'allowedVlans', 'rstp', 'stpGuard', 'lag', 'portSchedule', 'isolation', 'trusted',
  'udld', 'accessPolicy', 'status',
].map((k) => CANON_TO_HEADER[k]);

function mapHeaderRow(headerRow) {
  const normToCanon = new Map();
  for (const [canon, aliases] of Object.entries(ALIASES)) for (const a of aliases) normToCanon.set(a, canon);
  return headerRow.map((h) => ({ header: h, canon: normToCanon.get(norm(h)) || null }));
}

module.exports = { norm, ALIASES, CANON_TO_HEADER, OUTPUT_HEADERS, mapHeaderRow };
