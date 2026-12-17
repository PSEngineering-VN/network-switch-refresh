'use strict';

// AOS-S product codes (as seen in the "; <code> Configuration Editor" header and `module N type`).
const AOSS_MODELS = {
  J9772A: '2530-48G-PoE+', J9773A: '2530-24G-PoE+', J9775A: '2530-48G', J9776A: '2530-24G',
  J9778A: '2530-48-PoE+', J9779A: '2530-24-PoE+', J9781A: '2530-48', J9782A: '2530-24',
  J9853A: '2530-48G-PoE+-2SFP+', J9854A: '2530-24G-PoE+-2SFP+', J9855A: '2530-48G-2SFP+', J9856A: '2530-24G-2SFP+',
  JL354A: '2540-24G-4SFP+', JL355A: '2540-48G-4SFP+', JL356A: '2540-24G-PoE+-4SFP+', JL357A: '2540-48G-PoE+-4SFP+',
  J9726A: '2920-24G', J9727A: '2920-24G-PoE+', J9728A: '2920-48G', J9729A: '2920-48G-PoE+', J9836A: '2920-48G-PoE+ 740W',
  JL253A: '2930F-24G-4SFP+', JL254A: '2930F-48G-4SFP+', JL255A: '2930F-24G-PoE+-4SFP+', JL256A: '2930F-48G-PoE+-4SFP+',
  JL258A: '2930F-8G-PoE+-2SFP+', JL259A: '2930F-24G-4SFP', JL260A: '2930F-48G-4SFP', JL261A: '2930F-24G-PoE+-4SFP',
  JL262A: '2930F-48G-PoE+-4SFP', JL263A: '2930F-24G-PoE+-4SFP-TAA', JL557A: '2930F-48G-PoE+-4SFP 740W',
  JL558A: '2930F-48G-PoE+-4SFP+ 740W', JL559A: '2930F-48G-PoE+-4SFP+ 740W TAA',
  JL319A: '2930M-24G', JL320A: '2930M-24G-PoE+', JL321A: '2930M-48G', JL322A: '2930M-48G-PoE+', JL323A: '2930M-40G-8SR-PoE+',
  JL071A: '3810M-24G', JL072A: '3810M-48G', JL073A: '3810M-24G-PoE+', JL074A: '3810M-48G-PoE+',
  JL075A: '3810M-16SFP+', JL076A: '3810M-40G-8SR-PoE+',
  J9850A: '5406R zl2', J9851A: '5412R zl2', J9821A: '5406R zl2', J9822A: '5412R zl2',
};

// AOS-CX product numbers (`vsf member N / type jl661a`, `module 1/1 product-number jl661a`).
const CX_MODELS = {
  JL658A: '6300M 24SFP+', JL659A: '6300M 48SR5 PoE', JL660A: '6300M 24SR5 PoE', JL661A: '6300M 48G PoE',
  JL662A: '6300M 24G PoE', JL663A: '6300M 48G', JL664A: '6300M 24G', JL665A: '6300F 48G PoE', JL666A: '6300F 24G PoE',
  JL667A: '6300F 48G', JL668A: '6300F 24G', JL724A: '6200F 24G', JL725A: '6200F 24G PoE', JL726A: '6200F 48G',
  JL727A: '6200F 48G PoE', JL728A: '6200F 48G PoE 740W', JL675A: '6100 48G PoE', JL676A: '6100 48G',
  JL677A: '6100 24G PoE', JL678A: '6100 24G', JL679A: '6100 12G PoE',
  JL479A: '8320 48SFP+', JL579A: '8320 32QSFP+', JL581A: '8320 48T', JL624A: '8325 48Y8C', JL626A: '8325 32C',
  JL700A: '8360-32Y4C', JL701A: '8360-32Y4C', JL702A: '8360-16Y2C', JL706A: '8360-48Y6C', JL710A: '8360-24XF2C',
  R8N85A: '6000 48G PoE', R8N86A: '6000 24G PoE', R8N87A: '6000 48G', R8N88A: '6000 24G',
};

// Front-panel port count from a model string: "2930F-48G-PoE+" -> 48, "6300M 24G PoE" -> 24.
function baseCount(model) {
  if (!model) return null;
  const m = model.match(/[- ](\d+)(?:G|SFP|SR|T|Y|XF|-)/);
  return m ? +m[1] : null;
}

// AOS-S port token: "5", "A1", "1/5", "1/A1", "Trk1".
const PORT_RE = /^(?:(\d+)\/)?([A-Za-z])?(\d+)$/;

function normPort(tok) {
  const t = tok.trim();
  const trk = t.match(/^trk(\d+)$/i);
  if (trk) return `Trk${trk[1]}`;
  const m = t.match(PORT_RE);
  if (!m) return null;
  return `${m[1] ? m[1] + '/' : ''}${m[2] ? m[2].toUpperCase() : ''}${m[3]}`;
}

// "1-24,A1-A4,1/1-1/12,Trk1" -> ["1",...,"24","A1",...,"Trk1"]
function expandPorts(list) {
  const out = [];
  for (const part of String(list).split(',').map((s) => s.trim()).filter(Boolean)) {
    const [a, b] = part.split('-');
    if (b === undefined) { const n = normPort(a); if (n) out.push(n); continue; }
    if (/^trk/i.test(a) && /^trk/i.test(b)) {
      for (let i = +a.slice(3); i <= +b.slice(3); i++) out.push(`Trk${i}`);
      continue;
    }
    const ta = a.match(PORT_RE), tb = b.match(PORT_RE);
    if (!ta || !tb) continue;
    const pre = `${ta[1] ? ta[1] + '/' : ''}${ta[2] ? ta[2].toUpperCase() : ''}`;
    for (let i = +ta[3]; i <= +tb[3]; i++) out.push(`${pre}${i}`);
  }
  return out;
}

function splitPort(name) {
  const trk = name.match(/^Trk(\d+)$/);
  if (trk) return { pre: 'Trk', num: +trk[1], key: [1e6, 0, +trk[1]] };
  const m = name.match(PORT_RE);
  if (!m) return { pre: name, num: NaN, key: [1e7, 0, 0] };
  return {
    pre: `${m[1] ? m[1] + '/' : ''}${m[2] || ''}`, num: +m[3],
    key: [m[1] ? +m[1] : 0, m[2] ? m[2].charCodeAt(0) : 0, +m[3]],
  };
}

function sortPorts(names) {
  return [...names].sort((x, y) => {
    const a = splitPort(x).key, b = splitPort(y).key;
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  });
}

// ["1","2","3","5","Trk1"] -> "1-3,5,Trk1"
function compressPorts(names) {
  const sorted = sortPorts([...new Set(names)]);
  const parts = [];
  for (let i = 0; i < sorted.length; i++) {
    const { pre, num } = splitPort(sorted[i]);
    let j = i, last = num;
    while (j + 1 < sorted.length) {
      const n = splitPort(sorted[j + 1]);
      if (n.pre !== pre || n.num !== last + 1) break;
      last = n.num; j++;
    }
    parts.push(j > i ? `${sorted[i]}-${sorted[j]}` : sorted[i]);
    i = j;
  }
  return parts.join(',');
}

function prefixToMask(p) {
  const bits = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
  return [24, 16, 8, 0].map((s) => (bits >>> s) & 255).join('.');
}

module.exports = { AOSS_MODELS, CX_MODELS, baseCount, normPort, expandPorts, sortPorts, compressPorts, prefixToMask, PORT_RE };
