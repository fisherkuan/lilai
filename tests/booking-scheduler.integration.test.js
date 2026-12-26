/*
 * Scheduler behaviour against a real database.
 *
 * The pure timing rules live in booking-scheduler.test.js. What needs a database is the
 * ordering that actually prevents a double booking: the claim is committed before the
 * POST, and nothing is ever retried automatically.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

const { createBookingSchema } = require('../server/booking-schema');
const { validateBooking } = require('../server/booking-validation');
const { bookingSettings, sampleSendAfter } = require('../server/booking-settings');
const { createScheduler } = require('../server/booking-scheduler');
const { parseForm, FormChangedError } = require('../server/booking-form');
const { createProfileSchema, fillSportCardId, saveBookingSportCardId } = require('../server/booking-profiles');

const CONNECTION = process.env.TEST_DATABASE_URL || 'postgresql://localhost/lilai_booking_test';
const FIXTURE = fs.readFileSync(path.join(__dirname, 'form.fixture.html'), 'utf8');
const settings = bookingSettings({});
const quiet = { info() {}, warn() {}, error() {} };

function looksLikeScratch(connectionString) {
    try {
        return /test|scratch|local/i.test(new URL(connectionString).pathname.replace(/^\//, ''));
    } catch (error) {
        return false;
    }
}

let pool;
let reachable = false;

test('connect to the scratch database', async (t) => {
    if (!looksLikeScratch(CONNECTION)) {
        t.skip(`refusing to truncate a database not named as a test one: ${CONNECTION}`);
        return;
    }
    pool = new Pool({ connectionString: CONNECTION, max: 6 });
    try {
        const client = await pool.connect();
        await createBookingSchema(client);
        await createProfileSchema(client, () => `seed-${Math.random()}`);
        client.release();
        reachable = true;
    } catch (error) {
        await pool.end().catch(() => {});
        pool = null;
        t.skip(`no database at ${CONNECTION}: ${error.message}`);
    }
});

function skipUnless(t) {
    if (!reachable) { t.skip('no database'); return true; }
    return false;
}

let counter = 0;

/** Insert one entry with its opening placed relative to now. */
async function seed(client, { opensAtOffsetMs = -1000, status = 'queued', sendAfterOffsetMs = null, playOffsetMs = 7 * 86400000, card = '123456', profileId = null } = {}) {
    const entry = validateBooking({
        sport: 'Badminton', playDate: '2026-12-05', startPreferred: '18:00', startAlternative: '20:00',
        durationHours: 2, players: 12, indoorOutdoor: 'Indoor', validSportsCard: true,
        name: 'Yuki Chen', email: 'yuki@student.kuleuven.be', phone: '+32 470 12 34 56', sportCardId: '123456'
    });
    counter += 1;
    const id = `sched-${counter}`;
    const opensAt = new Date(Date.now() + opensAtOffsetMs);
    const sendAfter = sendAfterOffsetMs === null
        ? new Date(opensAt.getTime())
        : new Date(Date.now() + sendAfterOffsetMs);
    const play = new Date(Date.now() + playOffsetMs);

    await client.query(`
        INSERT INTO booking_queue (id, sport, play_date, start_preferred, start_alternative,
            duration_hours, players, indoor_outdoor, facility, other_facility, language,
            valid_sports_card, name, name_key, email, phone, remarks, queued_by,
            opens_at, send_after, status, sport_card_id, profile_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'','','English',true,$9,$10,$11,$12,'',$9,$13,$14,$15,$16,$17)
    `, [id, entry.sport, entry.playDate, play, new Date(play.getTime() + 7200000),
        entry.durationHours, entry.players, entry.indoorOutdoor, entry.name, entry.nameKey,
        entry.email, entry.phone, opensAt, sendAfter, status, card, profileId]);
    return id;
}

async function statusOf(client, id) {
    const result = await client.query('SELECT status, response_note, failure_cause, submitted_at, sport_card_id FROM booking_queue WHERE id = $1', [id]);
    return result.rows[0];
}

/** A form client that never touches the network. */
function fakeClient({ onSubmit, form = FIXTURE } = {}) {
    const calls = { getForm: 0, submit: 0 };
    const factory = () => ({
        getForm: async () => { calls.getForm += 1; return parseForm(form); },
        submit: async (parsedForm, values) => {
            calls.submit += 1;
            return onSubmit ? onSubmit(parsedForm, values) : { status: 200, outcome: 'sent', html: '' };
        }
    });
    return { factory, calls };
}

