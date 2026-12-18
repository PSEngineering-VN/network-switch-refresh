'use strict';
const { emptyConfig, emptyInterface } = require('../../model');
const { classify } = require('./names');

// Mist switch template / device JSON. Schema is reconstructed from Mist API
// docs knowledge, not from a live export, so confidence varies by field:
//   HIGH confidence: port_config (port-range keys -> usage name), port_usages
//     (mode/port_network/networks/all_networks/voip_network/stp_edge/
//     poe_disabled/speed/description), networks (name -> vlan_id).
//   MEDIUM confidence: dhcp_snooping {enabled, networks}, ntp_servers,
//     dns_servers, additional_config_cmds (free-text CLI pushed verbatim).
//   LOW / GUESSED: aggregated port membership ("aggregated": "ae0" on a
//     port_config entry) and per-ae "ae_idx"/"lacp" fields - Mist's actual
//     JSON key names for LACP mode on a template are not verified here.

// "ge-0/0/0-23" -> ['ge-0/0/0', ..., 'ge-0/0/23']; "ae0" -> ['ae0']
function expandRangeKey(key) {
  const m = key.match(/^(.+\/)(\d+)-(\d+)$/);
  if (!m) return [key];
  const [, prefix, lo, hi] = m;
  const out = [];
  for (let p = +lo; p <= +hi; p++) out.push(`${prefix}${p}`);
  return out;
}

function parseMist(text) {
  const data = JSON.parse(String(text));
  const obj = Array.isArray(data) ? data[0] : data;
  const cfg = emptyConfig('juniper', 'mist-json');
  cfg.hostname = obj.name || obj.hostname || null;

  const networks = obj.networks || {};
  const vlanIdByName = new Map(Object.entries(networks).map(([name, n]) => [name, n.vlan_id ?? n.vlanId]));
  cfg.vlans = [...vlanIdByName.entries()]
    .filter(([, id]) => id != null)
    .map(([name, id]) => ({ id, name }))
    .sort((a, b) => a.id - b.id);

  const usages = obj.port_usages || {};
  const portConfig = obj.port_config || {};

  for (const [key, entry] of Object.entries(portConfig)) {
    const usage = usages[entry.usage] || {};
    for (const name of expandRangeKey(key)) {
      const c = classify(name);
      const iface = emptyInterface(c.name, c.kind);
      if (c.kind === 'physical') { iface.position = c.position; iface.uplink = c.uplink; }

      iface.description = entry.description || usage.description || '';
      if (usage.speed) iface.speed = String(usage.speed);
      if (usage.poe_disabled) iface.poe = false;
      if (usage.stp_edge) iface.edgePort = true;
      if (entry.disabled) iface.enabled = false;

      if (entry.aggregated) {
        // Guessed shape: a member port points at its LAG by name, e.g. "ae0".
        const m = String(entry.aggregated).match(/^ae(\d+)$/);
        if (m) { iface.lag = m[1]; iface.lagMode = 'active'; }
      }

      if (c.kind === 'lag') {
        iface.lag = c.name;
        iface.lagMode = (entry.lacp === 'passive' || usage.lacp === 'passive') ? 'passive' : 'active';
      }

      if (usage.mode === 'trunk') {
        iface.mode = 'trunk';
        if (usage.all_networks) iface.allowedVlans = 'all';
        else if (Array.isArray(usage.networks)) {
          iface.allowedVlans = usage.networks.map((n) => vlanIdByName.get(n)).filter((v) => v != null);
        } else iface.allowedVlans = 'all';
        if (usage.voip_network) iface.voiceVlan = vlanIdByName.get(usage.voip_network) ?? null;
      } else if (usage.mode === 'access') {
        iface.mode = 'access';
        iface.accessVlan = usage.port_network ? (vlanIdByName.get(usage.port_network) ?? null) : 1;
        if (usage.voip_network) iface.voiceVlan = vlanIdByName.get(usage.voip_network) ?? null;
      } else {
        iface.mode = 'unknown';
      }

      cfg.interfaces.push(iface);
    }
  }

  const dhcp = obj.dhcp_snooping || {};
  if (dhcp.enabled) {
    cfg.global.dhcpSnooping.enabled = true;
    cfg.global.dhcpSnooping.vlans = (dhcp.networks || []).map((n) => vlanIdByName.get(n)).filter((v) => v != null);
  }

  cfg.global.ntp = obj.ntp_servers || [];
  cfg.global.dns = obj.dns_servers || [];

  for (const cmd of obj.additional_config_cmds || []) {
    const m = String(cmd).match(/syslog host (\S+)/);
    if (m) cfg.global.syslog.push(m[1]);
    cfg.unparsed.push(cmd);
  }

  return cfg;
}

module.exports = { parseMist };
