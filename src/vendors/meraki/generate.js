'use strict';
const { formatVlanList } = require('../../model');
const { writeCSV } = require('./csv');
const { OUTPUT_HEADERS } = require('./columns');

const posKey = (i) => { const p = i.position || { member: 99, module: 99, port: 999 }; return p.member * 1e6 + p.module * 1e3 + p.port; };

function speedToNegotiation(speed, duplex) {
  const n = Number(speed);
  if (!speed || speed === 'auto' || !Number.isFinite(n)) return 'Auto negotiate';
  const dx = duplex === 'half' ? 'half' : 'full';
  if (n >= 1000) return `${n / 1000} Gigabit ${dx} duplex`;
  return `${n} Megabit ${dx} duplex`;
}

// A pure switch-ports CSV has no row for SVIs, routed ports or global
// settings (timezone, NTP, syslog...). Rather than invent extra non-port rows
// (which would make the file unusable as a straight Dashboard re-import) or
// comment lines (CSV has no comment syntax), we emit the port table first,
// then a blank line, then a plain-text "Notes" section. parse() stops
// reading ports at the first blank line and keeps everything after it in
// cfg.unparsed, so generate -> parse round-trips the port table exactly and
// nothing is silently dropped.
function generate(config, target) {
  const members = (target && target.members) || config.stackMembers || 1;
  const stacked = members > 1;
  const hostname = config.hostname || 'switch';

  const rows = [OUTPUT_HEADERS];
  const notes = [];

  const phys = (config.interfaces || []).filter((i) => i.kind === 'physical').sort((a, b) => posKey(a) - posKey(b));
  for (const i of phys) {
    const member = (i.position && i.position.member) || 1;
    const switchName = stacked ? `${hostname}-${member}` : hostname;
    const type = i.mode === 'trunk' ? 'trunk' : 'access';
    let vlan = '';
    if (type === 'trunk') vlan = i.nativeVlan != null ? i.nativeVlan : '';
    else vlan = i.accessVlan != null ? i.accessVlan : '';
    if (i.mode === 'routed') {
      vlan = i.accessVlan != null ? i.accessVlan : 1;
      notes.push(`Port ${i.name} (${switchName}) was a routed port${i.ipAddress ? ` with ${i.ipAddress}` : ''} on the source switch; MS switch ports are L2-only, re-created here as access VLAN ${vlan}. Recreate routing upstream or on an MX/L3 device.`);
    }
    const stpGuard = i.bpduGuard ? 'BPDU guard' : 'disabled';

    rows.push([
      switchName,
      '', // Serial: unknown for a brand-new replacement switch
      i.name,
      i.description || '',
      '',
      i.enabled === false ? 'false' : 'true',
      speedToNegotiation(i.speed, i.duplex),
      i.poe === false ? 'false' : i.poe === true ? 'true' : '',
      type,
      vlan === '' ? '' : String(vlan),
      i.voiceVlan != null ? String(i.voiceVlan) : '',
      type === 'trunk' ? formatVlanList(i.allowedVlans === 'all' ? 'all' : i.allowedVlans) || 'all' : '',
      'true',
      stpGuard,
      i.lag || '',
      '', '', '', '', '', '',
    ]);
  }

  const logical = (config.interfaces || []).filter((i) => i.kind !== 'physical');
  for (const i of logical) {
    if (i.kind === 'lag') notes.push(`Link aggregation group ${i.lag || i.name}${i.description ? ` ("${i.description}")` : ''}: member ports carry this id in the Link aggregation column.`);
    else if (i.kind === 'svi') notes.push(`VLAN ${i.accessVlan != null ? i.accessVlan : i.name} interface${i.ipAddress ? ` ${i.ipAddress}` : ''} has no equivalent on an MS switch port CSV (L3 SVI); configure on an MX/L3 device if routing is required.`);
    else if (i.ipAddress) notes.push(`${i.kind} ${i.name} (${i.ipAddress}) has no equivalent in the switch-ports CSV.`);
  }

  const g = config.global || {};
  if (g.defaultGateway) notes.push(`Default gateway ${g.defaultGateway}: not expressible in the switch-ports CSV.`);
  for (const n of g.ntp || []) notes.push(`NTP server ${n}: not expressible in the switch-ports CSV.`);
  for (const s of g.syslog || []) notes.push(`Syslog server ${s}: not expressible in the switch-ports CSV.`);

  let out = writeCSV(rows);
  if (notes.length) {
    out += '\r\n' + notes.map((n) => `# ${n}`).join('\r\n') + '\r\n';
  }
  return out;
}

module.exports = { generate };