async function fresh() {
    const client = await pool.connect();
    await client.query('TRUNCATE booking_queue');
    return client;
}

test('an entry whose window has not opened is left alone', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client, { opensAtOffsetMs: 60 * 60 * 1000 });
        const fake = fakeClient();
        const summary = await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet }).tick();
        assert.equal(summary.due, 0);
        assert.equal(fake.calls.submit, 0);
        assert.equal((await statusOf(client, id)).status, 'queued');
    } finally { client.release(); }
});

test('dry run exercises the claim without sending anything', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client);
        const fake = fakeClient();
        await createScheduler({ pool, settings, live: false, clientFactory: fake.factory, log: quiet }).tick();

        assert.equal(fake.calls.submit, 0, 'a dry run must not POST');
        const row = await statusOf(client, id);
        // `not_sent`, never `unconfirmed`: the board reports `unconfirmed` as "Request
        // sent", and nothing was sent. A dry run must be legible as one from the outside.
        assert.equal(row.status, 'not_sent');
        assert.notEqual(row.status, 'unconfirmed', 'a dry run must not read as a send');
        assert.match(row.response_note, /DRY RUN/);
    } finally { client.release(); }
});

test('the claim is committed BEFORE the request is sent', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client);
        let statusAtSendTime = null;
        const fake = fakeClient({
            onSubmit: async () => {
                // Read through a separate connection: only a committed claim is visible.
                const probe = await pool.connect();
                try {
                    statusAtSendTime = (await probe.query('SELECT status FROM booking_queue WHERE id = $1', [id])).rows[0].status;
                } finally { probe.release(); }
                return { status: 200, outcome: 'sent', html: '' };
            }
        });
        await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet }).tick();

        assert.equal(statusAtSendTime, 'sending',
            'the entry must already be claimed when the POST goes out, or a crash could duplicate it');
        assert.equal((await statusOf(client, id)).status, 'sent');
    } finally { client.release(); }
});

test('a request we could not read becomes unconfirmed and is never retried', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client);
        const fake = fakeClient({ onSubmit: async () => { throw new Error('socket hang up'); } });
        const scheduler = createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet });

        await scheduler.tick();
        assert.equal((await statusOf(client, id)).status, 'unconfirmed');
        assert.equal(fake.calls.submit, 1);

        await scheduler.tick();
        await scheduler.tick();
        assert.equal(fake.calls.submit, 1, 'an uncertain request must never be sent a second time');
    } finally { client.release(); }
});

test('a validation page from EasyForm is a failure, not a receipt', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client);
        const fake = fakeClient({ onSubmit: async () => ({ status: 200, outcome: 'failed', html: '' }) });
        await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet }).tick();
        assert.equal((await statusOf(client, id)).status, 'failed');
    } finally { client.release(); }
});

test('past the grace window an entry is marked missed, not sent late', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client, { opensAtOffsetMs: -(settings.lateSubmissionGraceSeconds + 60) * 1000 });
        const fake = fakeClient();
        const summary = await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet }).tick();
        assert.equal(summary.missed, 1);
        assert.equal(fake.calls.submit, 0);
        assert.equal((await statusOf(client, id)).status, 'missed');
    } finally { client.release(); }
});

test('an entry queued days after its window opened is sent, not marked missed', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client, { opensAtOffsetMs: -3 * 86400000, sendAfterOffsetMs: -1000 });
        const fake = fakeClient();
        const summary = await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet }).tick();
        assert.equal(summary.missed, 0);
        assert.equal(fake.calls.submit, 1);
        assert.equal((await statusOf(client, id)).status, 'sent');
    } finally { client.release(); }
});

test('an entry waits out its own random delay', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client, { opensAtOffsetMs: -1000, sendAfterOffsetMs: 30000 });
        const fake = fakeClient();
        const summary = await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet }).tick();
        assert.equal(summary.due, 1, 'it is due');
        assert.equal(fake.calls.submit, 0, 'but its sampled delay has not elapsed');
        assert.equal((await statusOf(client, id)).status, 'queued');
    } finally { client.release(); }
});

test('requests are paced apart rather than fired together', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        await seed(client);
        await seed(client);
        const fake = fakeClient();
        const summary = await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet }).tick();
        assert.equal(fake.calls.submit, 1, 'only one goes out in this pass');
        assert.equal(summary.paced, 1, 'the other waits for the interval');
    } finally { client.release(); }
});

