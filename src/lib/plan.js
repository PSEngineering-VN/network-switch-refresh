'use strict';
// N-to-M planner: merges several parsed sources into one tagged virtual source,
// then lays its ports onto several target builds. mapConfig stays the per-target
// worker (see mapping.js); this module is the layer above it for the multi-switch
// case. Each physical port carries sourceSwitch so the grid/as-built can show
// where it came from.
const { withReferencedVlans } = require('../model');
const { getModel, expandPorts } = require('./catalog');
const { byPosition, digits, carryOver, blankPort, remapLagIds } = require('./mapping');

// Union N sources into one tagged pseudo-SwitchConfig. First source wins on any
// single-value conflict (hostname, gateway, STP mode, ...); every conflict is
// a warning, never silent. Decided with the user: union + auto-renumber + warn.
function mergeSources(named) {
  const warnings = [];
  const first = named[0].config;

  const vlans = [];
  const vlanById = new Map();
  for (const { name, config } of named) {
    for (const v of config.vlans || []) {
      const have = vlanById.get(v.id);
      if (!have) { vlanById.set(v.id, v); vlans.push({ ...v }); }
      else if (v.name && have.name && v.name !== have.name) {
        warnings.push(`VLAN ${v.id} is named "${have.name}" on ${named[0].name} but "${v.name}" on ${name}; kept "${have.name}".`);
      }
    }
  }
  vlans.sort((a, b) => a.id - b.id);

  const usedLagIds = new Set();
  const interfaces = [];
  for (const { name, config } of named) {
    const lagRename = new Map(); // old id -> new id, this source only
    config.interfaces.forEach((i, idx) => {
      const c = JSON.parse(JSON.stringify(i));
      c.sourceSwitch = name;
      c.sourceIdx = idx; // index within this source's own interface list (see mapping.js)
      if (c.kind === 'lag') {
        const id = c.lag || digits(c.name);
        if (usedLagIds.has(id) && !lagRename.has(id)) {
          let n = 1;
          while (usedLagIds.has(String(n))) n++;
          lagRename.set(id, String(n));
          warnings.push(`LAG ${id} on ${name} collides with another source; renumbered to ${n}.`);
        }
        const finalId = lagRename.get(id) || id;
        usedLagIds.add(finalId);
        c.lag = finalId;
      }
      interfaces.push(c);
    });
    // Physical ports that are members of a renamed LAG need the new id too.
    for (const i of interfaces) {
      if (i.sourceSwitch === name && i.kind === 'physical' && i.lag && lagRename.has(i.lag)) i.lag = lagRename.get(i.lag);
    }
  }

  const fields = [
    ['hostname', 'hostname'], ['global.defaultGateway', 'default gateway'], ['global.stpMode', 'STP mode'],
    ['global.domain', 'domain'],
  ];
  for (const [path, label] of fields) {
    const get = (o) => path.split('.').reduce((x, k) => x?.[k], o);
    const base = get(first);
    for (const { name, config } of named.slice(1)) {
      const v = get(config);
      if (v != null && base != null && v !== base) warnings.push(`${label} differs across sources (${base} vs ${v} on ${name}); kept ${base}.`);
    }
  }

  const merged = JSON.parse(JSON.stringify(first));
  Object.assign(merged, { vlans, interfaces, unparsed: [] });
  return { merged, warnings };
}

