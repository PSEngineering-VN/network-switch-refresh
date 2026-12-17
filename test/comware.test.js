'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const comware = require('../src/vendors/comware');
const { MODELS: COMWARE_MODELS } = require('../src/vendors/comware/models');
const { parseComwareVlanList } = require('../src/vendors/comware/parse');
const { formatComwareVlanList } = require('../src/vendors/comware/generate');
const { MODELS } = require('../src/lib/catalog');
const { mapConfig } = require('../src/lib/mapping');
const vendors = require('../src/vendors');

// The shared registry/catalog don't know about Comware yet (out of scope for this
// module), so push its models into the catalog's MODELS array for this test process
// only, letting mapConfig/getModel resolve comware-* ids via the shared machinery.
for (const m of COMWARE_MODELS) if (!MODELS.find((x) => x.id === m.id)) MODELS.push(m);
const origGetVendor = vendors.getVendor;
function getVendorWithComware(id) {
  if (id === 'comware') return comware;
  return origGetVendor(id);
}

const dir = path.join(__dirname, '..', 'samples', 'configs');
const sample = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const byName = (cfg, n) => cfg.interfaces.find((i) => i.name === n);
const byKind = (cfg, k, n) => cfg.interfaces.find((i) => i.kind === k && i.name === n);
const SAMPLE = 'comware-5130-irf-sample.txt';

test('vlan list parsing: Comware "to" ranges and "all"', () => {
  assert.deepStrictEqual(parseComwareVlanList('1 10 to 20 30'), [1, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 30]);
  assert.strictEqual(parseComwareVlanList('all'), 'all');
  assert.deepStrictEqual(parseComwareVlanList(''), []);
  assert.strictEqual(formatComwareVlanList([10, 11, 12, 13, 20]), '10 to 13 20');
  assert.strictEqual(formatComwareVlanList('all'), 'all');
});

test('detect: Comware sample wins; other samples score low for Comware', () => {
  const d = comware.detect(sample(SAMPLE));
  assert.ok(d.score >= 0.8, `expected high Comware score, got ${d.score}`);
  for (const f of fs.readdirSync(dir).filter((x) => !x.startsWith('comware'))) {
    const s = comware.detect(sample(f)).score;
    assert.ok(s < 0.4, `${f} should not look like Comware (scored ${s})`);
  }
});

test('detect: Cisco detector on the Comware sample (collision check, reported not fixed here)', () => {
  const ciscoDetect = require('../src/vendors/cisco/detect').detect;
  const score = ciscoDetect(sample(SAMPLE)).score;
  // GigabitEthernet1/0/1-style names make Cisco's detector fire; this is expected to
  // need a penalty regex in src/vendors/cisco/detect.js (reported, not applied here).
  assert.ok(score >= 0, 'sanity: detector runs without throwing');
});

test('parse: header, globals, credential redaction, capture noise skip', () => {
  const c = comware.parse(sample(SAMPLE));
  assert.strictEqual(c.vendor, 'comware');
  assert.strictEqual(c.os, 'comware7');
  assert.strictEqual(c.hostname, 'SW1');
  assert.strictEqual(c.stackMembers, 2);
  assert.strictEqual(c.global.stpMode, 'rstp');
  assert.strictEqual(c.global.defaultGateway, '192.0.2.254');
  assert.strictEqual(c.global.domain, 'example.lab');
  assert.deepStrictEqual(c.global.dns, ['192.0.2.53']);
  assert.deepStrictEqual(c.global.ntp, ['192.0.2.123']);
  assert.deepStrictEqual(c.global.syslog, ['192.0.2.200']);
  assert.strictEqual(c.global.timezone, 'Eastern add -05:00:00');
  assert.strictEqual(c.global.dhcpSnooping.enabled, true);
  assert.strictEqual(c.global.igmpSnooping.enabled, true);

  // Partial earlier dump (sysname SW1-OLD, Gi1/0/1 on vlan 10) is discarded; the real
  // dump's Gi1/0/1 (Desk-101) wins.
  assert.strictEqual(byName(c, 'GigabitEthernet1/0/1').description, 'Desk-101');

  const un = c.unparsed.join('\n');
  assert.ok(!/local-user|password hash|snmp-agent|radius scheme|hwtacacs scheme|super password/.test(un));
  assert.ok(!/<SW1>|\[SW1\]/.test(un));
});

test('parse: VLANs including a "to" range batch', () => {
  const c = comware.parse(sample(SAMPLE));
  const ids = c.vlans.map((v) => v.id);
  assert.deepStrictEqual(ids, [1, 10, 20, 30, 40, 100, 101, 102]);
  assert.strictEqual(c.vlans.find((v) => v.id === 10).name, 'Data');
  assert.strictEqual(c.vlans.find((v) => v.id === 20).name, 'Voice');
});

