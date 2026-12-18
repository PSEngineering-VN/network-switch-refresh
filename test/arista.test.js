'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const arista = require('../src/vendors/arista');
const vendors = require('../src/vendors');
const { getModel } = require('../src/lib/catalog');
const { parseSpeed } = require('../src/vendors/arista/parse');

const dir = path.join(__dirname, '..', 'samples', 'configs');
const sample = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const byName = (cfg, n) => cfg.interfaces.find((i) => i.name === n);
const SAMPLE = 'arista-eos-7050-sample.txt';

test('detect: Arista sample wins over Cisco/NX-OS; other samples score low', () => {
  const d = vendors.detect(sample(SAMPLE));
  assert.strictEqual(d.best.vendor, 'arista');
  assert.ok(d.best.score >= 0.8);
  assert.ok(d.all.find((x) => x.vendor === 'cisco').score < 0.4, 'cisco penalized');
  for (const f of fs.readdirSync(dir).filter((x) => !x.startsWith('arista'))) {
    assert.ok(arista.detect(sample(f)).score < 0.4, `${f} should not look like Arista`);
  }
});

test('detect: banner-less EOS still detected', () => {
  const t = 'hostname x\n!\ninterface Ethernet1\n   description a\n   switchport access vlan 10\n!\ninterface Ethernet2\n!\nend\n';
  assert.strictEqual(vendors.detect(t).best.vendor, 'arista');
});

test('parse: header, globals, and capture noise', () => {
  const c = arista.parse(sample(SAMPLE));
  assert.strictEqual(c.vendor, 'arista');
  assert.strictEqual(c.os, 'eos');
  assert.strictEqual(c.hostname, 'dc-leaf-01');
  assert.strictEqual(c.model, 'DCS-7050TX-64');
  assert.strictEqual(c.version, '4.28.3M');
  assert.deepStrictEqual(c.vlans.map((v) => v.id), [10, 20, 30, 40, 50, 4094]);
  assert.strictEqual(c.global.stpMode, 'rapid-pvst');
  assert.strictEqual(c.global.defaultGateway, '10.20.0.1');
  assert.strictEqual(c.global.domain, 'example.lab');
  assert.deepStrictEqual(c.global.ntp, ['10.20.0.240']);
  assert.deepStrictEqual(c.global.syslog, ['10.20.0.31']);
  assert.strictEqual(c.global.timezone, 'America/New_York');
  // Partial capture before "! Command:" is dropped, so Ethernet47 keeps its real config.
  assert.strictEqual(byName(c, 'Ethernet47').accessVlan, 30);
  // Credentials never reach unparsed; MLAG does (so the engineer sees it).
  const un = c.unparsed.join('\n');
  assert.ok(!/username|snmp-server user|sha512/.test(un));
  assert.ok(/mlag configuration/.test(un));
});

test('parse: every physical port, including unconfigured and breakout lanes', () => {
  const c = arista.parse(sample(SAMPLE));
  const phys = c.interfaces.filter((i) => i.kind === 'physical');
  assert.strictEqual(phys.length, 17);
  assert.strictEqual(new Set(phys.map((p) => p.name)).size, phys.length, 'no duplicates');

  assert.deepStrictEqual(byName(c, 'Ethernet2').position, { member: 1, module: 0, port: 2 });
  assert.strictEqual(byName(c, 'Ethernet2').uplink, false);
  assert.ok(byName(c, 'Ethernet2').edgePort && byName(c, 'Ethernet2').bpduGuard);
  assert.strictEqual(byName(c, 'Ethernet3').speed, '100');
  assert.strictEqual(byName(c, 'Ethernet3').duplex, 'full');
  assert.strictEqual(byName(c, 'Ethernet4').mode, 'trunk');
  assert.strictEqual(byName(c, 'Ethernet4').allowedVlans, 'all');
  assert.strictEqual(byName(c, 'Ethernet5').mode, 'routed');
  assert.strictEqual(byName(c, 'Ethernet5').ipAddress, '192.0.2.2/30');
  assert.strictEqual(byName(c, 'Ethernet6').enabled, false);
  assert.strictEqual(byName(c, 'Ethernet7').accessVlan, 1);

  const up = byName(c, 'Ethernet49/1');
  assert.strictEqual(up.uplink, true);
  assert.deepStrictEqual(up.position, { member: 1, module: 0, port: 49 });
  assert.strictEqual(up.lag, '10');
  assert.strictEqual(up.lagMode, 'active');
  assert.strictEqual(byName(c, 'Ethernet49/2').accessVlan, 40);
  assert.strictEqual(byName(c, 'Ethernet51/1').speed, '40000');
});

test('parse: LAGs, SVIs, mgmt', () => {
  const c = arista.parse(sample(SAMPLE));
  const po20 = c.interfaces.find((i) => i.kind === 'lag' && i.name === '20');
  assert.strictEqual(po20.nativeVlan, 10);
  assert.deepStrictEqual(po20.allowedVlans, [10, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
  assert.ok(po20.extra.includes('mlag 20'));
  assert.strictEqual(c.interfaces.find((i) => i.kind === 'svi' && i.name === '10').ipAddress, '10.20.0.250/24');
  assert.strictEqual(byName(c, 'Management1').kind, 'mgmt');
});

test('parseSpeed variants', () => {
  assert.deepStrictEqual(parseSpeed(['forced', '1000full']), { speed: '1000', duplex: 'full' });
  assert.deepStrictEqual(parseSpeed(['100half']), { speed: '100', duplex: 'half' });
  assert.deepStrictEqual(parseSpeed(['forced', '40gfull']), { speed: '40000', duplex: 'full' });
  assert.deepStrictEqual(parseSpeed(['auto']), { speed: 'auto', duplex: null });
});

test('generate: EOS syntax and round trip', () => {
  const c = arista.parse(sample(SAMPLE));
  const model = getModel('arista-7050tx3-48c8');
  const out = arista.generate(c, { model, members: 1 });
  assert.match(out, /^interface Port-Channel20\n {3}description esx-01\n {3}switchport mode trunk\n {3}switchport trunk native vlan 10\n/m);
  assert.match(out, /^interface Ethernet3\n[\s\S]*?^ {3}speed forced 100full$/m);
  assert.match(out, /^ip route 0\.0\.0\.0\/0 10\.20\.0\.1$/m);
  assert.match(out, /^clock timezone America\/New_York$/m);
  const back = arista.parse(out);
  assert.strictEqual(byName(back, 'Ethernet2').accessVlan, 10);
  assert.strictEqual(byName(back, 'Ethernet5').ipAddress, '192.0.2.2/30');
  assert.strictEqual(byName(back, 'Ethernet51/1').lag, '1');
});
