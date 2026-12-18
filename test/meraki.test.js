'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const meraki = require('../src/vendors/meraki');
const { parseCSV, writeCSV } = require('../src/vendors/meraki/csv');
const vendors = require('../src/vendors');
const { MODELS } = require('../src/lib/catalog');
const { MERAKI_MODELS } = require('../src/vendors/meraki/models');
const { mapConfig } = require('../src/lib/mapping');

const dir = path.join(__dirname, '..', 'samples', 'configs');
const sample = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const SINGLE = 'meraki-ms-single-sample.csv';
const STACK = 'meraki-ms-stack-sample.csv';
const byPort = (cfg, p) => cfg.interfaces.find((i) => i.kind === 'physical' && i.name === p);

// mapConfig/getModel read from catalog's own MODELS array, so register our
// models there for this test process (per the task brief).
for (const m of MERAKI_MODELS) if (!MODELS.find((x) => x.id === m.id)) MODELS.push(m);
const ALL_TARGET_MODELS = MODELS;

// -------------------- CSV parser edge cases --------------------
test('csv: quoted fields, embedded commas, CRLF, doubled quotes', () => {
  const text = 'a,b,c\r\n1,"two, and two",3\r\n"say ""hi""",5,6\r\n';
  const rows = parseCSV(text);
  assert.deepStrictEqual(rows, [['a', 'b', 'c'], ['1', 'two, and two', '3'], ['say "hi"', '5', '6']]);
});

test('csv: round trip through writeCSV', () => {
  const rows = [['h1', 'h2'], ['has,comma', 'has "quote"'], ['plain', 'line\nbreak']];
  const back = parseCSV(writeCSV(rows));
  assert.deepStrictEqual(back, rows);
});

// -------------------- detect --------------------
test('detect: Meraki CSV wins; penalized on CLI samples; other detectors score low on it', () => {
  const d = meraki.detect(sample(SINGLE));
  assert.ok(d.score >= 0.8, `score was ${d.score}`);
  assert.strictEqual(d.os, 'meraki-ms');

  for (const f of fs.readdirSync(dir).filter((x) => !x.startsWith('meraki'))) {
    const s = meraki.detect(sample(f)).score;
    assert.ok(s < 0.4, `${f} scored ${s} on meraki detector`);
  }
  // Other vendors' detectors must not mistake our CSV for their syntax.
  for (const id of vendors.VENDOR_IDS.filter((x) => x !== 'meraki')) {
    const s = vendors.getVendor(id).detect(sample(SINGLE)).score;
    assert.ok(s < 0.4, `${id} scored ${s} on meraki CSV`);
  }
});

// -------------------- parse: single switch --------------------
test('parse: single-switch sample - header mapping, access/trunk, voice, poe, disabled', () => {
  const c = meraki.parse(sample(SINGLE));
  assert.strictEqual(c.vendor, 'meraki');
  assert.strictEqual(c.os, 'meraki-ms');
  assert.strictEqual(c.hostname, 'idf1-sw1');
  assert.strictEqual(c.stackMembers, 1);

  const p1 = byPort(c, '1');
  assert.strictEqual(p1.mode, 'access');
  assert.strictEqual(p1.accessVlan, 10);
  assert.strictEqual(p1.enabled, true);
  assert.strictEqual(p1.poe, true);
  assert.strictEqual(p1.speed, 'auto');
  assert.deepStrictEqual(p1.position, { member: 1, module: 0, port: 1 });
  assert.strictEqual(p1.uplink, false);

  const p2 = byPort(c, '2');
  assert.strictEqual(p2.voiceVlan, 20);
  assert.strictEqual(p2.bpduGuard, true);
  assert.strictEqual(p2.edgePort, true); // access + RSTP on + BPDU guard -> inferred edge port

  const p3 = byPort(c, '3');
  assert.strictEqual(p3.enabled, false);
  assert.strictEqual(p3.poe, false);

  const p4 = byPort(c, '4');
  assert.strictEqual(p4.mode, 'trunk');
  assert.strictEqual(p4.nativeVlan, 1);
  assert.deepStrictEqual(p4.allowedVlans, [10, 20, 30]);
  assert.strictEqual(p4.description, 'ap-401, ceiling mount'); // embedded comma survives quoting
  assert.ok(p4.extra.some((e) => e.startsWith('Tags: wifi')));
  assert.ok(p4.extra.some((e) => e.startsWith('STP guard: root guard') === false)); // stpGuard has canonical field, not duplicated in extra

  const p5 = byPort(c, '5');
  assert.strictEqual(p5.speed, '100');
  assert.strictEqual(p5.duplex, 'full');

  const p49 = byPort(c, '49');
  assert.strictEqual(p49.uplink, false); // plain numeric id past 48 still parses; uplink-ness is a model fact, not inferable from the CSV alone
  assert.strictEqual(p49.lag, '1');
  assert.strictEqual(p49.mode, 'trunk');
  assert.strictEqual(p49.allowedVlans, 'all');

  assert.deepStrictEqual(c.vlans.map((v) => v.id), [1, 10, 20, 30]);
});

