'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const aruba = require('../src/vendors/aruba');
const { getModel } = require('../src/lib/catalog');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'samples', 'configs', f), 'utf8');
const CX = read('aruba-aoscx-sample.txt');
const AOSS = read('aruba-aoss-2930f-sample.txt');
const phys = (cfg, name) => cfg.interfaces.find((i) => i.kind === 'physical' && i.name === name);
const lag = (cfg, id) => cfg.interfaces.find((i) => i.kind === 'lag' && i.lag === id);

const PORT_KEYS = ['mode', 'accessVlan', 'nativeVlan', 'voiceVlan', 'allowedVlans', 'lag', 'lagMode', 'description',
  'enabled', 'dhcpSnoopingTrust', 'edgePort', 'bpduGuard', 'poe', 'ipAddress'];
const portView = (cfg) => cfg.interfaces.filter((i) => i.kind !== 'mgmt' && i.kind !== 'loopback')
  .map((i) => [i.kind, i.name, ...PORT_KEYS.map((k) => JSON.stringify(i[k]))].join('|')).sort();

test('detect: AOS-CX', () => {
  const d = aruba.detect(CX);
  assert.equal(d.os, 'aos-cx');
  assert.ok(d.score >= 0.8, `score ${d.score}`);
  assert.ok(d.evidence.length);
});

test('detect: AOS-S', () => {
  const d = aruba.detect(AOSS);
  assert.equal(d.os, 'aos-s');
  assert.ok(d.score >= 0.8);
});

test('detect: non-Aruba text scores low', () => {
  assert.ok(aruba.detect('interface GigabitEthernet1/0/1\n switchport mode access\n').score < 0.3);
});

test('parse AOS-CX sample', () => {
  const c = aruba.parse(CX);
  assert.equal(c.os, 'aos-cx');
  assert.equal(c.hostname, 'BLDG-A-IDF2-CX01');
  assert.equal(c.model, '6300M 48G PoE');
  assert.equal(c.stackMembers, 1);
  assert.deepEqual(c.unparsed, []);
  const desk = phys(c, '1/1/1');
  assert.equal(desk.mode, 'access'); assert.equal(desk.accessVlan, 10); assert.equal(desk.voiceVlan, 20);
  assert.ok(desk.edgePort && desk.bpduGuard);
  assert.deepEqual(desk.position, { member: 1, module: 1, port: 1 });
  const ap = phys(c, '1/1/31');
  assert.equal(ap.mode, 'trunk'); assert.equal(ap.nativeVlan, 30); assert.deepEqual(ap.allowedVlans, [10, 40]);
  assert.equal(phys(c, '1/1/35').poe, false);
  assert.equal(phys(c, '1/1/44').enabled, false);
  assert.equal(phys(c, '1/1/47').mode, 'routed');
  assert.equal(phys(c, '1/1/47').ipAddress, '10.255.0.6/30');
  const up = phys(c, '1/1/49');
  assert.equal(up.lag, '1'); assert.ok(up.uplink); assert.ok(!phys(c, '1/1/48').uplink);
  const l = lag(c, '1');
  assert.equal(l.name, '1'); assert.equal(l.lagMode, 'active'); assert.ok(l.dhcpSnoopingTrust);
  assert.deepEqual(l.allowedVlans, [10, 20, 30, 40, 50, 60, 99]);
  const svi = c.interfaces.find((i) => i.kind === 'svi');
  assert.equal(svi.name, '99'); assert.equal(svi.accessVlan, 99); assert.equal(svi.ipAddress, '10.10.99.13/24');
  assert.deepEqual(c.global.dhcpSnooping, { enabled: true, vlans: [10, 20, 30, 50] });
  assert.deepEqual(c.global.igmpSnooping.vlans, [10, 20, 30, 40, 60, 99]);
  assert.equal(c.global.defaultGateway, '10.10.99.1');
  assert.equal(c.vlans.find((v) => v.id === 999).name, 'BLACKHOLE');
});

