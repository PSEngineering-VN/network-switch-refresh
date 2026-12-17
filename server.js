'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const { publicCatalog, getModel } = require('./src/lib/catalog');
const { mapConfig } = require('./src/lib/mapping');
const { planConversion } = require('./src/lib/plan');
const { splitConfigs } = require('./src/lib/split');
const { buildWorkbook } = require('./src/lib/xlsx');
const vendors = require('./src/vendors');
const { withReferencedVlans } = require('./src/model');

const SAMPLES_DIR = path.join(__dirname, 'samples', 'configs');
const app = express();
app.use(express.json({ limit: '10mb' }));
// no-cache (not no-store): the browser still revalidates with a conditional GET
// and gets a cheap 304 when unchanged, but never silently serves a stale app.js
// against a newer index.html after a redeploy — that mismatch fails silently
// (old script querying IDs a new page doesn't have) rather than erroring loudly.
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

// Baked in by the Dockerfile's gitinfo stage; absent in a local `npm start`.
const readTrimmed = (f) => { try { return fs.readFileSync(path.join(__dirname, f), 'utf8').trim(); } catch { return null; } };
const VERSION = {
  version: require('./package.json').version,
  commit: readTrimmed('COMMIT') || 'dev',
  builtAt: readTrimmed('BUILT_AT'),
};
app.get('/api/version', (_req, res) => res.json(VERSION));

const safeName = (s) => String(s || 'switch').replace(/[^\w.-]+/g, '_');

// Unparsed lines are shown in the UI and exported to the as-built; never let secrets ride along.
const SECRET_RE = /\b(secret|password|passwd|community|key-string|key|passphrase|psksecret|auth-key|priv-key)(\s+(?:\d+\s+)?|\s*"?)(\S+)/gi;
const redact = (line) => line.replace(SECRET_RE, (_m, k, sep) => `${k}${sep}<redacted>`);

app.get('/healthz', (_req, res) => res.send('ok'));

app.get('/api/catalog', (_req, res) => {
  res.json({
    vendors: vendors.VENDOR_IDS.map((id) => ({ id, label: vendors.getVendor(id).label })),
    models: publicCatalog(),
  });
});

app.get('/api/samples', (_req, res) => {
  res.json(fs.readdirSync(SAMPLES_DIR).filter((f) => !f.startsWith('.')).sort());
});

app.get('/api/samples/:name', (req, res) => {
  const name = path.basename(req.params.name);
  const file = path.join(SAMPLES_DIR, name);
  if (!fs.existsSync(file)) return res.status(404).send('Not found');
  res.type('text/plain').send(fs.readFileSync(file, 'utf8'));
});

// Best-effort split of one pasted blob into several switch configs; see src/lib/split.js.
app.post('/api/split', (req, res) => {
  const text = String(req.body.text || '');
  if (!text.trim()) return res.status(400).json({ error: 'Paste a configuration first.' });
  res.json({ chunks: splitConfigs(text) });
});

app.post('/api/parse', (req, res) => {
  const text = String(req.body.text || '');
  if (!text.trim()) return res.status(400).json({ error: 'Paste or upload a configuration first.' });
  const { best, all } = vendors.detect(text);
  const vendorId = req.body.vendor || best?.vendor;
  if (!vendorId) return res.status(422).json({ error: 'Could not identify the vendor. Pick it manually.', candidates: all });
  const config = vendors.getVendor(vendorId).parse(text);
  config.unparsed = config.unparsed.map(redact);
  for (const i of config.interfaces) i.extra = (i.extra || []).map(redact);
  const detection = all.find((d) => d.vendor === vendorId);
  res.json({ detection, candidates: all, config });
});

app.post('/api/map', (req, res) => {
  const { source, targetModel, members } = req.body;
  res.json(mapConfig(source, targetModel, Number(members) || 1));
});

// N->M: several sources, one or more targets. Each source is {name, config};
// each target is {hostname, modelId, members}.
app.post('/api/plan', (req, res) => {
  const { sources, targets } = req.body;
  if (!Array.isArray(sources) || !sources.length) return res.status(400).json({ error: 'At least one source is required.' });
  if (!Array.isArray(targets) || !targets.length) return res.status(400).json({ error: 'At least one target is required.' });
  try {
    res.json(planConversion(sources, targets));
  } catch (err) {
    res.status(422).json({ error: err.message });
  }
});

app.post('/api/generate', (req, res) => {
  const { target, targetModel, members } = req.body;
  const model = getModel(targetModel);
  withReferencedVlans(target); // the grid may have introduced VLANs the source never declared
  const text = vendors.getVendor(model.vendor).generate(target, { model, members: Number(members) || 1 });
  res.json({ text, filename: `${safeName(target.hostname)}_${model.id}.${model.vendor === 'meraki' ? 'csv' : 'txt'}` });
});

app.post('/api/export/xlsx', (req, res, next) => {
  buildWorkbook(req.body).then((buf) => {
    const host = safeName(req.body.source?.hostname);
    res.set('Content-Disposition', `attachment; filename="${host}_as-built.xlsx"`);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(buf));
  }, next);
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) app.listen(PORT, () => console.log(`network-switch-refresh listening on :${PORT}`));

module.exports = app;
