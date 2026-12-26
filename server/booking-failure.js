/*
 * Why a booking did not go out, in words a person can act on.
 *
 * Every refusal used to end as a bare status: a form that changed was retried until its
 * window closed, and the board then said only that the window had passed (FK-1059). The
 * cause is written on the row (`failure_cause`) the moment it is known, kept through the
 * retries, and is what the row still says when the window closes.
 *
 * A cause never carries the contact details or the sport card ID: the site can quote what
 * was typed back at us, and a cause reaches logs and pages.
 */

const { eachTag, parseAttrs, decodeEntities, parseForm } = require('./booking-form');

const SPORT_CARD_MISSING = 'Sport card ID missing';
// Only for a window the scheduler never tried.
const WINDOW_PASSED = 'Window passed';
const NO_CAUSE = 'No cause recorded';

const FORM_CHANGED = 'KU Leuven’s form changed';
const REJECTED = 'Site rejected the form';
const UNREACHABLE = 'Could not reach the site';
const NO_ANSWER = 'Site did not answer in time';

const MAX_MESSAGE = 300;

/** Take the person's details out of a text that is about to be stored, logged or shown. */
function scrub(text, entry = {}) {
    let clean = String(text ?? '');
    for (const secret of [entry.sport_card_id, entry.email, entry.phone]) {
        if (secret) clean = clean.split(String(secret)).join('•••');
    }
    return clean;
}

function textOf(html) {
    const text = decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text;
}

const isFieldError = (classes) => !classes.includes('field')
    && ['fieldErrorBox', 'invalid-feedback', 'error'].some((name) => classes.includes(name));
const isPageError = (classes) => classes.includes('alert-danger')
    || (classes.includes('portalMessage') && classes.includes('error'));

/**
 * What a rejection page says is wrong: `[{ field, message }]`. `field` is the label the
 * form shows, or null for a message about the whole form. Those count only when no field
 * says anything, since they read "there were some errors" and nothing more.
 */
function readRejection(html) {
    const fields = [];
    const page = [];
    let label = null;
    let capture = null;

    for (const tag of eachTag(String(html || ''))) {
        if (capture) {
            if (tag.name !== capture.name) continue;
            capture.depth += tag.closing ? -1 : 1;
            if (capture.depth > 0) continue;
            const text = textOf(html.slice(capture.from, tag.start));
            if (capture.kind === 'label') label = text || label;
            else if (text && capture.kind === 'field') fields.push({ field: label, message: text });
            else if (text) page.push({ field: null, message: text });
            capture = null;
            continue;
        }
        if (tag.closing && tag.name === 'form') label = null;
        if (tag.closing || ['input', 'br', 'hr', 'img'].includes(tag.name)) continue;

        const attrs = parseAttrs(tag.rawAttrs);
        const classes = (attrs.class || '').split(/\s+/);
        if (attrs['data-fieldname']) { label = attrs['data-fieldname'].replace(/^form\.widgets\./, ''); continue; }
        const kind = tag.name === 'label' && classes.includes('form-label') ? 'label'
            : isPageError(classes) ? 'page'
            : label && isFieldError(classes) ? 'field'
            : null;
        if (kind) capture = { kind, name: tag.name, depth: 1, from: tag.end };
    }
    return fields.length > 0 ? fields : page;
}

/** The cause of a POST that was answered, but not with a receipt. */
function rejectionCause(status, html) {
    const reasons = readRejection(html);
    if (reasons.length > 0) {
        const said = reasons.map(({ field, message }) => (field ? `${field}: ${message}` : message));
        return `${REJECTED}. ${said.join(' ')}`;
    }
    // The booking form coming back is a rejection whatever the status; anything else with an
    // error status is the site failing, not refusing.
    if (status >= 400 && !parseForm(html || '').found) return `Site answered HTTP ${status}`;
    return `${REJECTED}, no reason given (HTTP ${status})`;
}

/** The cause of an attempt that stopped before anything was sent, so it is retried. */
function attemptCause(error) {
    if (error.name === 'FormChangedError') return `${FORM_CHANGED}: ${error.message}`;
    if (error.name === 'SiteStatusError') return error.message;
    if (error.name === 'AbortError') return NO_ANSWER;
    if (error.readingForm) return `${UNREACHABLE} (${error.cause?.code || error.message})`;
    return `Could not send: ${error.message}`;
}

/** The few words the board has room for. The detail page shows the whole cause. */
function failureLabel(cause) {
    if (!cause) return NO_CAUSE;
    if (cause.startsWith(FORM_CHANGED)) return FORM_CHANGED;
    if (cause.startsWith(`${REJECTED}, no reason`)) return `${REJECTED}, no reason given`;
    if (cause.startsWith(REJECTED)) return REJECTED;
    if (cause.startsWith(UNREACHABLE)) return UNREACHABLE;
    if (cause.startsWith('Could not send')) return 'Could not send';
    return cause;
}

module.exports = {
    SPORT_CARD_MISSING,
    WINDOW_PASSED,
    NO_CAUSE,
    scrub,
    readRejection,
    rejectionCause,
    attemptCause,
    failureLabel
};