test('a changed form refuses to submit and does not consume the entry', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client);
        // The security token is gone: buildPayload must refuse before anything is claimed.
        const broken = FIXTURE.replace(/<input[^>]*name="_authenticator"[^>]*>/, '');
        const fake = fakeClient({ form: broken });
        const summary = await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet }).tick();

        assert.equal(fake.calls.submit, 0);
        assert.equal(summary.errors, 1);
        assert.equal((await statusOf(client, id)).status, 'queued',
            'the entry stays queued so it can still go out if the form is fixed in time');
    } finally { client.release(); }
});

test('an interrupted submission is left uncertain on boot, never resent', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        // A row still 'sending' means the process died mid-flight. We cannot know whether
        // KU Leuven received it, and retrying is the one thing that could double-book.
        const id = await seed(client, { status: 'sending' });
        const fake = fakeClient();
        const scheduler = createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet });

        const recovered = await scheduler.recoverInterrupted(client);
        assert.equal(recovered, 1);
        const row = await statusOf(client, id);
        assert.equal(row.status, 'unconfirmed');
        assert.match(row.response_note, /Interrupted/);

        await scheduler.tick();
        assert.equal(fake.calls.submit, 0, 'recovery must never resend');
    } finally { client.release(); }
});

// --- Why it did not go out (FK-1059) -----------------------------------------------------

const NEW_FIELD = FIXTURE.replace('</form>', '<input type="text" name="form.widgets.nieuw" required></form>');
const rejection = (inner) => `<form id="form"><div class="field" data-fieldname="form.widgets.person_id">
    <label class="form-label">Person ID (online tool)</label>${inner}</div></form>`;

/** A log that keeps its lines, to check what does and does not reach it. */
function recorder() {
    const lines = [];
    const keep = (line) => lines.push(line);
    return { lines, info: keep, warn: keep, error: keep };
}

test('a booking without a sport card ID fails at once, before the site is asked anything', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client, { card: null });
        const fake = fakeClient();
        const log = recorder();
        await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log }).tick();

        const row = await statusOf(client, id);
        assert.equal(row.status, 'failed');
        assert.equal(row.failure_cause, 'Sport card ID missing');
        assert.equal(row.submitted_at, null, 'nothing was submitted');
        assert.deepEqual(fake.calls, { getForm: 0, submit: 0 });
        assert.ok(log.lines.some((line) => line.includes(id)));
    } finally { client.release(); }
});

test('the row keeps the last cause through the retries and past the end of its window', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client);
        const sent = [];
        const log = recorder();
        const fake = fakeClient({ form: NEW_FIELD });
        let clock = Date.now();
        const scheduler = createScheduler({
            pool, settings, live: true, clientFactory: fake.factory, log,
            now: () => new Date(clock), broadcast: (message) => sent.push(message)
        });

        await scheduler.tick();
        await scheduler.tick();
        let row = await statusOf(client, id);
        assert.equal(row.status, 'queued', 'it is still retried');
        assert.match(row.failure_cause, /form changed: New form controls require review: form\.widgets\.nieuw/);
        assert.equal(sent.length, 1, 'an unchanged cause is not broadcast again');
        assert.ok(log.lines.filter((line) => /form changed/.test(line)).every((line) => line.includes(id)));

        clock += (settings.lateSubmissionGraceSeconds + 60) * 1000;
        await scheduler.tick();
        row = await statusOf(client, id);
        assert.equal(row.status, 'missed');
        assert.match(row.failure_cause, /form\.widgets\.nieuw/);
        assert.equal(fake.calls.submit, 0);
    } finally { client.release(); }
});

test('"Window passed" is only for a window nobody tried', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client, { opensAtOffsetMs: -(settings.lateSubmissionGraceSeconds + 60) * 1000 });
        await createScheduler({ pool, settings, live: true, clientFactory: fakeClient().factory, log: quiet }).tick();
        assert.equal((await statusOf(client, id)).failure_cause, 'Window passed');
    } finally { client.release(); }
});

test('an unreachable or failing site is named, and the entry still goes out when it is back', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client);
        let answer = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); };
        const fake = fakeClient();
        const factory = () => ({ ...fake.factory(), getForm: async () => answer() });
        const scheduler = createScheduler({ pool, settings, live: true, clientFactory: factory, log: quiet });

        await scheduler.tick();
        assert.equal((await statusOf(client, id)).failure_cause, 'Could not reach the site (ENOTFOUND)');
        answer = () => { throw Object.assign(new Error('Site answered HTTP 503'), { name: 'SiteStatusError' }); };
        await scheduler.tick();
        assert.equal((await statusOf(client, id)).failure_cause, 'Site answered HTTP 503');
        answer = () => parseForm(FIXTURE);
        await scheduler.tick();
        const row = await statusOf(client, id);
        assert.equal(row.status, 'sent');
        assert.equal(row.failure_cause, null, 'a request that went out has no failure');
    } finally { client.release(); }
});