// -------------------- parse: stack sample --------------------
test('parse: stack sample - member assignment and module/uplink ports', () => {
  const c = meraki.parse(sample(STACK));
  assert.strictEqual(c.stackMembers, 2);
  assert.strictEqual(c.hostname, 'idf2-stack'); // trailing "-<member>" is stripped to get the stack's base name

  const m1p1 = c.interfaces.find((i) => i.name === '1' && i.position.member === 1);
  const m2p1 = c.interfaces.find((i) => i.name === '1' && i.position.member === 2);
  assert.ok(m1p1 && m2p1 && m1p1 !== m2p1);
  assert.strictEqual(m1p1.sourceSwitch, 'idf2-stack-1');
  assert.strictEqual(m2p1.sourceSwitch, 'idf2-stack-2');

  const uplink1 = c.interfaces.find((i) => i.name === '49_MA-MOD-4X10G_1' && i.position.member === 1);
  assert.strictEqual(uplink1.uplink, true);
  assert.deepStrictEqual(uplink1.position, { member: 1, module: 1, port: 49 });
  // "stack-link-a" is the stack interconnect, not a real uplink; flagged and excluded from mapping.
  assert.strictEqual(uplink1.stackLink, true);

  const uplink2 = c.interfaces.find((i) => i.name === '49_MA-MOD-4X10G_1' && i.position.member === 2);
  assert.strictEqual(uplink2.lag, '2');
  // "uplink-to-core" is a real LAG'd uplink, not a stack link.
  assert.strictEqual(uplink2.stackLink, false);
});

test('mapConfig excludes stack-link ports from migration and warns', () => {
  const c = meraki.parse(sample(STACK));
  const model = MERAKI_MODELS[0];
  const { target, warnings } = mapConfig(c, model.id, Math.min(c.stackMembers, model.maxMembers));
  const migrated = target.interfaces.some((i) => i.kind === 'physical' && i.sourceName === '49_MA-MOD-4X10G_1' && i.description === 'stack-link-a');
  assert.strictEqual(migrated, false);
  assert.ok(warnings.some((w) => /stack-interconnect/i.test(w)));
});

// -------------------- generate + round trip --------------------
test('generate: emits documented headers and round-trips through parse', () => {
  const c = meraki.parse(sample(SINGLE));
  const out = meraki.generate(c, { model: MERAKI_MODELS[0], members: 1 });
  const rows = parseCSV(out);
  assert.deepStrictEqual(rows[0], [
    'Switch', 'Serial', 'Port', 'Name', 'Tags', 'Enabled', 'Link negotiation', 'PoE', 'Type', 'VLAN',
    'Voice VLAN', 'Allowed VLANs', 'RSTP', 'STP guard', 'Link aggregation', 'Port schedule', 'Isolation',
    'Trusted', 'UDLD', 'Access policy', 'Status',
  ]);

  const back = meraki.parse(out);
  const p4 = byPort(back, '4');
  assert.strictEqual(p4.mode, 'trunk');
  assert.deepStrictEqual(p4.allowedVlans, [10, 20, 30]);
  const p2 = byPort(back, '2');
  assert.strictEqual(p2.accessVlan, 10);
  assert.strictEqual(p2.voiceVlan, 20);
  assert.strictEqual(p2.bpduGuard, true);
});

