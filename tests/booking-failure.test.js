/*
 * The words a failed booking leaves behind. The pages are mocked after Plone's own markup:
 * no rejection by the live form has been captured, and none is ever provoked by a test.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { readRejection, rejectionCause, attemptCause, failureLabel, scrub } = require('../server/booking-failure');
const { FormChangedError } = require('../server/booking-form');

const FIXTURE = fs.readFileSync(path.join(__dirname, 'form.fixture.html'), 'utf8');

/** The real form, sent back with an error under one field, as Plone renders it. */
function rejected(field, error) {
    const input = new RegExp(`(<input[^>]*name="form\\.widgets\\.${field}"[^>]*>)`);
    assert.match(FIXTURE, input);
    return `<div class="portalMessage error"><strong>Error</strong> There were some errors.</div>${
        FIXTURE.replace(input, `${error}$1`)}`;
}

test('a rejected field is named by its label, with what the site said', () => {
    for (const error of [
        '<div class="invalid-feedback"><div class="error">Required input is missing.</div></div>',
        '<div class="fieldErrorBox">Required input is missing.</div>'
    ]) {
        assert.deepEqual(readRejection(rejected('person_id', error)),
            [{ field: 'Person ID (online tool)', message: 'Required input is missing.' }]);
    }
    assert.equal(rejectionCause(200, rejected('person_id', '<div class="error">Not a &quot;number&quot;.</div>')),
        'Site rejected the form. Person ID (online tool): Not a "number".');
});

test('a message about the whole form is used when no field says anything', () => {
    assert.equal(rejectionCause(200, `<div class="alert alert-danger">Reservaties zijn gesloten.</div>${FIXTURE}`),
        'Site rejected the form. Reservaties zijn gesloten.');
});

test('the untouched form holds no error, so it gives no reason', () => {
    assert.deepEqual(readRejection(FIXTURE), []);
    assert.equal(rejectionCause(200, FIXTURE), 'Site rejected the form, no reason given (HTTP 200)');
    assert.equal(rejectionCause(200, ''), 'Site rejected the form, no reason given (HTTP 200)');
});

test('an error page is the site failing, not refusing', () => {
    assert.equal(rejectionCause(503, '<h1>Onderhoud</h1>'), 'Site answered HTTP 503');
});

test('an attempt that stopped before the POST says what stopped it', () => {
    assert.equal(attemptCause(new FormChangedError('New form controls require review: x')),
        'KU Leuven’s form changed: New form controls require review: x');
    assert.equal(attemptCause(Object.assign(new Error('aborted'), { name: 'AbortError' })), 'Site did not answer in time');
    assert.equal(attemptCause(new Error('bad date')), 'Could not send: bad date');
});

test('the board gets a short label, and an old row says it has no cause', () => {
    assert.equal(failureLabel(null), 'No cause recorded');
    assert.equal(failureLabel('Sport card ID missing'), 'Sport card ID missing');
    assert.equal(failureLabel('Site answered HTTP 503'), 'Site answered HTTP 503');
    assert.equal(failureLabel('Site rejected the form. Person ID: wrong'), 'Site rejected the form');
    assert.equal(failureLabel('Site rejected the form, no reason given (HTTP 200)'), 'Site rejected the form, no reason given');
    assert.equal(failureLabel('KU Leuven’s form changed: New form controls'), 'KU Leuven’s form changed');
});

test('the person’s details are taken out of whatever the site quotes back', () => {
    const entry = { sport_card_id: '123456', email: 'yuki@example.com', phone: '0470123456' };
    assert.equal(scrub('123456 / yuki@example.com is not known', entry), '••• / ••• is not known');
    assert.equal(scrub('nothing to hide', {}), 'nothing to hide');
});
