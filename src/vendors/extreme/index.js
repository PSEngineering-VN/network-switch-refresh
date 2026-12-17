'use strict';
const { detect } = require('./detect');
const exos = require('./parse-exos');
const voss = require('./parse-voss');
const genExos = require('./generate-exos');
const genVoss = require('./generate-voss');

function parse(text) {
  return detect(text).os === 'voss' ? voss.parse(text) : exos.parse(text);
}

function generate(config, target) {
  return target.model.os === 'voss' ? genVoss.generate(config, target) : genExos.generate(config, target);
}

module.exports = { id: 'extreme', label: 'Extreme', detect, parse, generate };
