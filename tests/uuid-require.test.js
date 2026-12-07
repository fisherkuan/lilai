'use strict';

// server/app.js loads uuid with require() for v4 ids. uuid 12+ ships ES modules
// only, so this guards that the installed major still loads from CommonJS.
const test = require('node:test');
const assert = require('node:assert');

test('require("uuid") gives a working v4 from CommonJS', () => {
    const { v4 } = require('uuid');
    assert.strictEqual(typeof v4, 'function');
    const id = v4();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notStrictEqual(id, v4());
});
