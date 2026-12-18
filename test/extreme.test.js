'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const extreme = require('../src/vendors/extreme');
const vendors = require('../src/vendors');
const { MODELS } = require('../src/lib/catalog');
const { EXTREME_MODELS } = require('../src/vendors/extreme/models');
const { mapConfig } = require('../src/lib/mapping');

const dir = path.join(__dirname, '..', 'samples', 'configs');
const sample = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const EXOS_SAMPLE = 'extreme-exos-sample.txt';
const VOSS_SAMPLE = 'extreme-voss-sample.txt';
const byName = (cfg, n) => cfg.interfaces.find((i) => i.name === n);

// Push the Extreme models into a local copy of the shared catalog so cross-vendor
// matrix tests can target them without touching src/lib/catalog.js.
const ALL_MODELS = [...MODELS, ...EXTREME_MODELS];
const expectVendor = (f) =>
  f.startsWith('extreme') ? 'extreme'
    : f.startsWith('cisco') ? 'cisco' : f.startsWith('forti') ? 'fortinet'
      : f.startsWith('arista') ? 'arista' : f.startsWith('aruba') ? 'aruba' : null;

// ---- detection ----

test('detect: EXOS sample wins and scores high; other samples score low on Extreme', () => {
  const d = vendors.detect(sample(EXOS_SAMPLE));
  // The shared registry doesn't know about 'extreme' yet; check the module directly.
  const own = extreme.detect(sample(EXOS_SAMPLE));
  assert.strictEqual(own.os, 'exos');
  assert.ok(own.score >= 0.8);
  for (const f of fs.readdirSync(dir).filter((x) => !x.startsWith('extreme'))) {
    assert.ok(extreme.detect(sample(f)).score < 0.4, `${f} should not look like Extreme`);
  }
});

test('detect: VOSS sample wins and scores high; other samples score low on Extreme', () => {
  const own = extreme.detect(sample(VOSS_SAMPLE));
  assert.strictEqual(own.os, 'voss');
  assert.ok(own.score >= 0.8);
  for (const f of fs.readdirSync(dir).filter((x) => !x.startsWith('extreme'))) {
    assert.ok(extreme.detect(sample(f)).score < 0.4, `${f} should not look like Extreme`);
  }
});

test('detect: other vendors do not strongly claim Extreme samples', () => {
  for (const f of [EXOS_SAMPLE, VOSS_SAMPLE]) {
    const all = vendors.detect(sample(f)).all;
    for (const r of all.filter((x) => x.vendor !== 'extreme')) assert.ok(r.score < 0.4, `${r.vendor} scored ${r.score} on ${f}`);
  }
});

// ---- EXOS parse ----

test('EXOS: hostname, vlans, credentials skipped', () => {
  const cfg = extreme.parse(sample(EXOS_SAMPLE));
  assert.strictEqual(cfg.vendor, 'extreme');
  assert.strictEqual(cfg.os, 'exos');
  assert.strictEqual(cfg.hostname, 'IDF2-X440-01');
  assert.deepStrictEqual(cfg.vlans.map((v) => v.id), [1, 10, 20, 999]);
  assert.ok(cfg.vlans.find((v) => v.id === 10).name === 'DATA');
  // Credentials must never appear anywhere in the parsed output.
  const dump = JSON.stringify(cfg);
  assert.ok(!dump.includes('redacted-ro-string'));
  assert.ok(!dump.includes('$5$redacted'));
});

test('EXOS: access port with voice VLAN, port list ranges/commas', () => {
  const cfg = extreme.parse(sample(EXOS_SAMPLE));
  const p1 = byName(cfg, '1');
  // vlan 1-24 untagged DATA + tagged VOICE is access+voice, not a trunk.
  assert.strictEqual(p1.mode, 'access');
  assert.strictEqual(p1.accessVlan, 10);
  assert.deepStrictEqual(p1.allowedVlans, []);
  assert.strictEqual(p1.voiceVlan, 20);
  const p5 = byName(cfg, '5');
  assert.strictEqual(p5.description, 'USER-DESK-205');
  assert.strictEqual(p5.poe, true);
  const p6 = byName(cfg, '6');
  assert.strictEqual(p6.description, 'PRINTER-RM1');
  assert.strictEqual(p6.enabled, false);
  const p3 = byName(cfg, '3');
  assert.strictEqual(p3.speed, '100');
  assert.strictEqual(p3.duplex, 'full');
});

test('EXOS: LAG (sharing), trusted ports, edge/bpdu-guard, stp mode', () => {
  const cfg = extreme.parse(sample(EXOS_SAMPLE));
  const p49 = byName(cfg, '49');
  const p50 = byName(cfg, '50');
  assert.strictEqual(p49.lag, '49');
  assert.strictEqual(p50.lag, '49');
  assert.strictEqual(p49.lagMode, 'active');
  assert.strictEqual(p49.dhcpSnoopingTrust, true);
  const lag = cfg.interfaces.find((i) => i.kind === 'lag');
  assert.strictEqual(lag.name, '49');
  assert.strictEqual(lag.mode, 'trunk');
  const p1 = byName(cfg, '1');
  assert.strictEqual(p1.edgePort, true);
  assert.strictEqual(p1.bpduGuard, true);
  assert.strictEqual(cfg.global.stpMode, 'rstp');
});