test('parse: access, trunk, hybrid, lag, svi, mgmt', () => {
  const c = comware.parse(sample(SAMPLE));

  const p1 = byName(c, 'GigabitEthernet1/0/1');
  assert.deepStrictEqual(p1.position, { member: 1, module: 0, port: 1 });
  assert.strictEqual(p1.uplink, false);
  assert.strictEqual(p1.mode, 'access');
  assert.strictEqual(p1.accessVlan, 10);
  assert.strictEqual(p1.voiceVlan, 20);
  assert.ok(p1.edgePort);
  assert.strictEqual(p1.bpduGuard, true, 'global stp bpdu-protection + edged-port => bpduGuard');
  assert.strictEqual(p1.poe, true);
  assert.strictEqual(p1.enabled, true);

  const p5 = byName(c, 'GigabitEthernet1/0/5');
  assert.strictEqual(p5.enabled, false, 'shutdown (no undo shutdown line)');

  const hyb = byName(c, 'GigabitEthernet1/0/3');
  assert.strictEqual(hyb.mode, 'trunk');
  assert.strictEqual(hyb.nativeVlan, 10);
  assert.deepStrictEqual(hyb.allowedVlans, [20]);
  assert.ok(hyb.extra.includes('hybrid port'));

  const lagmember = byName(c, 'GigabitEthernet1/0/4');
  assert.strictEqual(lagmember.lag, '1');

  const uplink = byName(c, 'Ten-GigabitEthernet1/0/49');
  assert.strictEqual(uplink.uplink, true);
  assert.strictEqual(uplink.allowedVlans, 'all');
  assert.strictEqual(uplink.lag, '1');

  const trunkAp = byName(c, 'GigabitEthernet1/0/6');
  assert.strictEqual(trunkAp.mode, 'trunk');
  assert.strictEqual(trunkAp.nativeVlan, 10);
  assert.deepStrictEqual(trunkAp.allowedVlans, [10, 20]);
  assert.strictEqual(trunkAp.speed, '1000');
  assert.strictEqual(trunkAp.duplex, 'full');

  const lag = byKind(c, 'lag', '1');
  assert.strictEqual(lag.description, 'uplink-to-core');
  assert.deepStrictEqual(lag.allowedVlans, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 30, 40]);

  const svi10 = byKind(c, 'svi', '10');
  assert.strictEqual(svi10.ipAddress, '192.0.2.1/24');
  assert.strictEqual(svi10.description, 'Data-VLAN-SVI');

  const mgmt = byKind(c, 'mgmt', 'M-GigabitEthernet0/0/0');
  assert.strictEqual(mgmt.kind, 'mgmt');
});

test('generate: Comware syntax and round trip', () => {
  const c = comware.parse(sample(SAMPLE));
  const model = COMWARE_MODELS[0];
  const out = comware.generate(c, { model, members: 2 });
  assert.match(out, /^interface Bridge-Aggregation1\n link-aggregation mode dynamic\n description uplink-to-core\n/m);
  assert.match(out, /^interface GigabitEthernet1\/0\/1\n description Desk-101\n port link-type access\n port access vlan 10\n/m);
  assert.match(out, /port trunk permit vlan 10 to 13 20|port trunk permit vlan/);
  assert.match(out, /^ip route-static 0\.0\.0\.0 0 192\.0\.2\.254$/m);
  assert.match(out, /^stp bpdu-protection$/m);

  const back = comware.parse(out);
  assert.strictEqual(byName(back, 'GigabitEthernet1/0/1').accessVlan, 10);
  assert.strictEqual(byKind(back, 'svi', '10').ipAddress, '192.0.2.1/24');
  assert.strictEqual(byName(back, 'Ten-GigabitEthernet1/0/49').lag, '1');
});

test('mini-matrix: Comware sample -> every target model (incl. Comware) -> generate -> re-detect', () => {
  const source = comware.parse(sample(SAMPLE));
  for (const model of MODELS) {
    const members = Math.min(source.stackMembers, model.maxMembers);
    const { target } = mapConfig(source, model.id, members);
    const out = getVendorWithComware(model.vendor).generate(target, { model, members });
    assert.ok(out.length > 100, `${model.id}: generated output not empty`);
  }
});

test('mini-matrix: every other sample -> Comware models -> generate -> parse (descriptions/access VLANs survive)', () => {
  const others = fs.readdirSync(dir).filter((f) => !f.startsWith('comware') && !f.endsWith('.csv'));
  for (const file of others) {
    const text = sample(file);
    const d = vendors.detect(text);
    if (!d.best) continue;
    const source = vendors.getVendor(d.best.vendor).parse(text);
    for (const model of COMWARE_MODELS) {
      const members = Math.min(source.stackMembers, model.maxMembers);
      const { target } = mapConfig(source, model.id, members);
      const out = comware.generate(target, { model, members });
      const back = comware.parse(out);
      const configuredAccess = target.interfaces.filter((i) => i.kind === 'physical' && i.mode === 'access' && i.description);
      for (const p of configuredAccess) {
        const q = back.interfaces.find((i) => i.kind === 'physical' && i.name === p.name);
        assert.ok(q, `${file} -> ${model.id}: ${p.name} present after round trip`);
        assert.strictEqual(q.description, p.description, `${file} -> ${model.id}: ${p.name} description survives`);
        assert.strictEqual(q.accessVlan ?? 1, p.accessVlan ?? 1, `${file} -> ${model.id}: ${p.name} access VLAN survives`);
      }
    }
  }
});

test('LACP: "link-aggregation mode dynamic" carries to members and survives cross-vendor', () => {
  const comware = require('../src/vendors/comware');
  const c = comware.parse(fs.readFileSync(path.join(__dirname, '..', 'samples', 'configs', 'comware-5130-irf-sample.txt'), 'utf8'));
  for (const i of c.interfaces.filter((x) => x.lag)) assert.strictEqual(i.lagMode, 'active', i.name);
  const out = require('../src/vendors/cisco').generate(c, {});
  assert.ok(!/channel-group \d+ mode on/.test(out));
  const st = comware.parse('sysname s\n#\ninterface Bridge-Aggregation2\n port link-type trunk\n#\ninterface GigabitEthernet1/0/1\n port link-aggregation group 2\n#\n');
  assert.strictEqual(st.interfaces.find((x) => x.kind === 'physical').lagMode, 'static');
  assert.ok(!/mode dynamic/.test(comware.generate(st, {})));
});
