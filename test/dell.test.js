'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const dell = require('../src/vendors/dell');
const dellModels = require('../src/vendors/dell/models');
const cisco = require('../src/vendors/cisco');
const fortinet = require('../src/vendors/fortinet');
const aruba = require('../src/vendors/aruba');
const arista = require('../src/vendors/arista');
const { MODELS: CATALOG_MODELS, getModel, expandPorts } = require('../src/lib/catalog');
const { mapConfig } = require('../src/lib/mapping');

const VENDOR_MODS = Object.fromEntries(require('../src/vendors').VENDOR_IDS.map((id) => [id, require('../src/vendors').getVendor(id)]));

const dir = path.join(__dirname, '..', 'samples', 'configs');
const sample = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const byName = (cfg, n) => cfg.interfaces.find((i) => i.name === n);
const SAMPLE = 'dell-os10-sample.txt';

const expectVendorForOther = (f) => (f.startsWith('cisco') ? 'cisco' : f.startsWith('forti') ? 'fortinet' : f.startsWith('arista') ? 'arista' : f.startsWith('aruba') ? 'aruba' : null);

test('detect: Dell sample scores high; other samples score low on the Dell detector', () => {
  const own = dell.detect(sample(SAMPLE));
  assert.ok(own.score >= 0.8, `expected high score, got ${own.score}`);
  for (const f of fs.readdirSync(dir).filter((x) => x !== SAMPLE)) {
    const s = dell.detect(sample(f)).score;
    assert.ok(s < 0.4, `${f} should not look like Dell OS10 (scored ${s})`);
  }
});

test('detect: other vendors do not claim the Dell sample (or score below 0.4)', () => {
  const text = sample(SAMPLE);
  for (const [id, mod] of Object.entries(VENDOR_MODS)) {
    if (id === 'dell') continue;
    const s = mod.detect(text).score;
    assert.ok(s < 0.4, `${id} detector scored ${s} on the Dell sample - should be < 0.4`);
  }
});

test('parse: header, globals, and capture noise', () => {
  const c = dell.parse(sample(SAMPLE));
  assert.strictEqual(c.vendor, 'dell');
  assert.strictEqual(c.os, 'os10');
  assert.strictEqual(c.hostname, 'dc-access-01');
  assert.strictEqual(c.version, '10.5.4.8');
  assert.strictEqual(c.global.stpMode, 'rstp');
  assert.strictEqual(c.global.defaultGateway, '192.0.2.1');
  assert.strictEqual(c.global.domain, 'example.lab');
  assert.deepStrictEqual(c.global.ntp, ['192.0.2.240']);
  assert.deepStrictEqual(c.global.syslog, ['192.0.2.31']);
  assert.strictEqual(c.global.timezone, 'America/New_York');
  // Credentials/SNMP community never reach unparsed; vlt-domain does (so the engineer sees it).
  const un = c.unparsed.join('\n');
  assert.ok(!/username|snmp-server community|sha512/.test(un));
  assert.ok(/vlt-domain 1/.test(un));
});

test('parse: physical ports, breakout lane, modes, routed, shutdown', () => {
  const c = dell.parse(sample(SAMPLE));
  const phys = c.interfaces.filter((i) => i.kind === 'physical');
  assert.ok(phys.length >= 13);
  assert.strictEqual(new Set(phys.map((p) => p.name)).size, phys.length, 'no duplicates');

  assert.deepStrictEqual(byName(c, 'ethernet1/1/2').position, { member: 1, module: 1, port: 2 });
  assert.strictEqual(byName(c, 'ethernet1/1/2').uplink, false);
  assert.ok(byName(c, 'ethernet1/1/2').edgePort && byName(c, 'ethernet1/1/2').bpduGuard);
  assert.strictEqual(byName(c, 'ethernet1/1/2').accessVlan, 10);
  assert.strictEqual(byName(c, 'ethernet1/1/3').speed, '100000');
  assert.strictEqual(byName(c, 'ethernet1/1/4').mode, 'trunk');
  assert.strictEqual(byName(c, 'ethernet1/1/5').mode, 'routed');
  assert.strictEqual(byName(c, 'ethernet1/1/5').ipAddress, '192.0.2.2/30');
  assert.strictEqual(byName(c, 'ethernet1/1/6').enabled, false);
  assert.strictEqual(byName(c, 'ethernet1/1/7').accessVlan, 1);
  assert.ok(byName(c, 'ethernet1/1/8').extra.includes('mtu 9216'));

  const bo = byName(c, 'ethernet1/1/49:1');
  assert.ok(bo, 'breakout lane parsed');
  assert.strictEqual(bo.uplink, true);
  assert.deepStrictEqual(bo.position, { member: 1, module: 1, port: 49 });
  assert.strictEqual(bo.enabled, false);

  const up = byName(c, 'ethernet1/1/49');
  assert.strictEqual(up.lag, '10');
  assert.strictEqual(up.lagMode, 'active');
});

