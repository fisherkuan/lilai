const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/app.json');
const { createPlacesSchema } = require('../server/places');

test('config lists GDN spiegelzaal 1 once, right before spiegelzaal 2, with the same fields', () => {
    const names = config.places.map(p => p.name);
    assert.equal(names.filter(n => n === 'GDN spiegelzaal 1').length, 1);
    const at = names.indexOf('GDN spiegelzaal 1');
    assert.equal(names[at + 1], 'GDN spiegelzaal 2');
    assert.deepEqual(Object.keys(config.places[at]), Object.keys(config.places[at + 1]));
});

test('a fresh database is seeded with GDN spiegelzaal 1 in config order', async () => {
    const inserted = [];
    const client = {
        query: async (sql, params) => {
            if (sql.includes('to_regclass')) return { rows: [{ t: null }] };
            if (sql.startsWith('INSERT')) inserted.push(params[0]);
            return { rows: [] };
        },
    };
    await createPlacesSchema(client, config.places);
    const at = inserted.indexOf('GDN spiegelzaal 1');
    assert.notEqual(at, -1);
    assert.equal(inserted[at + 1], 'GDN spiegelzaal 2');
});