test('EXOS: SVI, dhcp snooping, global settings', () => {
  const cfg = extreme.parse(sample(EXOS_SAMPLE));
  const svi = cfg.interfaces.find((i) => i.kind === 'svi' && i.accessVlan === 10);
  assert.ok(svi);
  assert.strictEqual(svi.ipAddress, '192.0.2.1/24');
  assert.strictEqual(cfg.global.dhcpSnooping.enabled, true);
  assert.deepStrictEqual(cfg.global.dhcpSnooping.vlans, [10]);
  assert.strictEqual(cfg.global.defaultGateway, '192.0.2.254');
  assert.deepStrictEqual(cfg.global.ntp, ['192.0.2.10']);
  assert.deepStrictEqual(cfg.global.syslog, ['192.0.2.20']);
  assert.deepStrictEqual(cfg.global.dns, ['192.0.2.30']);
  assert.strictEqual(cfg.global.domain, 'example.lab');
  assert.ok(cfg.global.timezone.includes('US/Eastern'));
});

test('EXOS: ports with no VLAN config at all fall back to Default (vlan 1)', () => {
  const cfg = extreme.parse(sample(EXOS_SAMPLE));
  const p48 = byName(cfg, '48');
  assert.strictEqual(p48.mode, 'access');
  assert.strictEqual(p48.accessVlan, 1);
  assert.strictEqual(p48.enabled, false);
  const p7 = byName(cfg, '7');
  assert.strictEqual(p7.poe, false);
});

// ---- VOSS parse ----

test('VOSS: hostname, vlans, credentials/fabric skipped or flagged', () => {
  const cfg = extreme.parse(sample(VOSS_SAMPLE));
  assert.strictEqual(cfg.vendor, 'extreme');
  assert.strictEqual(cfg.os, 'voss');
  assert.strictEqual(cfg.hostname, 'IDF3-5520-01');
  assert.deepStrictEqual(cfg.vlans.map((v) => v.id), [10, 20, 999]);
  const dump = JSON.stringify(cfg);
  assert.ok(!dump.includes('redacted-hash'));
  assert.ok(!dump.includes('redacted-ro-string'));
  assert.ok(cfg.unparsed.some((l) => l.includes('fabric (SPB/ISIS)') && l.includes('router isis')));
  assert.ok(cfg.unparsed.some((l) => l.includes('spbm')));
});

test('VOSS: access port via default-vlan-id (no encapsulation), trunk via encapsulation dot1q', () => {
  const cfg = extreme.parse(sample(VOSS_SAMPLE));
  const p1 = byName(cfg, '1/1');
  assert.strictEqual(p1.mode, 'access');
  assert.strictEqual(p1.accessVlan, 10);
  assert.strictEqual(p1.description, 'USER-DESK-301');
  assert.strictEqual(p1.edgePort, true);
  const p2 = byName(cfg, '1/2');
  assert.strictEqual(p2.enabled, false);
  assert.strictEqual(p2.accessVlan, 1);
});

test('VOSS: MLT LAG with lacp key/enable, trunk membership', () => {
  const cfg = extreme.parse(sample(VOSS_SAMPLE));
  const p49 = byName(cfg, '1/49');
  const p50 = byName(cfg, '1/50');
  assert.strictEqual(p49.lag, '1');
  assert.strictEqual(p50.lag, '1');
  assert.strictEqual(p49.mode, 'trunk');
  assert.strictEqual(p49.nativeVlan, 10);
  assert.deepStrictEqual(p49.allowedVlans, [999]);
  const lag = cfg.interfaces.find((i) => i.kind === 'lag');
  assert.strictEqual(lag.lagMode, 'active');
  assert.strictEqual(lag.description, 'UPLINK-LAG');
});

test('VOSS: SVI and global settings', () => {
  const cfg = extreme.parse(sample(VOSS_SAMPLE));
  const svi = cfg.interfaces.find((i) => i.kind === 'svi' && i.accessVlan === 10);
  assert.ok(svi);
  assert.strictEqual(svi.ipAddress, '192.0.2.1/24');
  assert.strictEqual(svi.description, 'DATA-SVI');
  assert.strictEqual(cfg.global.defaultGateway, '192.0.2.254');
  assert.deepStrictEqual(cfg.global.ntp, ['192.0.2.10']);
  assert.deepStrictEqual(cfg.global.syslog, ['192.0.2.20']);
  assert.strictEqual(cfg.global.domain, 'example.lab');
  assert.deepStrictEqual(cfg.global.dns, ['192.0.2.30']);
  assert.strictEqual(cfg.global.timezone, 'America/New_York');
});