// Lay a merged source's physical ports across several target builds' slots,
// in target order, the same access/uplink-aware fill mapConfig uses for one
// target. Returns one mapConfig-shaped result per target, plus the warnings
// from merging the sources.
function planConversion(sources, targetSpecs) {
  if (!sources.length) throw new Error('At least one source is required.');
  if (!targetSpecs.length) throw new Error('At least one target is required.');
  const { merged, warnings: mergeWarnings } = mergeSources(sources);

  const targetSlots = targetSpecs.map((spec, idx) => {
    const model = getModel(spec.modelId);
    const members = Math.max(1, Math.min(Number(spec.members) || 1, model.maxMembers));
    return { spec, model, members, slots: expandPorts(spec.modelId, members).map((s) => ({ ...s, _t: idx })) };
  });
  const allSlots = targetSlots.flatMap((t) => t.slots);

  // Keep each source's ports together, in source order, then by position within
  // it — consolidation appends switches in sequence rather than interleaving
  // identical port numbers from different sources.
  const sourceOrder = new Map(sources.map(({ name }, i) => [name, i]));
  const srcPhys = merged.interfaces
    .filter((i) => i.kind === 'physical' && i.position && !i.stackLink)
    .sort((a, b) => sourceOrder.get(a.sourceSwitch) - sourceOrder.get(b.sourceSwitch) || byPosition(a, b));
  const noPos = merged.interfaces.filter((i) => i.kind === 'physical' && !i.position);
  const warningsByTarget = targetSpecs.map(() => []);
  for (const p of noPos) mergeWarnings.push(`Source port ${p.name} (${p.sourceSwitch}) has no physical position; not mapped.`);
  const stackLinks = merged.interfaces.filter((i) => i.kind === 'physical' && i.stackLink);
  for (const p of stackLinks) mergeWarnings.push(`${p.name} (${p.sourceSwitch}, ${p.description || 'stack link'}) is a stack-interconnect port; not migrated — use the target's own stacking ports/cables.`);

  const assign = new Map(); // slot.name+_t -> src port
  const unmapped = [];
  const key = (slot) => `${slot._t}:${slot.name}`;
  for (const uplink of [false, true]) {
    let srcGroup = srcPhys.filter((p) => !!p.uplink === uplink);
    if (uplink) {
      const used = (p) => !!(p.description || p.lag || p.mode === 'trunk' || p.mode === 'routed' || (p.accessVlan ?? 1) !== 1);
      srcGroup = [...srcGroup.filter(used), ...srcGroup.filter((p) => !used(p))];
    }
    const tgtGroup = allSlots.filter((s) => s.uplink === uplink);
    srcGroup.forEach((p, i) => {
      if (i < tgtGroup.length) assign.set(key(tgtGroup[i]), p);
      else unmapped.push(p);
    });
  }
  const free = allSlots.filter((s) => !assign.has(key(s)));
  for (const p of [...unmapped]) {
    const slot = free.shift();
    if (!slot) break;
    assign.set(key(slot), p);
    unmapped.splice(unmapped.indexOf(p), 1);
    warningsByTarget[slot._t].push(`${p.name} (${p.sourceSwitch}, ${p.uplink ? 'uplink' : 'access'}) placed on ${slot.name} (${slot.uplink ? 'uplink' : 'access'} slot) — review.`);
  }
  const unmappedConfigured = unmapped.filter((p) => p.description || p.mode !== 'unknown');
  if (unmappedConfigured.length) {
    const names = unmappedConfigured.slice(0, 5).map((p) => `${p.name} (${p.sourceSwitch})`).join(', ');
    const more = unmappedConfigured.length > 5 ? `, and ${unmappedConfigured.length - 5} more` : '';
    mergeWarnings.push(`No target port left for ${unmappedConfigured.length} configured source port(s) (${names}${more}). Add a target or a bigger model.`);
  }

  const isFgtGateway = (i) => i.kind === 'svi' && (i.extra || []).some((x) => x.startsWith('fortigate-gateway'));
  const gateways = merged.interfaces.filter(isFgtGateway);

  const results = targetSlots.map(({ spec, model, members, slots }, idx) => {
    const physical = slots.map((slot) => (assign.has(key(slot)) ? carryOver(assign.get(key(slot)), slot) : blankPort(slot)));
    if (!physical.some((p) => p.sourceName != null)) {
      warningsByTarget[idx].push('This target has no source ports mapped to it; every port will ship administratively shut down.');
    }
    return { spec, model, members, physical };
  });

  // Port name + source switch -> target index, so a LAG/SVI can be placed with
  // whichever target holds most of the physical ports it touches.
  const lookupKey = (i) => `${i.name}|${i.sourceSwitch}`;
  const portTargetIdx = new Map();
  results.forEach((r, idx) => { for (const p of r.physical) if (p.sourceName != null) portTargetIdx.set(`${p.sourceName}|${p.sourceSwitch}`, idx); });

  const logical = merged.interfaces.filter((i) => i.kind !== 'physical' && !isFgtGateway(i));
  const byTargetLogical = targetSpecs.map(() => []);
  for (const i of logical) {
    const c = JSON.parse(JSON.stringify(i));
    if (c.kind === 'lag') c.lag = c.lag || digits(c.name);
    const memberPorts = merged.interfaces.filter((p) => p.kind === 'physical' && ((c.kind === 'lag' && p.lag === c.lag) || (c.kind === 'svi' && (p.accessVlan === Number(c.accessVlan ?? digits(c.name)) || (p.allowedVlans || []).includes(Number(c.accessVlan ?? digits(c.name)))))));
    const counts = new Map();
    for (const p of memberPorts) {
      const idx = portTargetIdx.get(lookupKey(p));
      if (idx != null) counts.set(idx, (counts.get(idx) || 0) + 1);
    }
    let bestIdx = 0, bestCount = -1;
    for (const [idx, n] of counts) if (n > bestCount) { bestIdx = idx; bestCount = n; }
    if (counts.size > 1) mergeWarnings.push(`${c.kind === 'lag' ? 'LAG' : 'VLAN interface'} ${c.name} (${c.sourceSwitch}) spans more than one target; placed on target ${bestIdx + 1}.`);
    if (c.kind === 'lag') c.name = c.lag;
    if (c.kind === 'svi') { c.accessVlan = c.accessVlan ?? Number(digits(c.name)); c.name = String(c.accessVlan); }
    c.sourceName = i.name;
    byTargetLogical[bestIdx].push(c);
  }

  if (gateways.length) {
    mergeWarnings.push(`${gateways.length} VLAN interface(s) are FortiGate gateway IPs; not copied to any switch. Add a management SVI if needed.`);
  }

  const targets = results.map((r, idx) => {
    const target = JSON.parse(JSON.stringify(merged));
    Object.assign(target, {
      hostname: r.spec.hostname || merged.hostname,
      vendor: r.model.vendor, os: r.model.os, model: r.model.label, stackMembers: r.members,
      interfaces: [...r.physical, ...byTargetLogical[idx]], unparsed: [],
    });
    remapLagIds(target.interfaces);
    withReferencedVlans(target);
    return { spec: r.spec, target, warnings: warningsByTarget[idx], unmappedSource: [] };
  });
  // Ports that found no slot anywhere apply to every target's unmapped list equally;
  // surface them once at the plan level instead (see mergeWarnings above).
  // `merged` (every source's ports, tagged and unioned) is returned too: it's the
  // "Before" side for a multi-source as-built, since no single source is "the" source.
  return { merged, targets, warnings: mergeWarnings, unmappedSource: unmapped.map((p) => `${p.name} (${p.sourceSwitch})`) };
}

module.exports = { mergeSources, planConversion };