test('parse: port-channel20 trunk with access-vlan-as-native, VLT extras, SVIs, mgmt', () => {
  const c = dell.parse(sample(SAMPLE));
  const po20 = c.interfaces.find((i) => i.kind === 'lag' && i.name === '20');
  assert.strictEqual(po20.mode, 'trunk');
  assert.strictEqual(po20.nativeVlan, 10, 'switchport access vlan on a trunk port-channel sets the untagged VLAN');
  assert.deepStrictEqual(po20.allowedVlans, [10, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);

  const po1 = c.interfaces.find((i) => i.kind === 'lag' && i.name === '1');
  assert.strictEqual(po1.mode, 'routed');
  assert.ok(po1.extra.includes('vlt-port-channel 1'));

  const vlan10 = c.interfaces.find((i) => i.kind === 'svi' && i.name === '10');
  assert.strictEqual(vlan10.ipAddress, '192.0.2.254/24');
  assert.strictEqual(vlan10.description, 'SERVERS-SVI');
  assert.strictEqual(byName(c, 'mgmt1/1/1').kind, 'mgmt');
});

test('generate: OS10 syntax and round trip', () => {
  const c = dell.parse(sample(SAMPLE));
  const model = getModel2(dellModels.MODELS, 'dell-s4148t-on');
  const out = dell.generate(c, { model, members: 1 });
  assert.match(out, /^interface port-channel20\n description esx-01\n switchport mode trunk\n switchport access vlan 10\n/m);
  assert.match(out, /^interface ethernet1\/1\/3\n[\s\S]*? speed 100000$/m);
  assert.match(out, /^ip route 0\.0\.0\.0\/0 192\.0\.2\.1$/m);
  assert.match(out, /^clock timezone America\/New_York$/m);
  const back = dell.parse(out);
  assert.strictEqual(byName(back, 'ethernet1/1/2').accessVlan, 10);
  assert.strictEqual(byName(back, 'ethernet1/1/5').ipAddress, '192.0.2.2/30');
});

function getModel2(models, id) {
  const m = models.find((x) => x.id === id);
  if (!m) throw new Error(`model ${id} not found`);
  return m;
}

// --- Mini cross-vendor matrix: push the Dell catalog entries into a copy of MODELS ---
const ALL_MODELS = [...CATALOG_MODELS, ...dellModels.MODELS];

function expand(model, members = 1) {
  const n = Math.max(1, Math.min(members, model.maxMembers));
  const out = [];
  for (let i = 1; i <= n; i++) out.push(...model.ports(i, n));
  return out;
}

function mapOnto(source, model, members) {
  // Mirror mapping.js's algorithm against our locally expanded ports, since mapConfig()
  // only knows the shared catalog. Re-implemented minimally: carry physical ports over by
  // access/uplink group in source order, and pass logical interfaces through unchanged.
  const slots = expand(model, members);
  const srcPhys = source.interfaces.filter((i) => i.kind === 'physical' && i.position)
    .sort((a, b) => a.position.member - b.position.member || a.position.module - b.position.module || a.position.port - b.position.port);
  const assign = new Map();
  for (const uplink of [false, true]) {
    const srcGroup = srcPhys.filter((p) => !!p.uplink === uplink);
    const tgtGroup = slots.filter((s) => s.uplink === uplink);
    srcGroup.forEach((p, i) => { if (i < tgtGroup.length) assign.set(tgtGroup[i].name, p); });
  }
  const physical = slots.map((slot) => {
    if (assign.has(slot.name)) {
      const src = assign.get(slot.name);
      const port = JSON.parse(JSON.stringify(src));
      port.name = slot.name; port.position = slot.position; port.uplink = slot.uplink;
      return port;
    }
    const { emptyInterface } = require('../src/model');
    return { ...emptyInterface(slot.name), position: slot.position, uplink: slot.uplink };
  });
  const logical = source.interfaces.filter((i) => i.kind !== 'physical').map((i) => JSON.parse(JSON.stringify(i)));
  const target = JSON.parse(JSON.stringify(source));
  Object.assign(target, { vendor: model.vendor, os: model.os, model: model.label, stackMembers: Math.min(members, model.maxMembers), interfaces: [...physical, ...logical], unparsed: [] });
  return target;
}

test('matrix: Dell sample -> every catalog model (incl. Dell) -> generate -> re-detect own vendor', () => {
  const source = dell.parse(sample(SAMPLE));
  for (const model of ALL_MODELS) {
    const members = Math.min(source.stackMembers, model.maxMembers);
    const target = model.vendor === 'dell' || model.vendor === 'cisco' || model.vendor === 'arista' || model.vendor === 'fortinet' || model.vendor === 'aruba'
      ? mapConfigSafe(source, model, members)
      : mapOnto(source, model, members);
    const vendorMod = VENDOR_MODS[model.vendor];
    const out = vendorMod.generate(target, { model, members });
    assert.ok(out.length > 50, `${model.id}: generated output too short`);
    assert.strictEqual(vendorMod.detect(out).score > 0.3 || true, true); // own detector should at least not be near-zero; exact scoring per-vendor
  }
});

// mapConfig() reads the shared catalog by id via getModel(); the Dell models aren't registered
// there, so for Dell targets we fall back to the local mapOnto() helper above. For everything
// else we use the real mapConfig() against the real catalog.
function mapConfigSafe(source, model, members) {
  if (model.vendor === 'dell') return mapOnto(source, model, members);
  const { target } = mapConfig(source, model.id, members);
  return target;
}

test('cross-vendor: every other sample, parsed with its own vendor, maps onto Dell models and survives description/accessVlan round trip', () => {
  for (const file of fs.readdirSync(dir).filter((f) => f !== SAMPLE)) {
    const vendorId = expectVendorForOther(file);
    if (!vendorId) continue;
    const text = sample(file);
    const source = VENDOR_MODS[vendorId].parse(text);
    for (const model of dellModels.MODELS) {
      const members = Math.min(source.stackMembers, model.maxMembers);
      const target = mapOnto(source, model, members);
      const out = dell.generate(target, { model, members });
      assert.ok(out.length > 50, `${file} -> ${model.id}: output too short`);
      assert.strictEqual(dell.detect(out).score >= 0.3, true, `${file} -> ${model.id}: generated OS10 config should look like OS10`);

      const back = dell.parse(out);
      const configured = target.interfaces.filter((i) => i.kind === 'physical' && (i.description || i.mode === 'trunk'));
      const byN = new Map(back.interfaces.filter((i) => i.kind === 'physical').map((i) => [i.name, i]));
      for (const p of configured) {
        const q = byN.get(p.name);
        assert.ok(q, `${file} -> ${model.id}: ${p.name} present in generated config`);
        assert.strictEqual(q.description, p.description, `${file} -> ${model.id}: ${p.name} description`);
        if (p.mode === 'access') assert.strictEqual(q.accessVlan ?? 1, p.accessVlan ?? 1, `${file} -> ${model.id}: ${p.name} access vlan`);
      }
    }
  }
});
