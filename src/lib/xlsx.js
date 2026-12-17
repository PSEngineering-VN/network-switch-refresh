'use strict';
const ExcelJS = require('exceljs');
const { formatVlanList } = require('../model');

// Columns match sample-as-built/Switch-Tabs-Template_v4.1.xlsx so the output
// drops straight into the existing as-built process.
const PORT_COLS = ['Interface', 'Description', 'Mode', 'VLANs', 'Bridge-Agg', 'Speed', 'Duplex'];
const VENDOR_LABEL = { cisco: 'Cisco', fortinet: 'Fortinet', aruba: 'Aruba', arista: 'Arista', juniper: 'Juniper', meraki: 'Meraki', dell: 'Dell', comware: 'HPE Comware', extreme: 'Extreme' };
let tableSeq = 0;

function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : ''; }

function vlanSummary(p) {
  if (p.mode === 'trunk') {
    const allowed = p.allowedVlans === 'all' ? 'all' : formatVlanList(p.allowedVlans);
    return `N:${p.nativeVlan ?? 1} T:${allowed || '-'}`;
  }
  if (p.mode === 'access') return `${p.accessVlan ?? 1}${p.voiceVlan ? ` V:${p.voiceVlan}` : ''}`;
  if (p.mode === 'routed') return p.ipAddress || 'routed';
  return '';
}

function portRow(p) {
  return [
    p.name, p.description || '', p.enabled === false ? `${cap(p.mode === 'unknown' ? '' : p.mode)} (disabled)`.trim() : cap(p.mode === 'unknown' ? '' : p.mode),
    vlanSummary(p), p.lag ? `LAG ${p.lag}` : '', p.speed || 'auto', p.duplex || 'auto',
  ];
}

function sheetName(prefix, label) {
  return `${prefix} - ${label || 'switch'}`.replace(/[\\/?*[\]:]/g, '-').slice(0, 31);
}

function addTable(ws, ref, columns, rows) {
  ws.addTable({
    // Excel rejects table names that look like cell references ("T1", "AB12") and repairs the file.
    name: `PortTable_${++tableSeq}`, ref, headerRow: true,
    style: { theme: 'TableStyleMedium2', showRowStripes: true },
    columns: columns.map((name) => ({ name, filterButton: false })),
    rows: rows.length ? rows : [columns.map(() => '')],
  });
}

// One tab per switch, template-style: port blocks side by side (A-G, H-N),
// VLAN/IP reference table to the right at P.
function portSheet(wb, title, cfg) {
  const ws = wb.addWorksheet(title);
  const phys = cfg.interfaces.filter((i) => i.kind === 'physical');
  const members = [...new Set(phys.map((p) => p.position?.member ?? 1))].sort((a, b) => a - b);

  let blocks;
  if (members.length > 1) {
    blocks = members.map((m) => phys.filter((p) => (p.position?.member ?? 1) === m));
  } else {
    const half = Math.ceil(phys.length / 2);
    blocks = [phys.slice(0, half), phys.slice(half)];
  }

  let row = 1;
  for (let i = 0; i < blocks.length; i += 2) {
    const left = blocks[i].map(portRow);
    const right = (blocks[i + 1] || []).map(portRow);
    addTable(ws, `A${row}`, PORT_COLS, left);
    if (right.length) addTable(ws, `H${row}`, PORT_COLS, right);
    row += Math.max(left.length, right.length, 1) + 3;
  }

  const svis = new Map(cfg.interfaces.filter((i) => i.kind === 'svi').map((s) => [s.accessVlan, s.ipAddress]));
  const vlanRows = cfg.vlans.map((v) => {
    const cidr = svis.get(v.id) || '';
    return [v.id, v.name || '', cidr.split('/')[0] || '', cidr ? `/${cidr.split('/')[1]}` : ''];
  });
  addTable(ws, 'P1', ['VLAN', 'Name', 'IP', 'Subnet'], vlanRows);

  [11, 24, 16, 18, 12, 9, 9, 11, 24, 16, 18, 12, 9, 9, 3, 8, 18, 16, 9].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return ws;
}

