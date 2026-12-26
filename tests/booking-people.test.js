/* The person editor and a booking's own page in a DOM, with the server faked. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', file), 'utf8');
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

/** `answer(url, init)` returns the JSON the server would send; a throw is a dead network. */
function page(answer, { url = 'http://localhost/admin/bookings', scripts = ['booking-people.js'] } = {}) {
    const { window } = new JSDOM('<!doctype html><body><span id="bd-ref"></span><section id="bd-main"></section></body>',
        { url, runScripts: 'outside-only', pretendToBeVisual: true });
    window.calls = [];
    window.fetch = async (target, init = {}) => {
        window.calls.push({ target, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
        const data = answer(target, init);
        return { ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => data };
    };
    window.eval(read('booking-shared.js'));
    for (const script of scripts) window.eval(read(script));
    return window;
}

const YUKI = { id: 'p1', name: 'Chen Yuki', emailMasked: 'y•••@example.com', phoneMasked: '•••3456', sportCardMasked: null };
const FULL = { id: 'p1', name: 'Chen Yuki', email: 'yuki@example.com', phone: '0470123456', sportCardId: '' };

test('a person whose details cannot be read shows an error, never empty fields', async () => {
    let up = false;
    const window = page(() => (up ? { success: true, profile: FULL } : { success: false, message: 'Internal server error' }));
    window.bookingPeople.openEditor(YUKI);
    await tick();
    const { document } = window;
    assert.match(document.querySelector('.bs-body').textContent, /Could not load Chen Yuki/);
    assert.equal(document.querySelectorAll('.bs-body input').length, 0);
    assert.equal(document.querySelector('.bs-next').disabled, true);

    up = true;
    document.querySelector('.bs-body button').click();
    await tick();
    assert.equal(document.querySelector('input[type="email"]').value, 'yuki@example.com');
    assert.equal(document.querySelector('.bs-next').disabled, false);
});

test('a missing or malformed ID is said under its field and not sent; a good one is', async () => {
    const window = page((url, init) => (init.method === 'PUT' ? { success: true, profile: FULL }
        : url.endsWith('/p1') ? { success: true, profile: FULL } : { success: true, profiles: [YUKI] }));
    const saved = window.bookingPeople.openEditor(YUKI);
    await tick();
    const { document } = window;
    const input = document.getElementById('bp-sport-card');
    const error = document.getElementById('bp-sport-card-error');
    const save = document.querySelector('.bs-next');

    save.click();
    assert.equal(error.textContent, 'Sport card ID missing');
    input.value = '12ab';
    save.click();
    assert.match(error.textContent, /6-digit/);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(window.calls.some((call) => call.method === 'PUT'), false);

    input.value = ' 123456 ';
    save.click();
    await saved;
    assert.equal(window.calls.find((call) => call.method === 'PUT').body.sportCardId, '123456');
});

const BOOKING = {
    id: 'b1', sport: 'Basketball', startPreferred: '2027-01-08T17:00:00Z', startAlternative: '2027-01-08T19:00:00Z',
    durationHours: 2, players: 12, indoorOutdoor: 'Indoor', facility: '', name: 'Chen Yuki', queuedAt: '2026-12-01T10:00:00Z',
    opensAt: '2026-12-24T23:00:00Z', submittedAt: null, failureCause: null
};

async function detail(booking, answer = () => ({ success: true })) {
    const window = page((url, init) => (init.method === 'PUT' ? answer(init) : { success: true, booking: { ...BOOKING, ...booking } }),
        { url: 'http://localhost/admin/bookings/b1', scripts: ['booking-detail.js'] });
    await tick();
    return window;
}

test('the detail page shows the whole cause, and never says nothing broke', async () => {
    for (const [booking, cause] of [
        [{ status: 'missed', failureCause: 'KU Leuven’s form changed: New form controls require review: x' }, /require review: x/],
        [{ status: 'missed', failureCause: 'Window passed' }, /Window passed/],
        [{ status: 'missed' }, /No cause recorded/],
        [{ status: 'failed', failureCause: 'Site answered HTTP 503' }, /HTTP 503/],
        [{ status: 'failed' }, /No cause recorded/],
        [{ status: 'failed', failureCause: 'Sport card ID missing' }, /Sport card ID missing/]
    ]) {
        const { document } = await detail(booking);
        assert.match(document.querySelector('.bd-cause').textContent, cause);
        assert.doesNotMatch(document.body.textContent, /Nothing broke/);
        assert.match(document.body.textContent, /What we would have sent/);
    }
});

test('a waiting booking without an ID takes one on its own page', async () => {
    const window = await detail({ status: 'queued', sportCardMissing: true, opensAt: '2099-01-01T00:00:00Z' });
    const { document } = window;
    assert.equal(document.querySelector('.bd-cause').textContent, 'Sport card ID missing');
    document.getElementById('bd-sport-card').value = '123456';
    document.querySelector('form.bd-card').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await tick();
    const put = window.calls.find((call) => call.method === 'PUT');
    assert.equal(put.target, '/api/bookings/b1/sport-card-id');
    assert.deepEqual(put.body, { sportCardId: '123456' });
});
