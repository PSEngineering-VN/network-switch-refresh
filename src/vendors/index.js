'use strict';

const VENDOR_IDS = ['cisco', 'fortinet', 'aruba', 'arista', 'juniper', 'meraki', 'dell', 'comware', 'extreme'];

function load(id) {
  return require(`./${id}`);
}

function getVendor(id) {
  if (!VENDOR_IDS.includes(id)) throw new Error(`Unknown vendor: ${id}`);
  return load(id);
}

// Score every vendor's detector and pick the strongest match.
function detect(text) {
  const results = VENDOR_IDS.map((id) => ({ vendor: id, ...load(id).detect(text) }))
    .sort((a, b) => b.score - a.score);
  return { best: results[0].score > 0 ? results[0] : null, all: results };
}

module.exports = { VENDOR_IDS, getVendor, detect };