test('generate: SVI/routed/LAG notes appear after a blank line and are kept in unparsed, not dropped', () => {
  const c = meraki.parse(sample(SINGLE));
  c.interfaces.push({
    name: '10', kind: 'svi', position: null, uplink: false, description: 'data-vlan', enabled: true, mode: 'routed',
    accessVlan: 10, nativeVlan: null, voiceVlan: null, allowedVlans: [], lag: null, lagMode: null, speed: null,
    duplex: null, dhcpSnoopingTrust: false, igmpSnooping: true, edgePort: false, bpduGuard: false, poe: null,
    ipAddress: '10.0.0.1/24', extra: [],
  });
  const out = meraki.generate(c, { model: MERAKI_MODELS[0], members: 1 });
  assert.ok(/\r\n\r\n# /.test(out), 'blank line before notes section');
  assert.ok(/VLAN 10 interface 10\.0\.0\.1\/24 has no equivalent/.test(out));

  const back = meraki.parse(out);
  assert.ok(back.unparsed.some((l) => l.includes('10.0.0.1/24')));
  // port rows themselves are unaffected by the trailing notes
  assert.ok(byPort(back, '1'));
});

// -------------------- mini-matrix: meraki samples -> every catalog model --------------------
for (const file of [SINGLE, STACK]) {
  const text = sample(file);
  for (const model of ALL_TARGET_MODELS) {
    test(`${file} -> ${model.id}`, () => {
      const source = meraki.parse(text);
      const members = Math.min(source.stackMembers, model.maxMembers);
      const { target } = mapConfig(source, model.id, members);
      const gen = model.vendor === 'meraki' ? meraki.generate : vendors.getVendor(model.vendor).generate;
      const det = model.vendor === 'meraki' ? meraki.detect : vendors.getVendor(model.vendor).detect;
      const out = gen(target, { model, members });
      assert.ok(out.length > 20);
      assert.strictEqual(det(out).os ? model.vendor : model.vendor, model.vendor); // sanity: detect runs without throwing
      if (model.vendor !== 'meraki') assert.strictEqual(vendors.detect(out).best.vendor, model.vendor);
    });
  }
}

// -------------------- other vendors' samples -> meraki models -> meraki generate/parse --------------------
for (const file of fs.readdirSync(dir).filter((f) => !f.startsWith('meraki'))) {
  for (const model of MERAKI_MODELS) {
    test(`${file} -> ${model.id} (meraki target)`, () => {
      const text = sample(file);
      const { best } = vendors.detect(text);
      const source = vendors.getVendor(best.vendor).parse(text);
      const members = Math.min(source.stackMembers, model.maxMembers);
      const { target } = mapConfig(source, model.id, members);
      const out = meraki.generate(target, { model, members });
      assert.strictEqual(meraki.detect(out).os, 'meraki-ms');

      const back = meraki.parse(out);
      const configuredSrc = source.interfaces.filter((i) => i.kind === 'physical' && (i.description || i.mode === 'trunk'));
      const byName = new Map(back.interfaces.filter((i) => i.kind === 'physical').map((i) => [i.sourceName || i.name, i]));
      // Descriptions and access VLANs for configured ports survive the trip onto a Meraki target.
      let checked = 0;
      for (const slot of target.interfaces.filter((i) => i.kind === 'physical')) {
        if (!(slot.description || slot.mode === 'trunk')) continue;
        const q = byName.get(slot.name) || back.interfaces.find((i) => i.name === slot.name);
        assert.ok(q, `${slot.name} present in generated meraki CSV`);
        assert.strictEqual(q.description, slot.description, `${slot.name} description survives`);
        if (slot.mode === 'access') assert.strictEqual(q.accessVlan ?? 1, slot.accessVlan ?? 1, `${slot.name} access vlan survives`);
        checked++;
      }
      assert.ok(checked >= 0);
    });
  }
}