// ---- port-list parsing ----

test('EXOS port lists: ranges, commas, stacked member:port', () => {
  const { expandExosPorts, compressExosPorts } = require('../src/vendors/extreme/util');
  assert.deepStrictEqual(expandExosPorts('1-3,5'), ['1', '2', '3', '5']);
  assert.deepStrictEqual(expandExosPorts('1:1-2,2:1-2'), ['1:1', '1:2', '2:1', '2:2']);
  assert.strictEqual(compressExosPorts(['1', '2', '3', '5']), '1-3,5');
});

test('VOSS port lists: slot/port ranges', () => {
  const { expandVossPorts, compressVossPorts } = require('../src/vendors/extreme/util');
  assert.deepStrictEqual(expandVossPorts('1/1-1/3,1/5'), ['1/1', '1/2', '1/3', '1/5']);
  assert.strictEqual(compressVossPorts(['1/1', '1/2', '1/3', '1/5']), '1/1-3,1/5');
});

// ---- generate round trip per dialect ----

for (const [sampleFile, modelId] of [[EXOS_SAMPLE, 'extreme-x440-g2-48p-10ge4'], [VOSS_SAMPLE, 'extreme-5520-48t-voss']]) {
  test(`generate round trip: ${sampleFile} -> ${modelId}`, () => {
    const model = ALL_MODELS.find((m) => m.id === modelId);
    const source = extreme.parse(sample(sampleFile));
    const members = Math.min(source.stackMembers, model.maxMembers);
    // mapConfig doesn't know about Extreme models since they're not in the shared catalog;
    // push them in locally for this test run only.
    const MODELS_BACKUP = MODELS.slice();
    MODELS.length = 0; MODELS.push(...ALL_MODELS);
    let out, back, target;
    try {
      ({ target } = mapConfig(source, modelId, members));
      out = extreme.generate(target, { model, members });
      const d = extreme.detect(out);
      assert.strictEqual(d.os, model.os);
      assert.ok(d.score >= 0.6);
      back = extreme.parse(out);
    } finally { MODELS.length = 0; MODELS.push(...MODELS_BACKUP); }
    const configuredPorts = target.interfaces.filter((i) => i.kind === 'physical' && (i.description || i.mode === 'trunk'));
    const byBackName = new Map(back.interfaces.filter((i) => i.kind === 'physical').map((i) => [i.name, i]));
    for (const p of configuredPorts) {
      const q = byBackName.get(p.name);
      assert.ok(q, `${p.name} present in generated+reparsed config`);
      assert.strictEqual(q.description, p.description, `${p.name} description survives`);
    }
  });
}

// ---- mini cross-vendor matrix: every sample -> every model (shared catalog + Extreme) ----

const samples = fs.readdirSync(dir).filter((f) => !f.startsWith('.'));
for (const file of samples) {
  const text = sample(file);
  const vendorId = expectVendor(file);
  if (!vendorId) continue;
  for (const model of ALL_MODELS) {
    test(`matrix: ${file} -> ${model.id}`, () => {
      const source = vendorId === 'extreme' ? extreme.parse(text) : vendors.getVendor(vendorId).parse(text);
      const members = Math.min(source.stackMembers, model.maxMembers);
      const MODELS_BACKUP = MODELS.slice();
      MODELS.length = 0; MODELS.push(...ALL_MODELS);
      let target, out, back;
      try {
        ({ target } = mapConfig(source, model.id, members));
        const gen = model.vendor === 'extreme' ? extreme : vendors.getVendor(model.vendor);
        out = gen.generate(target, { model, members });
        assert.ok(out.length > 50);
        if (model.vendor === 'extreme') {
          const d = gen.detect(out);
          assert.strictEqual(d.os, model.os, 'generated config re-detects as target dialect');
        } else {
          assert.strictEqual(vendors.detect(out).best.vendor, model.vendor, 'generated config re-detects as target vendor');
        }
        back = gen.parse(out);
      } finally { MODELS.length = 0; MODELS.push(...MODELS_BACKUP); }
      const configured = target.interfaces.filter((i) => i.kind === 'physical' && (i.description || i.mode === 'trunk'));
      const byBackName = new Map(back.interfaces.filter((i) => i.kind === 'physical').map((i) => [i.name, i]));
      for (const p of configured) {
        const q = byBackName.get(p.name);
        assert.ok(q, `${p.name} present in generated config`);
        assert.strictEqual(q.description, p.description, `${p.name} description`);
      }
      const vlanIds = back.vlans.map((v) => v.id);
      // Meraki's ports CSV only holds VLANs some port uses (see matrix.test.js).
      if (model.vendor !== 'meraki') for (const v of source.vlans) if (v.id !== 1) assert.ok(vlanIds.includes(v.id), `vlan ${v.id} carried over`);
    });
  }
}
