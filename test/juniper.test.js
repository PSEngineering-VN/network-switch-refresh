'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const juniper = require('../src/vendors/juniper');
const vendors = require('../src/vendors');
const catalog = require('../src/lib/catalog');
const { MODELS } = catalog;
const { MODELS: JUNIPER_MODELS } = require('../src/vendors/juniper/models');
const { mapConfig } = require('../src/lib/mapping');

// mapConfig/getModel only know catalog.js's MODELS array. Juniper isn't
// spliced into the real catalog yet, so push it in here for this test
// process only (per the scope note: don't edit src/lib/catalog.js itself).
for (const m of JUNIPER_MODELS) if (!catalog.MODELS.find((x) => x.id === m.id)) catalog.MODELS.push(m);

const dir = path.join(__dirname, '..', 'samples', 'configs');
const sample = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const byName = (cfg, n) => cfg.interfaces.find((i) => i.name === n);

const BRACE = 'juniper-ex-vc-brace.txt';
const SETF = 'juniper-ex-set.txt';
const MIST = 'juniper-mist-template.json';

// Target model used by mapping tests, built as a minimal fake "vendors" view
// since juniper isn't registered in src/vendors/index.js yet.
function getJuniperModel(id) {
  const m = JUNIPER_MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`unknown juniper model ${id}`);
  return m;
}

test('detect: both Junos dialects score high; other vendors stay low', () => {
  const brace = juniper.detect(sample(BRACE));
  const set = juniper.detect(sample(SETF));
  assert.strictEqual(brace.os, 'junos');
  assert.ok(brace.score >= 0.7, `brace score ${brace.score}`);
  assert.strictEqual(set.os, 'junos');
  assert.ok(set.score >= 0.7, `set score ${set.score}`);
  for (const f of fs.readdirSync(dir).filter((x) => !x.startsWith('juniper'))) {
    assert.ok(juniper.detect(sample(f)).score < 0.4, `${f} should not look like Juniper`);
  }
});

test('detect: Mist JSON recognized with its own os tag', () => {
  const d = juniper.detect(sample(MIST));
  assert.strictEqual(d.os, 'mist-json');
  assert.ok(d.score >= 0.7);
});

test('detect: other vendor detectors do not fire on Juniper samples', () => {
  for (const f of [BRACE, SETF, MIST]) {
    for (const id of vendors.VENDOR_IDS.filter((x) => x !== 'juniper')) {
      const d = vendors.getVendor(id).detect(sample(f));
      assert.ok(d.score < 0.4, `${id} should not score high on ${f} (got ${d.score})`);
    }
  }
});

