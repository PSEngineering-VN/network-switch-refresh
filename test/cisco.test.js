'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cisco = require('../src/vendors/cisco');
const { getModel } = require('../src/lib/catalog');

const sample = (f) => fs.readFileSync(path.join(__dirname, '..', 'samples', 'configs', f), 'utf8');
const byName = (cfg, n) => cfg.interfaces.find((i) => i.name === n);

test('detect: Cisco samples score high, others low', () => {
  const d = cisco.detect(sample('cisco-ios-sample.txt'));
  assert.ok(d.score >= 0.8, `score ${d.score}`);
  assert.strictEqual(d.os, 'ios-xe');
  const d2 = cisco.detect(sample('cisco-2960x-stack-sample.txt'));
  assert.ok(d2.score >= 0.8);
  assert.strictEqual(d2.os, 'ios');
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'samples', 'configs')).filter((x) => !x.startsWith('cisco'))) {
    assert.ok(cisco.detect(sample(f)).score < 0.4, `${f} should not look like Cisco`);
  }
});

test('detect: NX-OS', () => {
  const d = cisco.detect('!Command: show running-config\nversion 9.3(8)\nfeature lacp\nfeature interface-vlan\ninterface Ethernet1/1\n  switchport mode trunk\n');
  assert.strictEqual(d.os, 'nx-os');
  assert.ok(d.score >= 0.6);
});

test('parse: 3850 sample', () => {
  const c = cisco.parse(sample('cisco-ios-sample.txt'));
  assert.strictEqual(c.vendor, 'cisco');
  assert.strictEqual(c.hostname, 'BLDG-A-IDF2-SW01');
  assert.strictEqual(c.model, 'WS-C3850-48P');
  assert.strictEqual(c.version, '16.12');
  assert.strictEqual(c.stackMembers, 1);
  assert.deepStrictEqual(c.vlans.map((v) => v.id), [10, 20, 30, 40, 50, 60, 99, 999]);
  assert.strictEqual(c.vlans[0].name, 'DATA');

  const p1 = byName(c, 'GigabitEthernet1/0/1');
  assert.deepStrictEqual(p1.position, { member: 1, module: 0, port: 1 });
  assert.strictEqual(p1.uplink, false);
  assert.strictEqual(p1.mode, 'access');
  assert.strictEqual(p1.accessVlan, 10);
  assert.strictEqual(p1.voiceVlan, 20);
  assert.ok(p1.edgePort && p1.bpduGuard);

  const ap = byName(c, 'GigabitEthernet1/0/31');
  assert.strictEqual(ap.mode, 'trunk');
  assert.strictEqual(ap.nativeVlan, 30);
  assert.deepStrictEqual(ap.allowedVlans, [10, 30, 40]);

  assert.strictEqual(byName(c, 'GigabitEthernet1/0/35').poe, false);
  assert.strictEqual(byName(c, 'GigabitEthernet1/0/35').igmpSnooping, false);
  assert.strictEqual(byName(c, 'GigabitEthernet1/0/43').speed, '100');
  assert.strictEqual(byName(c, 'GigabitEthernet1/0/43').duplex, 'full');
  assert.strictEqual(byName(c, 'GigabitEthernet1/0/44').enabled, false);

  const routed = byName(c, 'GigabitEthernet1/0/47');
  assert.strictEqual(routed.mode, 'routed');
  assert.strictEqual(routed.ipAddress, '10.255.0.2/30');

  const def = byName(c, 'GigabitEthernet1/0/48');
  assert.strictEqual(def.mode, 'access');
  assert.strictEqual(def.accessVlan, 1);

  const up = byName(c, 'GigabitEthernet1/1/1');
  assert.strictEqual(up.uplink, true);
  assert.strictEqual(up.lag, '1');
  assert.strictEqual(up.lagMode, 'active');
  assert.strictEqual(up.dhcpSnoopingTrust, true);

  const po = c.interfaces.find((i) => i.kind === 'lag');
  assert.strictEqual(po.name, '1');
  assert.strictEqual(po.lag, '1');
  assert.deepStrictEqual(po.allowedVlans, [10, 20, 30, 40, 50, 60, 99]);
  assert.strictEqual(po.nativeVlan, 1);

  assert.strictEqual(c.interfaces.find((i) => i.name === 'GigabitEthernet0/0').kind, 'mgmt');
  const svi = c.interfaces.find((i) => i.kind === 'svi' && i.name === '99');
  assert.strictEqual(svi.accessVlan, 99);
  assert.strictEqual(svi.ipAddress, '10.20.99.12/24');

  assert.deepStrictEqual(c.global.dhcpSnooping, { enabled: true, vlans: [10, 20, 30, 50] });
  assert.strictEqual(c.global.igmpSnooping.enabled, true);
  assert.ok(!c.global.igmpSnooping.vlans.includes(50));
  assert.strictEqual(c.global.stpMode, 'rapid-pvst');
  assert.strictEqual(c.global.defaultGateway, '10.20.99.1');
  assert.deepStrictEqual(c.global.dns, ['10.10.1.10', '10.10.1.11']);
  assert.strictEqual(c.global.domain, 'corp.example.local');
  assert.deepStrictEqual(c.global.ntp, ['10.10.1.1', '10.10.1.2']);
  assert.deepStrictEqual(c.global.syslog, ['10.10.1.50']);
  assert.strictEqual(c.global.timezone, 'EST -5 0');
  assert.ok(c.unparsed.some((l) => l.startsWith('aaa new-model')));
  assert.ok(!c.unparsed.some((l) => /Authorized access/.test(l)), 'banner body skipped');
  assert.ok(!c.unparsed.some((l) => /^line /.test(l)), 'line blocks skipped');
});

