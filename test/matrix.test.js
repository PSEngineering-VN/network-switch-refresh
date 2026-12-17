'use strict';
// Every sample -> every target model: parse, map, generate, re-detect, re-parse.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vendors = require('../src/vendors');
const { MODELS } = require('../src/lib/catalog');
const { mapConfig } = require('../src/lib/mapping');

const dir = path.join(__dirname, '..', 'samples', 'configs');
const samples = fs.readdirSync(dir).filter((f) => !f.startsWith('.'));
const PREFIX = { cisco: 'cisco', forti: 'fortinet', aruba: 'aruba', arista: 'arista', juniper: 'juniper', meraki: 'meraki', dell: 'dell', comware: 'comware', extreme: 'extreme' };
const expectVendor = (f) => {
  const k = Object.keys(PREFIX).find((p) => f.startsWith(p));
  if (!k) throw new Error(`No vendor prefix for sample ${f}`);
  return PREFIX[k];
};
const configured = (c) => c.interfaces.filter((i) => i.kind === 'physical' && (i.description || i.mode === 'trunk'));

for (const file of samples) {
  const text = fs.readFileSync(path.join(dir, file), 'utf8');

  test(`${file}: detected as ${expectVendor(file)}`, () => {
    assert.strictEqual(vendors.detect(text).best.vendor, expectVendor(file));
  });

  for (const model of MODELS) {
    test(`${file} -> ${model.id}`, () => {
      const source = vendors.getVendor(expectVendor(file)).parse(text);
      const members = Math.min(source.stackMembers, model.maxMembers);
      const { target } = mapConfig(source, model.id, members);
      const out = vendors.getVendor(model.vendor).generate(target, { model, members });
      assert.ok(out.length > 100);
      assert.strictEqual(vendors.detect(out).best.vendor, model.vendor, 'generated config re-detects as target vendor');

      const back = vendors.getVendor(model.vendor).parse(out);
      const byName = new Map(back.interfaces.filter((i) => i.kind === 'physical').map((i) => [i.name, i]));
      for (const p of configured(target)) {
        const q = byName.get(p.name);
        assert.ok(q, `${p.name} present in generated config`);
        assert.strictEqual(q.description, p.description, `${p.name} description`);
        // LAG members take VLANs from their LAG on most targets, so only standalone ports are compared.
        if (p.mode === 'access' && !p.lag && model.os !== 'aos-s') assert.strictEqual(q.accessVlan ?? q.nativeVlan ?? 1, p.accessVlan ?? 1, `${p.name} untagged vlan`);
      }
      const vlanIds = back.vlans.map((v) => v.id);
      // A Meraki ports CSV only holds VLANs that some port uses; unused VLAN definitions can't survive it.
      if (model.vendor !== 'meraki') for (const v of source.vlans) if (v.id !== 1) assert.ok(vlanIds.includes(v.id), `vlan ${v.id} carried over`);
    });
  }
}
