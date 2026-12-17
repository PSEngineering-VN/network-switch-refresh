'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { splitConfigs } = require('../src/lib/split');

const sample = (f) => fs.readFileSync(path.join(__dirname, '..', 'samples', 'configs', f), 'utf8');

test('a single switch config is not split', () => {
  const result = splitConfigs(sample('cisco-ios-sample.txt'));
  assert.strictEqual(result.length, 1);
  assert.strictEqual(result[0].text.trim(), sample('cisco-ios-sample.txt').trim());
});

test('two concatenated dumps (no separator) split on the repeated hostname line', () => {
  const a = sample('cisco-ios-sample.txt');
  const b = sample('aruba-aoscx-sample.txt');
  const result = splitConfigs(`${a}\n${b}`);
  assert.strictEqual(result.length, 2);
  assert.strictEqual(result[0].name, 'BLDG-A-IDF2-SW01');
  assert.strictEqual(result[1].name, 'BLDG-A-IDF2-CX01');
  assert.ok(result[0].text.includes('interface'));
  assert.ok(result[1].text.includes('interface'));
});

test('three dumps split with a quoted hostname (Aruba AOS-S) in the mix', () => {
  const parts = [sample('cisco-ios-sample.txt'), sample('aruba-aoss-2930f-sample.txt'), sample('arista-eos-7050-sample.txt')];
  const result = splitConfigs(parts.join('\n'));
  assert.strictEqual(result.length, 3);
  assert.strictEqual(result[0].name, 'BLDG-A-IDF2-SW01');
  assert.strictEqual(result[1].name, 'BLDG-A-IDF2-2930F-01');
});

test('an explicit separator line is honored even with only one hostname line per side', () => {
  const text = 'hostname SW-A\ninterface Gi1/0/1\n!\n----------\nhostname SW-B\ninterface Gi1/0/1\n!';
  const result = splitConfigs(text);
  assert.strictEqual(result.length, 2);
  assert.strictEqual(result[0].name, 'SW-A');
  assert.strictEqual(result[1].name, 'SW-B');
});

test('a Juniper set-format host-name line is recognized', () => {
  const a = sample('cisco-ios-sample.txt');
  const b = sample('juniper-ex-set.txt');
  const result = splitConfigs(`${a}\n${b}`);
  assert.strictEqual(result.length, 2);
  assert.strictEqual(result[1].name, 'sw-idf-02');
});
