'use strict';
// FortiSwitch model codes, as seen in "#config-version=<code>-..." headers and
// serial-number prefixes (e.g. "S148FPTF22000001" -> S148FP).

const KNOWN = {
  FS1E24: 'FS-124E', FS1E48: 'FS-148E', FS1E4P: 'FS-124E-POE', FS1E4F: 'FS-124E-FPOE',
  FS1E8P: 'FS-148E-POE', FS108E: 'FS-108E', FS108F: 'FS-108F',
  S108EP: 'FS-108E-POE', S108EF: 'FS-108E-FPOE', S108FP: 'FS-108F-POE', S108FF: 'FS-108F-FPOE',
  S124EP: 'FS-124E-POE', S124EF: 'FS-124E-FPOE', S124FP: 'FS-124F-FPOE', S124FN: 'FS-124F',
  S148EP: 'FS-148E-POE', S148FP: 'FS-148F-FPOE', S148FN: 'FS-148F', S148FF: 'FS-148F-FPOE',
  S224EP: 'FS-224E-POE', S224EF: 'FS-224E-FPOE', S248EP: 'FS-248E-POE', S248EF: 'FS-248E-FPOE',
  S424EP: 'FS-424E-POE', S424EF: 'FS-424E-FPOE', S424EN: 'FS-424E', S448EP: 'FS-448E-POE',
  S448EF: 'FS-448E-FPOE', S448EN: 'FS-448E', S524DN: 'FS-524D', S548DN: 'FS-548D',
  S124F0: 'FS-124F', S148F0: 'FS-148F',
};

// Returns { model, access, uplinks } or null. access = front-panel port count, uplinks = SFP+ count after them.
function lookupModel(code) {
  if (!code) return null;
  const c = String(code).toUpperCase();
  let model = KNOWN[c.slice(0, 6)];
  if (!model) {
    // Generic decode: S<series><ports><gen><poe>, e.g. S248EF, or FS<series><gen><ports>, e.g. FS1E48.
    let m = c.match(/^S(\d)(\d{2})([A-Z])([PFN])?/);
    if (m) model = `FS-${m[1]}${m[2]}${m[3]}${m[4] === 'P' ? '-POE' : m[4] === 'F' ? '-FPOE' : ''}`;
    else if ((m = c.match(/^FS(\d)([A-Z])(\d{2})/))) model = `FS-${m[1]}${m[3]}${m[2]}`;
  }
  if (!model) return null;
  const ports = +(model.match(/^FS-\d(\d{2})/) || [])[1];
  if (!ports) return { model, access: null, uplinks: null };
  return { model, access: ports, uplinks: ports <= 8 ? 2 : 4 };
}

module.exports = { lookupModel };