test('parse AOS-S sample: VLAN-centric inversion, Trk, voice', () => {
  const c = aruba.parse(AOSS);
  assert.equal(c.os, 'aos-s');
  assert.equal(c.hostname, 'BLDG-A-IDF2-2930F-01');
  assert.match(c.model, /^2930F-48G-PoE\+/);
  assert.equal(c.version, 'WC.16.11.0015');
  assert.deepEqual(c.unparsed, []);
  assert.equal(c.interfaces.filter((i) => i.kind === 'physical').length, 52);
  const desk = phys(c, '1');
  assert.equal(desk.mode, 'access'); assert.equal(desk.accessVlan, 10); assert.equal(desk.voiceVlan, 20);
  assert.equal(desk.description, 'USER-DESK-201'); assert.ok(desk.edgePort && desk.bpduGuard);
  const ap = phys(c, '31');
  assert.equal(ap.mode, 'trunk'); assert.equal(ap.nativeVlan, 30); assert.deepEqual(ap.allowedVlans, [10, 40]);
  assert.equal(phys(c, '35').poe, false);
  assert.equal(phys(c, '43').speed, '100'); assert.equal(phys(c, '43').duplex, 'full');
  const unused = phys(c, '44');
  assert.equal(unused.enabled, false); assert.equal(unused.accessVlan, 999);
  assert.equal(phys(c, '48').accessVlan, 1); // default VLAN 1 membership
  const t = lag(c, '1');
  assert.equal(t.name, '1'); assert.equal(t.lagMode, 'active'); assert.ok(t.dhcpSnoopingTrust);
  assert.equal(t.mode, 'trunk'); assert.equal(t.nativeVlan, 1); assert.deepEqual(t.allowedVlans, [10, 20, 30, 40, 50, 60, 99]);
  const m49 = phys(c, '49');
  assert.equal(m49.lag, '1'); assert.ok(m49.uplink); assert.ok(m49.dhcpSnoopingTrust);
  assert.deepEqual(m49.allowedVlans, t.allowedVlans);
  const svi = c.interfaces.find((i) => i.kind === 'svi');
  assert.equal(svi.accessVlan, 99); assert.equal(svi.ipAddress, '10.10.99.14/24');
  assert.deepEqual(c.global.dhcpSnooping.vlans, [10, 20, 30, 50]);
  assert.equal(c.global.ntp[0], '10.10.1.10');
});

test('AOS-S parsing: stacked ports, modular letters, trunk without native', () => {
  const c = aruba.parse([
    '; J9850A Configuration Editor; Created on release #KB.16.10.0010',
    'hostname "CHASSIS"', 'trunk A23-A24 trk2 trunk',
    'vlan 1', '   name "DEFAULT_VLAN"', '   untagged A1-A10', '   no untagged A11-A12,Trk2', '   exit',
    'vlan 10', '   name "X"', '   tagged A11-A12,Trk2', '   exit',
    'vlan 20', '   tagged A11,Trk2', '   exit',
  ].join('\n'));
  assert.equal(c.model, '5406R zl2');
  const a11 = phys(c, 'A11');
  assert.equal(a11.mode, 'trunk'); assert.equal(a11.nativeVlan, null); assert.deepEqual(a11.allowedVlans, [10, 20]);
  assert.deepEqual(a11.position, { member: 1, module: 1, port: 11 }); assert.equal(a11.uplink, false);
  assert.equal(lag(c, '2').lagMode, 'static');
  const s = aruba.parse('; JL256A Configuration Editor; Created on release #WC.16.11.0015\nvsf\n   member 1\n      type "JL256A"\n      exit\n   member 2\n      type "JL256A"\n      exit\n   exit\nvlan 10\n   untagged 2/1-2/4\n   exit\n');
  assert.equal(s.stackMembers, 2);
  assert.equal(phys(s, '2/3').accessVlan, 10);
  assert.deepEqual(phys(s, '2/3').position, { member: 2, module: 0, port: 3 });
});

test('round trip: AOS-CX -> generate CX -> parse', () => {
  const a = aruba.parse(CX);
  const out = aruba.generate(a, { model: getModel('aruba-6300m-48g-poe'), members: 1 });
  assert.match(out, /^interface lag 1$/m);
  assert.match(out, /^vsf member 1\n {4}type jl661a/m);
  const b = aruba.parse(out);
  assert.equal(aruba.detect(out).os, 'aos-cx');
  assert.deepEqual(portView(b), portView(a));
  assert.deepEqual(b.global.dhcpSnooping, a.global.dhcpSnooping);
  assert.deepEqual(b.global.igmpSnooping, a.global.igmpSnooping);
  assert.deepEqual(b.vlans, a.vlans);
});

test('round trip: AOS-S -> generate AOS-S -> parse', () => {
  const a = aruba.parse(AOSS);
  const out = aruba.generate(a, { model: getModel('aruba-2930f-48g-poe'), members: 1 });
  assert.match(out, /^trunk 49-50 trk1 lacp$/m);
  assert.match(out, /^dhcp-snooping trust Trk1$/m);
  const b = aruba.parse(out);
  assert.equal(aruba.detect(out).os, 'aos-s');
  assert.deepEqual(b.unparsed, []);
  assert.deepEqual(portView(b), portView(a));
  assert.deepEqual(b.global.dhcpSnooping, a.global.dhcpSnooping);
  assert.deepEqual(b.global.igmpSnooping, a.global.igmpSnooping);
  assert.deepEqual(b.vlans, a.vlans);
});

test('cross-dialect: AOS-S sample renders as CX and back with same port semantics', () => {
  const a = aruba.parse(AOSS);
  const renamed = JSON.parse(JSON.stringify(a));
  for (const i of renamed.interfaces) if (i.kind === 'physical') i.name = `1/1/${i.position.port}`;
  const b = aruba.parse(aruba.generate(renamed, { model: getModel('aruba-6300m-48g-poe'), members: 1 }));
  const p1 = phys(b, '1/1/1');
  assert.equal(p1.accessVlan, 10); assert.equal(p1.voiceVlan, 20);
  assert.equal(lag(b, '1').lagMode, 'active');
  assert.deepEqual(phys(b, '1/1/31').allowedVlans, [10, 40]);
});