function summarySheet(wb, source, target, detection, warnings) {
  const ws = wb.addWorksheet('Summary');
  ws.getColumn(1).width = 26;
  ws.getColumn(2).width = 48;
  ws.getColumn(3).width = 48;
  const g = (c, k) => c?.global?.[k];
  const list = (a) => (Array.isArray(a) ? a.join(', ') : a || '');
  const snoop = (s) => (s?.enabled ? `Enabled${s.vlans?.length ? ` (VLAN ${formatVlanList(s.vlans)})` : ''}` : 'Disabled');
  const count = (c, f) => c ? c.interfaces.filter((i) => i.kind === 'physical' && f(i)).length : '';

  const rows = [
    ['Network Switch Refresh — As-Built', '', ''],
    ['Generated', new Date().toISOString().slice(0, 16).replace('T', ' '), ''],
    [],
    ['', 'Existing (Before)', 'Replacement (After)'],
    ['Manufacturer', VENDOR_LABEL[source.vendor] || source.vendor, target ? VENDOR_LABEL[target.vendor] : ''],
    ['Operating system', source.os, target?.os || ''],
    ['Model', source.model || 'Not stated in config', target?.model || ''],
    ['Software version', source.version || '', ''],
    ['Hostname', source.hostname || '', target?.hostname || ''],
    ['Stack members', source.stackMembers, target?.stackMembers ?? ''],
    ['Physical ports', count(source, () => true), count(target, () => true)],
    ['Configured ports', count(source, (i) => i.mode !== 'unknown' || i.description), count(target, (i) => i.mode !== 'unknown' || i.description)],
    ['Trunk ports', count(source, (i) => i.mode === 'trunk'), count(target, (i) => i.mode === 'trunk')],
    ['VLANs', source.vlans.length, target?.vlans.length ?? ''],
    ['DHCP snooping', snoop(g(source, 'dhcpSnooping')), target ? snoop(g(target, 'dhcpSnooping')) : ''],
    ['IGMP snooping', snoop(g(source, 'igmpSnooping')), target ? snoop(g(target, 'igmpSnooping')) : ''],
    ['Spanning tree', g(source, 'stpMode') || '', g(target, 'stpMode') || ''],
    ['Default gateway', g(source, 'defaultGateway') || '', g(target, 'defaultGateway') || ''],
    ['DNS', list(g(source, 'dns')), list(g(target, 'dns'))],
    ['NTP', list(g(source, 'ntp')), list(g(target, 'ntp'))],
    ['Syslog', list(g(source, 'syslog')), list(g(target, 'syslog'))],
  ];
  if (detection) rows.push([], ['Detection evidence', (detection.evidence || []).join('; '), `Confidence ${Math.round((detection.score || 0) * 100)}%`]);
  if (warnings?.length) { rows.push([], ['Mapping warnings', '', '']); warnings.forEach((w) => rows.push(['', w, ''])); }

  rows.forEach((r) => ws.addRow(r));
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF1E3A5F' } };
  ws.getRow(4).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ['A4', 'B4', 'C4'].forEach((c) => { ws.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } }; });
  for (let r = 5; r <= ws.rowCount; r++) ws.getCell(`A${r}`).font = { bold: true };
  ws.getColumn(2).alignment = { wrapText: true, vertical: 'top' };
  ws.getColumn(3).alignment = { wrapText: true, vertical: 'top' };
}

function mappingSheet(wb, target) {
  const ws = wb.addWorksheet('Port Mapping');
  const cols = ['Source Interface', 'Target Interface', 'Description', 'Mode', 'Access VLAN', 'Native VLAN', 'Allowed VLANs',
    'Voice VLAN', 'LAG', 'DHCP Snoop Trust', 'IGMP Snooping', 'Edge Port', 'BPDU Guard', 'PoE', 'Speed', 'Duplex', 'Enabled'];
  const yn = (b) => (b ? 'Yes' : 'No');
  const rows = target.interfaces.filter((i) => i.kind === 'physical').map((p) => [
    p.sourceName || '', p.name, p.description || '', p.mode === 'unknown' ? '' : p.mode,
    p.mode === 'access' ? p.accessVlan ?? 1 : '', p.mode === 'trunk' ? p.nativeVlan ?? 1 : '',
    p.mode === 'trunk' ? (p.allowedVlans === 'all' ? 'all' : formatVlanList(p.allowedVlans)) : '',
    p.voiceVlan ?? '', p.lag ? `LAG ${p.lag}` : '', yn(p.dhcpSnoopingTrust), yn(p.igmpSnooping), yn(p.edgePort), yn(p.bpduGuard),
    p.poe === false ? 'Off' : p.poe === true ? 'On' : '', p.speed || 'auto', p.duplex || 'auto', yn(p.enabled !== false),
  ]);
  addTable(ws, 'A1', cols, rows);
  cols.forEach((c, i) => { ws.getColumn(i + 1).width = Math.max(10, c.length + 3); });
  ws.getColumn(3).width = 26;
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}

function unparsedSheet(wb, source) {
  if (!source.unparsed?.length) return;
  const ws = wb.addWorksheet('Unparsed Lines');
  ws.getColumn(1).width = 100;
  ws.addRow(['Lines in the source config that were not mapped to any field — review manually.']).font = { bold: true };
  source.unparsed.forEach((l) => ws.addRow([l]));
}

async function buildWorkbook({ source, target, detection, warnings }) {
  tableSeq = 0;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Network Switch Refresh';
  summarySheet(wb, source, target, detection, warnings);
  portSheet(wb, sheetName('Before', source.hostname || source.model), source);
  if (target) {
    portSheet(wb, sheetName('After', target.model?.split(' (')[0]), target);
    mappingSheet(wb, target);
  }
  unparsedSheet(wb, source);
  return wb.xlsx.writeBuffer();
}

module.exports = { buildWorkbook };
