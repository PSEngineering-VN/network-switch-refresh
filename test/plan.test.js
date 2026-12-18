'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { emptyConfig, emptyInterface } = require('../src/model');
const { planConversion } = require('../src/lib/plan');

function source(hostname, accessCount, { vlanId = 10, vlanName = 'USERS', lagId = '1' } = {}) {
  const c = emptyConfig('cisco', 'ios');
  c.hostname = hostname;
  c.vlans = [{ id: vlanId, name: vlanName }];
  for (let p = 1; p <= accessCount; p++) {
    c.interfaces.push({ ...emptyInterface(`Gi1/0/${p}`), position: { member: 1, module: 0, port: p }, mode: 'access', accessVlan: vlanId, description: `${hostname}-${p}` });
  }
  c.interfaces.push({ ...emptyInterface(`Port-channel${lagId}`, 'lag'), lag: lagId, mode: 'trunk', allowedVlans: [vlanId] });
  return c;
}

test('1:1 is equivalent to a single mapConfig pass', () => {
  const { targets, warnings } = planConversion(
    [{ name: 'SRC', config: source('SRC', 4) }],
    [{ hostname: 'TGT', modelId: 'cisco-c9300-24p', members: 1 }],
  );
  assert.strictEqual(targets.length, 1);
  const phys = targets[0].target.interfaces.filter((i) => i.kind === 'physical');
  assert.strictEqual(phys.find((p) => p.name === 'GigabitEthernet1/0/2').description, 'SRC-2');
  assert.strictEqual(phys.find((p) => p.name === 'GigabitEthernet1/0/2').sourceSwitch, 'SRC');
  assert.deepStrictEqual(warnings, []);
});

test('2-to-1 consolidation unions VLANs, renumbers colliding LAGs, and warns', () => {
  const a = source('A', 4, { vlanId: 10, vlanName: 'USERS', lagId: '1' });
  const b = source('B', 4, { vlanId: 10, vlanName: 'STAFF', lagId: '1' });
  const { targets, warnings } = planConversion(
    [{ name: 'A', config: a }, { name: 'B', config: b }],
    [{ hostname: 'MERGED', modelId: 'cisco-c9300-48p', members: 1 }],
  );
  assert.strictEqual(targets.length, 1);
  const phys = targets[0].target.interfaces.filter((i) => i.kind === 'physical');
  assert.strictEqual(phys.find((p) => p.sourceSwitch === 'A' && p.description === 'A-1').name, 'GigabitEthernet1/0/1');
  assert.strictEqual(phys.find((p) => p.sourceSwitch === 'B' && p.description === 'B-1').name, 'GigabitEthernet1/0/5');
  assert.ok(warnings.some((w) => w.includes('VLAN 10') && w.includes('USERS') && w.includes('STAFF')));
  const lags = targets[0].target.interfaces.filter((i) => i.kind === 'lag');
  assert.strictEqual(lags.length, 2);
  assert.ok(warnings.some((w) => w.includes('LAG 1') && w.includes('renumbered')));
});

test('1-to-2 expansion splits by port order and reports which target each port landed on', () => {
  const src = source('SRC', 30);
  const { targets } = planConversion(
    [{ name: 'SRC', config: src }],
    [
      { hostname: 'T1', modelId: 'cisco-c9300-24p', members: 1 },
      { hostname: 'T2', modelId: 'cisco-c9300-24p', members: 1 },
    ],
  );
  assert.strictEqual(targets.length, 2);
  const t1phys = targets[0].target.interfaces.filter((i) => i.kind === 'physical');
  const t2phys = targets[1].target.interfaces.filter((i) => i.kind === 'physical');
  assert.strictEqual(t1phys.find((p) => p.name === 'GigabitEthernet1/0/24').description, 'SRC-24');
  assert.strictEqual(t2phys.find((p) => p.name === 'GigabitEthernet1/0/1').description, 'SRC-25');
  assert.strictEqual(t2phys.find((p) => p.name === 'GigabitEthernet1/0/1').sourceSwitch, 'SRC');
});

test('overflow beyond every target is reported at the plan level, not silently dropped', () => {
  const { warnings, unmappedSource } = planConversion(
    [{ name: 'SRC', config: source('SRC', 60) }],
    [{ hostname: 'T1', modelId: 'cisco-c9300-24p', members: 1 }],
  );
  assert.ok(unmappedSource.length > 0);
  assert.ok(warnings.some((w) => w.includes('No target port left')));
});

test('a target with no source ports mapped to it warns and ships every port shut down', () => {
  const { targets } = planConversion(
    [{ name: 'SRC', config: source('SRC', 4) }],
    [
      { hostname: 'T1', modelId: 'cisco-c9300-24p', members: 1 },
      { hostname: 'T2', modelId: 'cisco-c9300-24p', members: 1 },
    ],
  );
  const t2 = targets[1];
  assert.ok(t2.warnings.some((w) => w.includes('no source ports mapped')));
  const phys = t2.target.interfaces.filter((i) => i.kind === 'physical');
  assert.ok(phys.every((p) => p.enabled === false));
});