test('parse: 2960-X stack sample', () => {
  const c = cisco.parse(sample('cisco-2960x-stack-sample.txt'));
  assert.strictEqual(c.stackMembers, 2);
  assert.strictEqual(c.model, 'WS-C2960X-48FPD-L');
  assert.strictEqual(c.global.domain, 'branch.example.local');
  assert.deepStrictEqual(c.global.dns, ['10.30.1.10', '10.30.1.11']);
  const phys = c.interfaces.filter((i) => i.kind === 'physical');
  assert.strictEqual(phys.length, 2 * (48 + 2));
  const te = byName(c, 'TenGigabitEthernet2/0/1');
  assert.deepStrictEqual(te.position, { member: 2, module: 0, port: 1 });
  assert.strictEqual(te.uplink, true);
  assert.strictEqual(te.lag, '1');
  assert.strictEqual(byName(c, 'GigabitEthernet2/0/37').nativeVlan, 130);
  assert.strictEqual(c.interfaces.find((i) => i.name === 'FastEthernet0').kind, 'mgmt');
});

test('parse: trunk allowed add/remove/except/none edge cases', () => {
  const cfg = (lines) => cisco.parse(`interface GigabitEthernet1/0/1\n switchport mode trunk\n${lines}\n`).interfaces[0];
  assert.strictEqual(cfg('').allowedVlans, 'all');
  assert.deepStrictEqual(cfg(' switchport trunk allowed vlan 10-12\n switchport trunk allowed vlan add 20,30-31').allowedVlans, [10, 11, 12, 20, 30, 31]);
  assert.deepStrictEqual(cfg(' switchport trunk allowed vlan 10-12\n switchport trunk allowed vlan remove 11').allowedVlans, [10, 12]);
  assert.deepStrictEqual(cfg(' switchport trunk allowed vlan none').allowedVlans, []);
  assert.deepStrictEqual(cfg(' switchport trunk allowed vlan none\n switchport trunk allowed vlan add 5').allowedVlans, [5]);
  const ex = cfg(' switchport trunk allowed vlan except 1-4000').allowedVlans;
  assert.strictEqual(ex.length, 94);
  assert.strictEqual(ex[0], 4001);
  const rmAll = cfg(' switchport trunk allowed vlan all\n switchport trunk allowed vlan remove 2-4094').allowedVlans;
  assert.deepStrictEqual(rmAll, [1]);
  assert.strictEqual(cfg(' switchport trunk allowed vlan all\n switchport trunk allowed vlan add 7').allowedVlans, 'all');
});

