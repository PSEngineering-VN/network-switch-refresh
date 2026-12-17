'use strict';
const { detect } = require('./detect');
const cx = require('./parse-aoscx');
const aoss = require('./parse-aoss');
const genCx = require('./generate-aoscx');
const genAoss = require('./generate-aoss');

function parse(text) {
  return detect(text).os === 'aos-s' ? aoss.parse(text) : cx.parse(text);
}

function generate(config, target) {
  return target.model.os === 'aos-s' ? genAoss.generate(config, target) : genCx.generate(config, target);
}

module.exports = { id: 'aruba', label: 'Aruba', detect, parse, generate };
