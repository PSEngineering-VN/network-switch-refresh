'use strict';
const { detect } = require('./detect');
const { parse } = require('./parse');
const { generate } = require('./generate');

module.exports = { id: 'meraki', label: 'Meraki', detect, parse, generate };