test('parse: abbreviations, channel-group modes, NX-OS basics', () => {
  const c = cisco.parse([
    'interface Gi1/0/5', ' channel-group 7 mode on', '!',
    'interface Te1/1/2', ' channel-group 8', '!',
    'interface Gi0/3', ' description legacy', '!',
  ].join('\n'));
  assert.strictEqual(c.interfaces[0].name, 'GigabitEthernet1/0/5');
  assert.strictEqual(c.interfaces[0].lagMode, 'static');
  assert.strictEqual(c.interfaces[1].uplink, true);
  assert.strictEqual(c.interfaces[1].lag, '8');
  assert.deepStrictEqual(c.interfaces[2].position, { member: 1, module: 0, port: 3 });

  const nx = cisco.parse([
    '!Command: show running-config', 'version 9.3(8) Bios:version 05.45', 'switchname NX-LEAF1', 'feature lacp',
    'vlan 1,10,20', 'vlan 10', '  name APP', '',
    'interface port-channel10', '  switchport mode trunk', '  switchport trunk allowed vlan 10,20', '',
    'interface Ethernet1/49', '  switchport mode trunk', '  channel-group 10 mode active', '',
    'interface Ethernet1/1', '  no switchport', '  ip address 192.168.5.1/31', '',
    'interface mgmt0', '  vrf member management', '  ip address 10.0.0.5/24',
  ].join('\n'));
  assert.strictEqual(nx.os, 'nx-os');
  assert.strictEqual(nx.hostname, 'NX-LEAF1');
  assert.strictEqual(nx.version, '9.3(8)');
  assert.deepStrictEqual(nx.vlans.map((v) => v.id), [1, 10, 20]);
  assert.strictEqual(nx.vlans.find((v) => v.id === 10).name, 'APP');
  assert.strictEqual(nx.interfaces.find((i) => i.kind === 'lag').name, '10');
  assert.strictEqual(byName(nx, 'Ethernet1/49').lag, '10');
  assert.strictEqual(byName(nx, 'Ethernet1/1').ipAddress, '192.168.5.1/31');
  assert.strictEqual(byName(nx, 'mgmt0').kind, 'mgmt');
});

const PORT_FIELDS = ['mode', 'accessVlan', 'voiceVlan', 'nativeVlan', 'allowedVlans', 'lag', 'lagMode', 'description',
  'enabled', 'dhcpSnoopingTrust', 'edgePort', 'bpduGuard', 'ipAddress'];

for (const f of ['cisco-ios-sample.txt', 'cisco-2960x-stack-sample.txt']) {
  test(`round trip: ${f} parse -> generate -> parse`, () => {
    const a = cisco.parse(sample(f));
    const target = { model: getModel('cisco-c9300-48p'), members: a.stackMembers };
    const text = cisco.generate(a, target);
    assert.ok(!/encapsulation dot1q/.test(text));
    assert.match(text, /^hostname /m);
    const b = cisco.parse(text);
    for (const ia of a.interfaces.filter((i) => ['physical', 'lag', 'svi'].includes(i.kind))) {
      const ib = b.interfaces.find((x) => x.kind === ia.kind && x.name === ia.name);
      assert.ok(ib, `missing ${ia.kind} ${ia.name}`);
      for (const k of PORT_FIELDS) {
        if (ia.kind === 'svi' && !['description', 'enabled', 'ipAddress', 'accessVlan'].includes(k)) continue;
        assert.deepStrictEqual(ib[k], ia[k], `${ia.name}.${k}`);
      }
      if (ia.kind === 'physical') assert.strictEqual(ib.poe === false, ia.poe === false, `${ia.name}.poe`);
    }
    assert.deepStrictEqual(b.vlans, a.vlans);
    assert.deepStrictEqual(b.global.dhcpSnooping, a.global.dhcpSnooping);
    assert.deepStrictEqual(b.global.igmpSnooping, a.global.igmpSnooping);
    for (const k of ['stpMode', 'defaultGateway', 'dns', 'ntp', 'syslog', 'domain', 'timezone']) {
      assert.deepStrictEqual(b.global[k], a.global[k], k);
    }
  });
}

test('generate: lag/svi from mapping layer conventions and unknown ports', () => {
  const { emptyConfig, emptyInterface } = require('../src/model');
  const c = emptyConfig('cisco', 'ios-xe');
  const lag = Object.assign(emptyInterface('3', 'lag'), { lag: '3', mode: 'trunk', allowedVlans: [10, 20], nativeVlan: 1 });
  const svi = Object.assign(emptyInterface('10', 'svi'), { accessVlan: 10, ipAddress: '10.1.1.2/24' });
  const unk = emptyInterface('GigabitEthernet1/0/9');
  const off = Object.assign(emptyInterface('GigabitEthernet1/0/10'), { enabled: false });
  c.interfaces.push(lag, svi, unk, off);
  const out = cisco.generate(c, { model: getModel('cisco-c9300-48p'), members: 1 });
  assert.match(out, /interface Port-channel3\n switchport mode trunk\n switchport trunk allowed vlan 10,20/);
  assert.match(out, /interface Vlan10\n ip address 10\.1\.1\.2 255\.255\.255\.0/);
  assert.ok(!/GigabitEthernet1\/0\/9\b/.test(out));
  assert.match(out, /interface GigabitEthernet1\/0\/10\n shutdown/);
});
