'use strict';
const { detect } = require('./detect');
const { parse } = require('./parse');
const { generate } = require('./generate');

module.exports = { id: 'comware', label: 'HPE Comware', detect, parse, generate };