test('parse (brace): globals, credentials skipped, VC members', () => {
  const c = juniper.parse(sample(BRACE));
  assert.strictEqual(c.vendor, 'juniper');
  assert.strictEqual(c.os, 'junos');
  assert.strictEqual(c.hostname, 'sw-access-01');
  assert.strictEqual(c.version, '21.4R3-S5.6');
  assert.strictEqual(c.global.domain, 'example.lab');
  assert.strictEqual(c.global.timezone, 'America/New_York');
  assert.deepStrictEqual(c.global.dns, ['192.0.2.11']);
  assert.deepStrictEqual(c.global.ntp, ['192.0.2.10']);
  assert.deepStrictEqual(c.global.syslog, ['192.0.2.30']);
  assert.strictEqual(c.global.defaultGateway, '10.20.10.254');
  assert.strictEqual(c.stackMembers, 2);
  assert.deepStrictEqual(c.vlans.map((v) => v.id), [10, 20, 30]);
  const un = c.unparsed.join('\n');
  assert.ok(!/encrypted-password|community "s3cr3t/.test(un), 'credentials never reach unparsed');
});

test('parse (brace): interface-range expansion, LAG, trunk, voice, poe, edge/bpdu', () => {
  const c = juniper.parse(sample(BRACE));
  // interface-range ACCESS expanded 20 members, each access/VLAN 10.
  assert.strictEqual(byName(c, 'ge-0/0/3').mode, 'access');
  assert.strictEqual(byName(c, 'ge-0/0/3').accessVlan, 10);
  assert.deepStrictEqual(byName(c, 'ge-0/0/3').position, { member: 1, module: 0, port: 3 });
  // ge-0/0/0 explicit config overrides range absence (not in range): disabled, no vlan.
  assert.strictEqual(byName(c, 'ge-0/0/0').enabled, false);
  assert.strictEqual(byName(c, 'ge-0/0/0').description, 'unused-spare');
  // ge-0/0/5: in range AND explicitly configured -> still access/VLAN 10, plus voice + dhcp trust.
  const phone = byName(c, 'ge-0/0/5');
  assert.strictEqual(phone.accessVlan, 10);
  assert.strictEqual(phone.voiceVlan, 20);
  assert.strictEqual(phone.dhcpSnoopingTrust, true);
  assert.strictEqual(phone.edgePort, true);
  assert.strictEqual(phone.bpduGuard, true);
  // PoE disable.
  assert.strictEqual(byName(c, 'ge-0/0/19').poe, false);
  // LAG membership via ether-options, including a cross-FPC member.
  assert.strictEqual(byName(c, 'ge-0/0/21').lag, '0');
  assert.strictEqual(byName(c, 'ge-1/0/0').mode, 'trunk');
  assert.strictEqual(byName(c, 'ge-1/0/0').nativeVlan, 10);
  assert.deepStrictEqual(byName(c, 'ge-1/0/0').allowedVlans, [10, 20, 30]);
  assert.deepStrictEqual(byName(c, 'ge-1/0/0').position, { member: 2, module: 0, port: 0 });
  // ae0 itself.
  const ae0 = c.interfaces.find((i) => i.kind === 'lag' && i.name === '0');
  assert.strictEqual(ae0.lagMode, 'active');
  assert.strictEqual(ae0.allowedVlans, 'all');
  // SVIs resolved via vlans{}.l3-interface, with IPs.
  const svi10 = c.interfaces.find((i) => i.kind === 'svi' && i.name === '10');
  assert.strictEqual(svi10.ipAddress, '10.20.10.1/24');
  const svi20 = c.interfaces.find((i) => i.kind === 'svi' && i.name === '20');
  assert.strictEqual(svi20.ipAddress, '10.20.20.1/24');
  // mgmt.
  assert.strictEqual(byName(c, 'me0').kind, 'mgmt');
  assert.strictEqual(byName(c, 'me0').ipAddress, '192.0.2.5/24');
  // igmp snooping enabled on DATA/VOICE only.
  assert.strictEqual(c.global.igmpSnooping.enabled, true);
  assert.deepStrictEqual(c.global.igmpSnooping.vlans.sort(), [10, 20]);
});

test('parse (set format): member-range expansion, numeric vlan members, mstp edge scoping', () => {
  const c = juniper.parse(sample(SETF));
  assert.strictEqual(c.hostname, 'sw-idf-02');
  assert.strictEqual(c.version, '22.2R3.15');
  assert.strictEqual(c.global.timezone, 'America/Chicago');
  assert.strictEqual(c.stackMembers, 1);
  // member-range expanded ge-0/0/1..24, access VLAN 10 (vlan referenced by numeric id, not name).
  assert.strictEqual(byName(c, 'ge-0/0/10').accessVlan, 10);
  assert.strictEqual(byName(c, 'ge-0/0/24').accessVlan, 10);
  // Uplink naming/uplink flag.
  const up = byName(c, 'xe-0/1/0');
  assert.strictEqual(up.uplink, true);
  assert.strictEqual(up.mode, 'trunk');
  assert.strictEqual(up.allowedVlans, 'all');
  assert.strictEqual(up.nativeVlan, 1);
  // LAG via ether-options on two uplink members, ae0 config applied to the ae itself.
  assert.strictEqual(byName(c, 'xe-0/1/1').lag, '0');
  assert.strictEqual(byName(c, 'xe-0/1/2').lag, '0');
  const ae0 = c.interfaces.find((i) => i.kind === 'lag' && i.name === '0');
  assert.strictEqual(ae0.lagMode, 'passive');
  assert.deepStrictEqual(ae0.allowedVlans, [10, 20]);
  // mstp edge is scoped to one interface here (not "all"), with bpdu-block-on-edge only applied where edge is set.
  assert.strictEqual(byName(c, 'ge-0/0/31').edgePort, true);
  assert.strictEqual(byName(c, 'ge-0/0/31').bpduGuard, true);
  assert.strictEqual(byName(c, 'ge-0/0/30').edgePort, false);
  // poe disable + voice + dhcp trust on the phone port.
  assert.strictEqual(byName(c, 'ge-0/0/31').poe, false);
  assert.strictEqual(byName(c, 'ge-0/0/31').voiceVlan, 20);
  assert.strictEqual(byName(c, 'ge-0/0/31').dhcpSnoopingTrust, true);
  // igmp-snooping vlan all -> every known vlan id.
  assert.deepStrictEqual(c.global.igmpSnooping.vlans.sort(), [10, 20]);
  // mgmt (vme) and irb SVI.
  assert.strictEqual(byName(c, 'vme').ipAddress, '192.0.2.6/24');
  const svi = c.interfaces.find((i) => i.kind === 'svi' && i.name === '10');
  assert.strictEqual(svi.ipAddress, '10.30.10.1/24');
  // credentials never leak.
  const un = c.unparsed.join('\n');
  assert.ok(!/encrypted-password|community "s3cr3t/.test(un));
});

test('parse (Mist JSON): port ranges, usages, networks, aggregated, dhcp snooping', () => {
  const c = juniper.parse(sample(MIST));
  assert.strictEqual(c.vendor, 'juniper');
  assert.strictEqual(c.os, 'mist-json');
  assert.strictEqual(c.hostname, 'sw-branch-14-template');
  assert.deepStrictEqual(c.vlans.map((v) => v.id).sort((a, b) => a - b), [10, 20, 30]);

  assert.strictEqual(byName(c, 'ge-0/0/0').enabled, false);
  assert.strictEqual(byName(c, 'ge-0/0/0').poe, false);

  const a1 = byName(c, 'ge-0/0/1');
  assert.strictEqual(a1.mode, 'access');
  assert.strictEqual(a1.accessVlan, 10);
  assert.strictEqual(a1.voiceVlan, 20);
  assert.strictEqual(a1.edgePort, true);

  const a23 = byName(c, 'ge-0/0/23');
  assert.strictEqual(a23.accessVlan, 10);

  const trunk = byName(c, 'ge-0/0/24');
  assert.strictEqual(trunk.mode, 'trunk');
  assert.deepStrictEqual(trunk.allowedVlans.sort(), [10, 30]);
  assert.strictEqual(trunk.description, 'esx-host-04');

  const uplink = byName(c, 'xe-0/1/0');
  assert.strictEqual(uplink.uplink, true);
  assert.strictEqual(uplink.allowedVlans, 'all');

  assert.strictEqual(byName(c, 'xe-0/1/1').lag, '0');
  assert.strictEqual(byName(c, 'xe-0/1/2').lag, '0');
  const ae0 = c.interfaces.find((i) => i.kind === 'lag' && i.name === '0');
  assert.strictEqual(ae0.lagMode, 'active');

  assert.strictEqual(c.global.dhcpSnooping.enabled, true);
  assert.deepStrictEqual(c.global.dhcpSnooping.vlans.sort(), [10, 30]);
  assert.deepStrictEqual(c.global.ntp, ['192.0.2.10']);
  assert.deepStrictEqual(c.global.dns, ['192.0.2.12']);
  assert.ok(c.unparsed.some((l) => /syslog host 192\.0\.2\.31/.test(l)));
});

test('generate: set-format syntax, NOTE lines, round trip', () => {
  const c = juniper.parse(sample(BRACE));
  const model = getJuniperModel('juniper-ex4100-48p');
  const out = juniper.generate(c, { model, members: 2 });
  assert.match(out, /^set system host-name sw-access-01$/m);
  assert.match(out, /^set vlans DATA vlan-id 10$/m);
  assert.match(out, /^set interfaces ge-0\/0\/5 unit 0 family ethernet-switching vlan members DATA$/m);
  assert.match(out, /^set interfaces ge-1\/0\/0 unit 0 family ethernet-switching interface-mode trunk$/m);
  assert.match(out, /^set routing-options static route 0\.0\.0\.0\/0 next-hop 10\.20\.10\.254$/m);

  const back = juniper.parse(out);
  assert.strictEqual(byName(back, 'ge-0/0/5').accessVlan, 10);
  assert.strictEqual(byName(back, 'ge-0/0/5').voiceVlan, 20);
  assert.strictEqual(byName(back, 'ge-1/0/0').mode, 'trunk');
  assert.deepStrictEqual(byName(back, 'ge-1/0/0').allowedVlans.sort(), [10, 20, 30]);
  for (const v of c.vlans) assert.ok(back.vlans.some((x) => x.id === v.id), `vlan ${v.id} carried over`);
});

test('generate: unsupported timezone produces a NOTE comment, not a bad set line', () => {
  const c = juniper.parse(sample(SETF)); // America/Chicago is fine; force a bad one
  c.global.timezone = 'CST6CDT';
  const model = getJuniperModel('juniper-ex2300-48p');
  const out = juniper.generate(c, { model, members: 1 });
  assert.match(out, /^# NOTE: source timezone "CST6CDT"/m);
});

test('mini-matrix: every Juniper sample -> every catalog model (incl. own) -> map -> generate -> re-detect', () => {
  const allTargets = MODELS; // already includes JUNIPER_MODELS, pushed in above
  for (const file of [BRACE, SETF]) { // Mist is source-only, not mapped from
    const text = sample(file);
    const source = juniper.parse(text);
    for (const model of allTargets) {
      const members = Math.min(source.stackMembers, model.maxMembers);
      const { target } = mapConfig(source, model.id, members);
      const targetVendor = model.vendor === 'juniper' ? juniper : vendors.getVendor(model.vendor);
      const out = targetVendor.generate(target, { model, members });
      assert.ok(out.length > 50, `${file} -> ${model.id} produced output`);
      const redetect = targetVendor.detect(out);
      assert.ok(redetect.score > 0, `${file} -> ${model.id} re-detects as ${model.vendor}`);
    }
  }
});

test('mini-matrix: every other vendor sample -> Juniper catalog models -> juniper.generate -> juniper.detect', () => {
  for (const file of fs.readdirSync(dir).filter((f) => !f.startsWith('juniper'))) {
    const text = sample(file);
    const best = vendors.detect(text).best;
    if (!best || !vendors.VENDOR_IDS.includes(best.vendor)) continue; // sample belongs to a vendor not registered yet (concurrent work)
    const source = vendors.getVendor(best.vendor).parse(text);
    for (const model of JUNIPER_MODELS) {
      const members = Math.min(source.stackMembers, model.maxMembers);
      const { target } = mapConfig(source, model.id, members);
      const out = juniper.generate(target, { model, members });
      assert.ok(out.length > 50, `${file} -> ${model.id}`);
      assert.strictEqual(juniper.detect(out).os, 'junos', `${file} -> ${model.id} generated config re-detects as junos`);
    }
  }
});
