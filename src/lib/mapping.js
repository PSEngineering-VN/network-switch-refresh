'use strict';
const { emptyInterface, withReferencedVlans } = require('../model');
const { getModel, expandPorts } = require('./catalog');

const byPosition = (a, b) =>
  a.position.member - b.position.member || a.position.module - b.position.module || a.position.port - b.position.port;

function digits(s) {
  const m = String(s ?? '').match(/(\d+)\s*$/);
  return m ? m[1] : String(s);
}

// Copy a source port's settings onto a target port slot.
function carryOver(src, slot) {
  const port = JSON.parse(JSON.stringify(src));
  port.name = slot.name;
  port.position = slot.position;
  port.uplink = slot.uplink;
  const s = Number(src.speed);
  port.speed = Number.isFinite(s) && s <= Number(slot.speed) ? src.speed : null;
  if (slot.poe === false) port.poe = null;
  port.sourceName = src.name;
  port.sourceIdx = src.sourceIdx ?? null;
  return port;
}

function blankPort(slot) {
  return { ...emptyInterface(slot.name), enabled: false, position: slot.position, uplink: slot.uplink, sourceName: null };
}

// Some vendors (e.g. Juniper ae0) number their first LAG from 0; Arista/Cisco/etc.
// require LAG IDs >= 1. Renumber any LAG id of "0" to the lowest free positive
// id, consistently across the logical LAG interface and the physical ports
// that reference it via `.lag`.
function remapLagIds(interfaces) {
  const used = new Set(interfaces.filter((i) => i.kind === 'lag').map((i) => String(i.lag ?? digits(i.name))));
  const rename = new Map();
  for (const i of interfaces) {
    if (i.kind !== 'lag') continue;
    const id = String(i.lag ?? digits(i.name));
    if (id === '0' && !rename.has(id)) {
      let n = 1;
      while (used.has(String(n))) n++;
      rename.set(id, String(n));
      used.add(String(n));
    }
  }
  if (!rename.size) return interfaces;
  for (const i of interfaces) {
    if (i.kind === 'lag') {
      const id = String(i.lag ?? digits(i.name));
      if (rename.has(id)) { i.lag = rename.get(id); i.name = i.lag; }
    } else if (i.kind === 'physical' && i.lag != null && rename.has(String(i.lag))) {
      i.lag = rename.get(String(i.lag));
    }
  }
  return interfaces;
}

/**
 * Build the target-side config: same logical settings as the source, laid onto
 * the target model's physical ports. Access ports fill access ports in order,
 * uplinks fill uplinks in order, across stack members. Returns warnings for
 * anything that didn't fit so the engineer can fix it in the grid.
 */
function mapConfig(source, targetModelId, members = 1) {
  const model = getModel(targetModelId);
  const slots = expandPorts(targetModelId, members);
  const warnings = [];

  // Index within the source's own interface list, kept on the port so the UI can
  // key a reassignment dropdown uniquely even when two interfaces share a name
  // (e.g. unprefixed stack-member ports).
  source.interfaces.forEach((i, idx) => { i.sourceIdx = idx; });
  const srcPhys = source.interfaces.filter((i) => i.kind === 'physical' && i.position && !i.stackLink).sort(byPosition);
  const noPos = source.interfaces.filter((i) => i.kind === 'physical' && !i.position);
  for (const p of noPos) warnings.push(`Source port ${p.name} has no physical position; not mapped.`);
  const stackLinks = source.interfaces.filter((i) => i.kind === 'physical' && i.stackLink);
  for (const p of stackLinks) warnings.push(`${p.name} (${p.description || 'stack link'}) is a stack-interconnect port; not migrated — use the target's own stacking ports/cables.`);

  const assign = new Map();
  const unmapped = [];
  for (const uplink of [false, true]) {
    let srcGroup = srcPhys.filter((p) => !!p.uplink === uplink);
    // Uplink slots are scarce: configured uplinks claim them before blank ones
    // (e.g. unused QSFP breakout lanes), keeping source order within each set.
    if (uplink) {
      const used = (p) => !!(p.description || p.lag || p.mode === 'trunk' || p.mode === 'routed' || (p.accessVlan ?? 1) !== 1);
      srcGroup = [...srcGroup.filter(used), ...srcGroup.filter((p) => !used(p))];
    }
    const tgtGroup = slots.filter((s) => s.uplink === uplink);
    srcGroup.forEach((p, i) => {
      if (i < tgtGroup.length) assign.set(tgtGroup[i].name, p);
      else unmapped.push(p);
    });
  }
  // Overflow uplinks into spare access ports (and vice versa) before giving up.
  const free = slots.filter((s) => !assign.has(s.name));
  for (const p of [...unmapped]) {
    const slot = free.shift();
    if (!slot) break;
    assign.set(slot.name, p);
    unmapped.splice(unmapped.indexOf(p), 1);
    warnings.push(`${p.name} (${p.uplink ? 'uplink' : 'access'}) placed on ${slot.name} (${slot.uplink ? 'uplink' : 'access'} slot) — review.`);
  }
  const unmappedConfigured = unmapped.filter((p) => p.description || p.mode !== 'unknown');
  if (unmappedConfigured.length) {
    const names = unmappedConfigured.slice(0, 5).map((p) => p.name).join(', ');
    const more = unmappedConfigured.length > 5 ? `, and ${unmappedConfigured.length - 5} more` : '';
    warnings.push(`No target port left for ${unmappedConfigured.length} configured source port(s) (${names}${more}). Add a stack member or pick a larger model.`);
  }

  const physical = slots.map((slot) => (assign.has(slot.name) ? carryOver(assign.get(slot.name), slot) : blankPort(slot)));
  if (!physical.some((p) => p.sourceName != null)) {
    warnings.push('This target has no source ports mapped to it; every port will ship administratively shut down.');
  }

  // FortiLink VLAN interfaces are the FortiGate's gateway IPs, not switch SVIs.
  const isFgtGateway = (i) => i.kind === 'svi' && (i.extra || []).some((x) => x.startsWith('fortigate-gateway'));
  const gateways = source.interfaces.filter(isFgtGateway);
  if (gateways.length) {
    warnings.push(`${gateways.length} VLAN interface(s) are FortiGate gateway IPs (${gateways.map((g) => g.ipAddress).filter(Boolean).join(', ')}); not copied to the switch. Add a management SVI if needed.`);
  }

  const logical = source.interfaces
    .filter((i) => i.kind !== 'physical' && !isFgtGateway(i))
    .map((i) => {
      const c = JSON.parse(JSON.stringify(i));
      if (c.kind === 'lag') { c.lag = c.lag || digits(c.name); c.name = c.lag; }
      if (c.kind === 'svi') { c.accessVlan = c.accessVlan ?? Number(digits(c.name)); c.name = String(c.accessVlan); }
      c.sourceName = i.name;
      return c;
    });

  const target = JSON.parse(JSON.stringify(source));
  Object.assign(target, {
    vendor: model.vendor, os: model.os, model: model.label, stackMembers: Math.min(members, model.maxMembers),
    interfaces: [...physical, ...logical], unparsed: [],
  });
  remapLagIds(target.interfaces);

  withReferencedVlans(target);
  return { target, warnings, unmappedSource: unmapped.map((p) => p.name) };
}

module.exports = { mapConfig, byPosition, digits, carryOver, blankPort, remapLagIds };
