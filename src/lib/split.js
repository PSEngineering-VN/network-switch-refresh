'use strict';
// Best-effort split of one pasted blob into several switch configs, for the
// case where someone pastes multiple "show run"-style dumps concatenated
// instead of adding a source card per switch. Heuristic, not a parser: never
// silently drops anything (falls back to returning the whole text as one
// chunk when it isn't confident), and the user still reviews/edits the
// resulting source cards before analyzing each one.

// Strong, low-risk signal: an explicit separator line the user (or whatever
// exported the dump) put between devices — dashes/equals/hashes/asterisks
// repeated, a form-feed, or Cisco's "show tech" banner.
const HARD_SEPARATOR = /^(?:[-=*#]{3,}|\x0c|Building configuration\.\.\.)\s*$/;

// One hostname-setting line per vendor this app supports. Matched anywhere
// (configs are often indented under a "config system global" / "edit" block),
// so this can occasionally mis-fire on an unrelated indented line that happens
// to start with one of these keywords — low-probability, and the result is
// always shown to the user to fix, never applied silently.
const HOSTNAME_RE = /^\s*(?:hostname|sysname|set\s+system\s+host-name|set\s+hostname)\s+"?([^"\s]+)"?/gim;

function splitOnHardSeparators(text) {
  const lines = text.split('\n');
  const blocks = [[]];
  for (const line of lines) {
    if (HARD_SEPARATOR.test(line)) blocks.push([]);
    else blocks[blocks.length - 1].push(line);
  }
  return blocks.map((b) => b.join('\n').trim()).filter(Boolean);
}

function splitOnHostnameLines(text) {
  const lines = text.split('\n');
  // Byte offset -> line index, so regex match positions map onto line boundaries.
  const offsets = [];
  let pos = 0;
  for (const l of lines) { offsets.push(pos); pos += l.length + 1; }
  const lineOf = (charIdx) => {
    let lo = 0, hi = offsets.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (offsets[mid] <= charIdx) lo = mid; else hi = mid - 1; }
    return lo;
  };

  const matches = [...text.matchAll(HOSTNAME_RE)];
  if (matches.length < 2) return null;

  const starts = matches.map((m) => lineOf(m.index));
  const names = matches.map((m) => m[1]);
  const chunks = [];
  for (let i = 0; i < starts.length; i++) {
    const from = i === 0 ? 0 : starts[i]; // preamble before the first hostname line stays with chunk 1
    const to = i + 1 < starts.length ? starts[i + 1] : lines.length;
    const body = lines.slice(from, to).join('\n').trim();
    if (body) chunks.push({ name: names[i], text: body });
  }
  return chunks.length >= 2 ? chunks : null;
}

/**
 * @returns {{name: string|null, text: string}[]} One entry if nothing looks
 * like more than one switch; several if it does. `name` is the detected
 * hostname, or null when none was found for that chunk (caller picks a
 * fallback label).
 */
function splitConfigs(raw) {
  const text = String(raw ?? '');
  if (!text.trim()) return [{ name: null, text }];

  const hard = splitOnHardSeparators(text);
  if (hard.length >= 2) {
    return hard.map((t) => {
      const m = [...t.matchAll(HOSTNAME_RE)][0];
      return { name: m ? m[1] : null, text: t };
    });
  }

  const byHostname = splitOnHostnameLines(text);
  if (byHostname) return byHostname;

  return [{ name: null, text }];
}

module.exports = { splitConfigs };
