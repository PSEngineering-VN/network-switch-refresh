'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const vendors = require('../src/vendors');
const { mapConfig } = require('../src/lib/mapping');
const { buildWorkbook } = require('../src/lib/xlsx');

test('as-built tables have Excel-valid, unique names (no cell-reference look-alikes like "T1")', async () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'samples', 'configs', 'arista-eos-7050-sample.txt'), 'utf8');
  const source = vendors.getVendor('arista').parse(text);
  const { target, warnings } = mapConfig(source, 'cisco-c9300-48p', 1);
  // Build twice: names must not depend on how many workbooks the server built before.
  await buildWorkbook({ source, target, detection: null, warnings });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await buildWorkbook({ source, target, detection: null, warnings }));
  const names = [];
  wb.eachSheet((ws) => { for (const t of Object.values(ws.tables || {})) names.push(t.name || t.table?.name); });
  assert.ok(names.length >= 5, `found ${names.length} tables`);
  assert.strictEqual(new Set(names).size, names.length, 'unique');
  for (const n of names) {
    assert.match(n, /^[A-Za-z_][A-Za-z0-9_.]*$/, n);
    assert.doesNotMatch(n, /^[A-Za-z]{1,3}\d+$/, `${n} looks like a cell reference`);
    assert.doesNotMatch(n, /^[RrCc]\d*$|^R\d+C\d+$/i, `${n} looks like an R1C1 reference`);
  }
});
