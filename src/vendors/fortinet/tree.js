'use strict';
// FortiOS / FortiSwitchOS config text -> nested tree of config/edit blocks.

function tokenize(line) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  let m;
  while ((m = re.exec(line))) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]);
  return out;
}

function parseTree(text) {
  const root = { kind: 'root', name: '', sets: {}, edits: [], configs: [], lines: [] };
  const stack = [root];
  const header = {};
  const stray = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const m = line.match(/^#config-version=(.*)$/);
      if (m) header.configVersion = m[1];
      continue;
    }
    const toks = tokenize(line);
    const kw = toks[0];
    let top = stack[stack.length - 1];
    if (kw === 'config') {
      const c = { kind: 'config', name: toks.slice(1).join(' '), sets: {}, edits: [], configs: [], lines: [] };
      top.configs.push(c);
      stack.push(c);
    } else if (kw === 'edit') {
      while (top.kind === 'edit') { stack.pop(); top = stack[stack.length - 1]; }
      if (top.kind !== 'config') { stray.push(line); continue; }
      const e = { kind: 'edit', id: toks.slice(1).join(' '), sets: {}, configs: [], lines: [] };
      top.edits.push(e);
      stack.push(e);
    } else if (kw === 'next') {
      if (top.kind === 'edit') stack.pop();
    } else if (kw === 'end') {
      while (top.kind === 'edit') { stack.pop(); top = stack[stack.length - 1]; }
      if (top.kind === 'config') stack.pop();
    } else if (kw === 'set' && toks.length >= 2) {
      top.sets[toks[1]] = toks.slice(2);
    } else if (top.kind === 'root') {
      stray.push(line);
    } else {
      top.lines.push(line);
    }
  }
  return { root, header, stray };
}

const find = (node, name) => (node ? node.configs.find((c) => c.name === name) : undefined);
const val = (node, key) => (node && node.sets[key] ? node.sets[key].join(' ') : undefined);
const vals = (node, key) => (node && node.sets[key] ? node.sets[key] : []);

module.exports = { tokenize, parseTree, find, val, vals };
