'use strict';

// Converts a Junos hierarchical "show configuration" (brace) capture into
// "set ..." lines, so the rest of the parser only has to understand one
// grammar. Assumes one brace per line, which is how `show configuration`
// and `show configuration | display set` output format Junos config.
function braceToSet(text) {
  const stack = [];
  const out = [];
  for (let raw of String(text || '').replace(/\r/g, '').split('\n')) {
    let line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('/*')) continue;
    line = line.replace(/^inactive:\s*/, '');
    if (line === '}') { stack.pop(); continue; }
    if (line.endsWith('{')) { stack.push(line.slice(0, -1).trim()); continue; }
    if (line.endsWith(';')) {
      const stmt = line.slice(0, -1).trim();
      out.push(['set', ...stack, stmt].filter(Boolean).join(' '));
      continue;
    }
    // Lines that are neither a block open/close nor a terminated statement
    // (stray prompt/show-output noise) are dropped here; set-format lines
    // never reach braceToSet since they contain no braces.
  }
  return out.join('\n');
}

module.exports = { braceToSet };
