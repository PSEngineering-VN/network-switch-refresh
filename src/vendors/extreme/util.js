'use strict';

// ---- EXOS port lists: "1-24,49,50" or stacked "1:1-24,2:1-24" ----
function expandExosPorts(list) {
  const out = [];
  for (const part of String(list).split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(?:(\d+):)?(\d+)(?:-(?:(\d+):)?(\d+))?$/);
    if (!m) continue;
    const member = m[1] ? +m[1] : null;
    const a = +m[2];
    const b = m[4] !== undefined ? +m[4] : a;
    for (let p = a; p <= b; p++) out.push(member != null ? `${member}:${p}` : `${p}`);
  }
  return out;
}

function exosPortPosition(name) {
  const m = String(name).match(/^(?:(\d+):)?(\d+)$/);
  if (!m) return null;
  return { member: m[1] ? +m[1] : 1, module: 0, port: +m[2] };
}

function sortExosPorts(names) {
  return [...names].sort((a, b) => {
    const pa = exosPortPosition(a), pb = exosPortPosition(b);
    return pa.member - pb.member || pa.port - pb.port;
  });
}

// ["1","2","3","5"] -> "1-3,5"; stacked-aware (keeps member prefix contiguous).
function compressExosPorts(names) {
  const sorted = sortExosPorts([...new Set(names)]);
  const parts = [];
  for (let i = 0; i < sorted.length; i++) {
    const p = exosPortPosition(sorted[i]);
    let j = i;
    while (j + 1 < sorted.length) {
      const n = exosPortPosition(sorted[j + 1]);
      if (n.member !== p.member || n.port !== exosPortPosition(sorted[j]).port + 1) break;
      j++;
    }
    if (j > i) {
      const first = p.member === 1 && !/:/.test(sorted[i]) ? `${p.port}` : sorted[i];
      parts.push(`${first}-${exosPortPosition(sorted[j]).port}`);
    } else parts.push(sorted[i]);
    i = j;
  }
  return parts.join(',');
}

// ---- VOSS port lists: "1/1-1/24" or "1/1-24" (same-slot shorthand) ----
function expandVossPorts(list) {
  const out = [];
  for (const part of String(list).split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)\/(\d+)(?:-(?:(\d+)\/)?(\d+))?$/);
    if (!m) continue;
    const slot = +m[1];
    const a = +m[2];
    const b = m[4] !== undefined ? +m[4] : a;
    for (let p = a; p <= b; p++) out.push(`${slot}/${p}`);
  }
  return out;
}

function vossPortPosition(name) {
  const m = String(name).match(/^(\d+)\/(\d+)$/);
  if (!m) return null;
  return { member: 1, module: +m[1], port: +m[2] };
}

function sortVossPorts(names) {
  return [...names].sort((a, b) => {
    const pa = vossPortPosition(a), pb = vossPortPosition(b);
    return pa.module - pb.module || pa.port - pb.port;
  });
}

function compressVossPorts(names) {
  const sorted = sortVossPorts([...new Set(names)]);
  const parts = [];
  for (let i = 0; i < sorted.length; i++) {
    const p = vossPortPosition(sorted[i]);
    let j = i;
    while (j + 1 < sorted.length) {
      const n = vossPortPosition(sorted[j + 1]);
      if (n.module !== p.module || n.port !== vossPortPosition(sorted[j]).port + 1) break;
      j++;
    }
    parts.push(j > i ? `${sorted[i]}-${vossPortPosition(sorted[j]).port}` : sorted[i]);
    i = j;
  }
  return parts.join(',');
}

module.exports = {
  expandExosPorts, exosPortPosition, sortExosPorts, compressExosPorts,
  expandVossPorts, vossPortPosition, sortVossPorts, compressVossPorts,
};