for (const [name, status, html, cause] of [
    ['a rejected field', 200, rejection('<div class="invalid-feedback"><div class="error">Voer een geheel getal in.</div></div>'),
        'Site rejected the form. Person ID (online tool): Voer een geheel getal in.'],
    ['a plain HTTP error', 502, '<h1>Bad gateway</h1>', 'Site answered HTTP 502'],
    ['an answer without a reason', 200, rejection(''), 'Site rejected the form, no reason given (HTTP 200)']
]) {
    test(`${name} leaves its cause on the row`, async (t) => {
        if (skipUnless(t)) return;
        const client = await fresh();
        try {
            const id = await seed(client);
            const fake = fakeClient({ onSubmit: async () => ({ status, outcome: 'failed', html }) });
            await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log: quiet }).tick();
            const row = await statusOf(client, id);
            assert.equal(row.status, 'failed');
            assert.equal(row.failure_cause, cause);
        } finally { client.release(); }
    });
}

test('the sport card ID reaches the form, and never a log line or a cause', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client, { card: '987654' });
        const log = recorder();
        let posted = null;
        const fake = fakeClient({
            onSubmit: async (form, values) => {
                posted = values['form.widgets.person_id'];
                return { status: 200, outcome: 'failed', html: rejection('<div class="error">987654 is unknown.</div>') };
            }
        });
        await createScheduler({ pool, settings, live: true, clientFactory: fake.factory, log }).tick();
        assert.equal(posted, '987654');
        assert.match((await statusOf(client, id)).failure_cause, /••• is unknown/);
        assert.equal(log.lines.join('\n').includes('987654'), false);
    } finally { client.release(); }
});

test('an ID corrected while the form loads is not sent in its old version', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        const id = await seed(client);
        const fake = fakeClient();
        const factory = () => ({
            ...fake.factory(),
            getForm: async () => {
                await pool.query(`UPDATE booking_queue SET sport_card_id = '654321' WHERE id = $1`, [id]);
                return parseForm(FIXTURE);
            }
        });
        const scheduler = createScheduler({ pool, settings, live: true, clientFactory: factory, log: quiet });
        await scheduler.tick();
        assert.equal(fake.calls.submit, 0);
        assert.equal((await statusOf(client, id)).status, 'queued');
        await scheduler.tick();
        assert.equal(fake.calls.submit, 1);
    } finally { client.release(); }
});

test('an ID saved on a person reaches their waiting bookings and nothing already sent', async (t) => {
    if (skipUnless(t)) return;
    const client = await fresh();
    try {
        await client.query('DELETE FROM booking_profiles');
        await client.query(`INSERT INTO booking_profiles (id, name, name_key, email, phone)
            VALUES ('p-yuki', 'Yuki Chen', 'yuki chen', 'yuki@student.kuleuven.be', '0470123456')`);
        const waiting = await seed(client, { card: null, profileId: 'p-yuki' });
        const wrong = await seed(client, { card: '111111', profileId: 'p-yuki' });
        const sent = await seed(client, { card: '111111', profileId: 'p-yuki', status: 'sent' });
        const orphan = await seed(client, { card: null });

        assert.equal((await fillSportCardId(client, 'p-yuki', '222222')).length, 2);
        assert.equal((await statusOf(client, waiting)).sport_card_id, '222222');
        assert.equal((await statusOf(client, wrong)).sport_card_id, '222222');
        assert.equal((await statusOf(client, sent)).sport_card_id, '111111');
        assert.equal((await statusOf(client, orphan)).sport_card_id, null);

        // From the booking's page: with a person it is saved on them, without one on the row.
        await saveBookingSportCardId(client, { id: waiting, profile_id: 'p-yuki' }, '333333');
        const person = await client.query(`SELECT sport_card_id FROM booking_profiles WHERE id = 'p-yuki'`);
        assert.equal(person.rows[0].sport_card_id, '333333');
        assert.equal((await statusOf(client, wrong)).sport_card_id, '333333');
        await saveBookingSportCardId(client, { id: orphan, profile_id: null }, '444444');
        assert.equal((await statusOf(client, orphan)).sport_card_id, '444444');
    } finally { client.release(); }
});

test.after(async () => {
    if (pool) await pool.end().catch(() => {});
});
