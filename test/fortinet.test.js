'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fortinet = require('../src/vendors/fortinet');
const { getModel } = require('../src/lib/catalog');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'samples', 'configs', f), 'utf8');
const FSW = read('fortiswitch-sample.conf');
const FGT = read('fortigate-fortilink-sample.conf');
const target = { model: getModel('fortinet-fs-148f-fpoe'), members: 1 };
const port = (cfg, name) => cfg.interfaces.find((i) => i.name === name);

test('detect: FortiSwitchOS standalone', () => {
  const d = fortinet.detect(FSW);
  assert.ok(d.score >= 0.8, `score ${d.score}`);
  assert.strictEqual(d.os, 'fortiswitch-os');
  assert.ok(d.evidence.length);
});

test('detect: FortiGate FortiLink', () => {
  const d = fortinet.detect(FGT);
  assert.ok(d.score >= 0.8, `score ${d.score}`);
  assert.strictEqual(d.os, 'fortigate-fortilink');
});

test('detect: non-Fortinet text scores low', () => {
  assert.ok(fortinet.detect('hostname SW1\ninterface GigabitEthernet1/0/1\n switchport mode access\n').score < 0.3);
  assert.ok(fortinet.detect(read('cisco-ios-sample.txt')).score < 0.3);
});

test('parse: FortiSwitchOS sample', () => {
  const c = fortinet.parse(FSW);
  assert.strictEqual(c.vendor, 'fortinet');
  assert.strictEqual(c.os, 'fortiswitch-os');
  assert.strictEqual(c.hostname, 'BLDG-A-IDF2-FSW01');
  assert.strictEqual(c.model, 'FS-148F-FPOE');
  assert.match(c.version, /^7\.2\.5/);
  assert.deepStrictEqual(c.vlans.map((v) => v.id), [1, 10, 20, 30, 40, 50, 60, 99, 999]);
  assert.strictEqual(c.vlans.find((v) => v.id === 20).name, 'VOICE');

  const p1 = port(c, 'port1');
  assert.deepStrictEqual(p1.position, { member: 1, module: 0, port: 1 });
  assert.strictEqual(p1.mode, 'access');
  assert.strictEqual(p1.accessVlan, 10);
  assert.strictEqual(p1.voiceVlan, 20);
  assert.strictEqual(p1.description, 'USER-DESK-201');
  assert.strictEqual(p1.bpduGuard, true);
  assert.strictEqual(p1.edgePort, true);
  assert.strictEqual(p1.uplink, false);

  const ap = port(c, 'port31');
  assert.strictEqual(ap.mode, 'trunk');
  assert.strictEqual(ap.nativeVlan, 30);
  assert.deepStrictEqual(ap.allowedVlans, [10, 40]);

  assert.strictEqual(port(c, 'port35').poe, false);
  assert.strictEqual(port(c, 'port43').speed, '100');
  assert.strictEqual(port(c, 'port43').duplex, 'full');
  assert.strictEqual(port(c, 'port44').enabled, false);
  assert.strictEqual(port(c, 'port44').accessVlan, 999);

  const up = port(c, 'port49');
  assert.strictEqual(up.uplink, true);
  assert.strictEqual(up.lag, '1');
  assert.strictEqual(up.lagMode, 'active');
  assert.strictEqual(up.mode, 'trunk');
  assert.strictEqual(up.dhcpSnoopingTrust, true);
  assert.strictEqual(c.interfaces.filter((i) => i.kind === 'physical').length, 52);

  const lag = c.interfaces.find((i) => i.kind === 'lag');
  assert.strictEqual(lag.name, '1');
  assert.strictEqual(lag.lag, '1');
  assert.strictEqual(lag.description, 'UPLINK-TO-CORE-PO1');
  assert.deepStrictEqual(lag.allowedVlans, [10, 20, 30, 40, 50, 60, 99]);
  assert.strictEqual(lag.edgePort, false);

  const svi = c.interfaces.find((i) => i.kind === 'svi');
  assert.strictEqual(svi.name, '99');
  assert.strictEqual(svi.accessVlan, 99);
  assert.strictEqual(svi.ipAddress, '10.10.99.12/24');
  assert.strictEqual(c.interfaces.find((i) => i.kind === 'mgmt').ipAddress, '192.168.1.99/24');

  assert.deepStrictEqual(c.global.dhcpSnooping, { enabled: true, vlans: [10, 20, 30, 50] });
  assert.deepStrictEqual(c.global.igmpSnooping.vlans, [10, 20, 30, 40, 60, 99]);
  assert.strictEqual(c.global.defaultGateway, '10.10.99.1');
  assert.deepStrictEqual(c.global.dns, ['10.10.1.10', '10.10.1.11']);
  assert.strictEqual(c.global.domain, 'corp.example.local');
  assert.deepStrictEqual(c.global.ntp, ['10.10.1.10']);
  assert.deepStrictEqual(c.global.syslog, ['10.10.1.20']);
  assert.strictEqual(c.global.stpMode, 'mstp');
  assert.ok(port(c, 'port1').extra.includes('snmp-index 1'));
  assert.deepStrictEqual(c.unparsed, []);
});

