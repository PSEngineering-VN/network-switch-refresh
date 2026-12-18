'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { emptyConfig, emptyInterface, parseVlanList, formatVlanList } = require('../src/model');
const { mapConfig } = require('../src/lib/mapping');
const { expandPorts } = require('../src/lib/catalog');
const { buildWorkbook } = require('../src/lib/xlsx');

function sourceWith(accessCount, uplinkCount) {
  const c = emptyConfig('cisco', 'ios');
  c.hostname = 'SRC';
  c.vlans = [{ id: 10, name: 'USERS' }];
  for (let p = 1; p <= accessCount; p++) {
    c.interfaces.push({ ...emptyInterface(`Gi1/0/${p}`), position: { member: 1, module: 0, port: p }, mode: 'access', accessVlan: 10, description: `desk-${p}` });
  }
  for (let p = 1; p <= uplinkCount; p++) {
    c.interfaces.push({ ...emptyInterface(`Te1/1/${p}`), position: { member: 1, module: 1, port: p }, uplink: true, mode: 'trunk', allowedVlans: [10], nativeVlan: 1, lag: '1' });
  }
  c.interfaces.push({ ...emptyInterface('Port-channel1', 'lag'), mode: 'trunk', allowedVlans: [10] });
  c.interfaces.push({ ...emptyInterface('Vlan10', 'svi'), mode: 'routed', ipAddress: '10.0.10.2/24' });
  return c;
}

test('vlan list round trip', () => {
  assert.deepStrictEqual(parseVlanList('1,3-5, 10'), [1, 3, 4, 5, 10]);
  assert.strictEqual(formatVlanList([10, 1, 4, 3, 5]), '1,3-5,10');
  assert.strictEqual(parseVlanList('all'), 'all');
});

test('catalog expands stacks', () => {
  assert.strictEqual(expandPorts('cisco-c9300-48p', 2).length, 104);
  assert.strictEqual(expandPorts('fortinet-fs-148f-fpoe', 4).length, 52);
  assert.strictEqual(expandPorts('aruba-2930f-48g-poe', 1)[0].name, '1');
  assert.strictEqual(expandPorts('aruba-2930f-48g-poe', 2)[52].name, '2/1');
});

test('catalog clamps a bad member count (0 or negative) to 1 so expandPorts never returns zero ports', () => {
  assert.deepStrictEqual(expandPorts('cisco-c9300-24p', 0), expandPorts('cisco-c9300-24p', 1));
  assert.deepStrictEqual(expandPorts('cisco-c9300-24p', -3), expandPorts('cisco-c9300-24p', 1));
});

test('access and uplink ports land on matching target slots', () => {
  const { target, warnings } = mapConfig(sourceWith(24, 2), 'aruba-6300m-48g-poe', 1);
  const phys = target.interfaces.filter((i) => i.kind === 'physical');
  assert.strictEqual(phys.find((p) => p.name === '1/1/5').description, 'desk-5');
  assert.strictEqual(phys.find((p) => p.name === '1/1/5').sourceName, 'Gi1/0/5');
  assert.strictEqual(phys.find((p) => p.name === '1/1/49').lag, '1');
  assert.strictEqual(phys.find((p) => p.name === '1/1/30').mode, 'unknown');
  assert.strictEqual(target.vendor, 'aruba');
  assert.deepStrictEqual(warnings, []);
});

test('logical interfaces are normalized for generators', () => {
  const { target } = mapConfig(sourceWith(2, 2), 'fortinet-fs-124f-fpoe', 1);
  const lag = target.interfaces.find((i) => i.kind === 'lag');
  const svi = target.interfaces.find((i) => i.kind === 'svi');
  assert.strictEqual(lag.name, '1');
  assert.strictEqual(svi.accessVlan, 10);
  assert.strictEqual(svi.name, '10');
});

test('overflow is reported, not dropped silently', () => {
  const { warnings, unmappedSource } = mapConfig(sourceWith(48, 0), 'cisco-c9300-24p', 1);
  assert.strictEqual(unmappedSource.length, 20); // 24 access + 4 uplink slots absorb 28
  assert.ok(warnings.some((w) => w.includes('No target port left')));
});

test('empty source leaves every target port unmapped, shut down, and warns', () => {
  const emptySource = emptyConfig('cisco', 'ios');
  emptySource.hostname = 'SRC';
  const { target, warnings } = mapConfig(emptySource, 'cisco-c9300-24p', 1);
  const phys = target.interfaces.filter((i) => i.kind === 'physical');
  assert.ok(phys.length > 0);
  assert.ok(phys.every((p) => p.enabled === false && p.sourceName === null));
  assert.ok(warnings.some((w) => w.includes('no source ports mapped')));
});

test('workbook builds with template sheets', async () => {
  const source = sourceWith(4, 2);
  const { target, warnings } = mapConfig(source, 'cisco-c9300-48p', 1);
  const buf = await buildWorkbook({ source, target, detection: { score: 0.9, evidence: ['test'] }, warnings });
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  assert.deepStrictEqual(wb.worksheets.map((w) => w.name), ['Summary', 'Before - SRC', 'After - Catalyst 9300-48P', 'Port Mapping']);
  assert.strictEqual(wb.getWorksheet('Port Mapping').getCell('B2').value, 'GigabitEthernet1/0/1');
});