test('parse: FortiGate FortiLink sample', () => {
  const c = fortinet.parse(FGT);
  assert.strictEqual(c.os, 'fortigate-fortilink');
  assert.strictEqual(c.hostname, 'BLDG-A-IDF2-FSW01');
  assert.strictEqual(c.model, 'FS-148F-FPOE');
  assert.ok(!c.vlans.some((v) => v.id === 4093), 'quarantine VLAN excluded');
  assert.strictEqual(c.vlans.find((v) => v.id === 10).name, 'DATA');

  const p1 = port(c, 'port1');
  assert.strictEqual(p1.mode, 'access');
  assert.strictEqual(p1.accessVlan, 10);
  assert.strictEqual(p1.voiceVlan, 20);
  assert.strictEqual(p1.bpduGuard, true);
  const ap = port(c, 'port31');
  assert.strictEqual(ap.mode, 'trunk');
  assert.strictEqual(ap.nativeVlan, 30);
  assert.deepStrictEqual(ap.allowedVlans, [10, 40]);
  assert.strictEqual(port(c, 'port46').accessVlan, 1);
  assert.strictEqual(port(c, 'port45').enabled, false);
  assert.strictEqual(port(c, 'port36').poe, false);

  const lag = c.interfaces.find((i) => i.kind === 'lag');
  assert.strictEqual(lag.name, '1');
  assert.strictEqual(lag.description, 'UPLINK-TO-CORE-PO1');
  assert.deepStrictEqual(lag.allowedVlans, [10, 20, 30, 40, 50, 60, 99]);
  assert.strictEqual(port(c, 'port50').lag, '1');
  assert.strictEqual(port(c, 'port50').mode, 'trunk');

  const svi10 = c.interfaces.find((i) => i.kind === 'svi' && i.accessVlan === 10);
  assert.strictEqual(svi10.name, '10');
  assert.strictEqual(svi10.description, 'DATA');
  assert.strictEqual(svi10.ipAddress, '10.10.10.1/24');
  assert.deepStrictEqual(c.global.dhcpSnooping.vlans, [10, 20, 30, 50]);
  assert.deepStrictEqual(c.global.dns, ['10.10.1.10', '10.10.1.11']);
});

const PORT_FIELDS = ['mode', 'accessVlan', 'nativeVlan', 'voiceVlan', 'allowedVlans', 'lag', 'lagMode', 'description',
  'enabled', 'speed', 'dhcpSnoopingTrust', 'edgePort', 'bpduGuard'];

function assertRoundTrip(src) {
  const a = fortinet.parse(src);
  const text = fortinet.generate(a, target);
  const b = fortinet.parse(text);
  for (const pa of a.interfaces.filter((i) => i.kind === 'physical' || i.kind === 'lag')) {
    const pb = b.interfaces.find((i) => i.kind === pa.kind && i.name === pa.name);
    if (!pb) {
      // Generator omits ports left at factory defaults; those must really be default.
      assert.ok(pa.kind === 'physical' && pa.mode === 'access' && pa.accessVlan === 1 && !pa.description
        && pa.enabled && !pa.lag && !pa.speed, `${pa.kind} ${pa.name} missing after round trip`);
      continue;
    }
    for (const f of PORT_FIELDS) assert.deepStrictEqual(pb[f], pa[f], `${pa.name}.${f}`);
  }
  assert.deepStrictEqual(b.vlans, a.vlans);
  assert.deepStrictEqual(b.global.dhcpSnooping, a.global.dhcpSnooping);
  assert.deepStrictEqual(b.global.igmpSnooping.vlans, a.global.igmpSnooping.vlans);
  assert.strictEqual(b.hostname, a.hostname);
  return text;
}

test('round trip: FortiSwitchOS sample', () => {
  const text = assertRoundTrip(FSW);
  assert.match(text, /config switch trunk[\s\S]*edit "trunk1"[\s\S]*set members "port49" "port50"/);
  assert.match(text, /voice VLAN 20 carried tagged/);
  assert.match(text, /set gateway 10\.10\.99\.1\n\s+set device "vlan99"/);
});

test('round trip: FortiLink sample -> standalone FortiSwitchOS', () => {
  assertRoundTrip(FGT);
});

test('generate: handles cross-vendor canonical input', () => {
  const { emptyConfig, emptyInterface } = require('../src/model');
  const c = emptyConfig('cisco', 'ios-xe');
  c.hostname = 'X';
  c.vlans = [{ id: 10, name: 'DATA' }];
  c.global.dhcpSnooping = { enabled: true, vlans: [] };
  const p = Object.assign(emptyInterface('port1'), { mode: 'routed', ipAddress: '10.0.0.1/30', igmpSnooping: false });
  const t = Object.assign(emptyInterface('port2'), { mode: 'trunk', nativeVlan: 1, allowedVlans: 'all' });
  c.interfaces = [p, t];
  const out = fortinet.generate(c, target);
  assert.match(out, /source port was routed \(10\.0\.0\.1\/30\)/);
  assert.match(out, /edit "port2"\n\s+set allowed-vlans 10/);
  assert.match(out, /edit 10\n\s+set description "DATA"\n\s+set dhcp-snooping enable/);
});
