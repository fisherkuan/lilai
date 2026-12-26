/*
 * The address book: who this board books for.
 *
 * Four facts per person — name, email, phone, sport card ID — kept on the server. The queue
 * sheet used to ask for them on every request and remember them in localStorage, which meant
 * one browser knew one person and a cleared cache knew nobody. A person is entered once here
 * and picked by name afterwards.
 *
 * Contact details arrive masked in the list on purpose; the editor reads one person in full
 * when it is actually opened. This module owns the list so the queue sheet and the manager
 * cannot disagree about who exists.
 */
(() => {
    'use strict';

    const { h, readJson, sportCardField, SPORT_CARD_MISSING } = window.bookingShared;

    // Which person this browser picked last. A convenience, not identity — the people
    // themselves live on the server, so losing this loses one click and nothing else.
    const LAST_PERSON = 'lilai.booking.lastPerson';

    let people = [];
    let loaded = false;
    let failed = false;
    let root = null;

    function readLast() {
        try {
            return localStorage.getItem(LAST_PERSON) || null;
        } catch (error) {
            return null;
        }
    }

    function rememberLast(id) {
        try {
            localStorage.setItem(LAST_PERSON, id);
        } catch (error) { /* storage unavailable; the picker still works */ }
    }

    // --- Data --------------------------------------------------------------------------

    const whyItFailed = (error) => error.staleServer
        ? error.message
        : 'Could not reach the server. Try again.';

    async function load() {
        try {
            const data = await readJson(await fetch('/api/booking-profiles'));
            if (data.success) {
                people = data.profiles;
                loaded = true;
            }
            failed = !data.success;
        } catch (error) { failed = true; }
        return people;
    }

    const list = () => people;
    const byId = (id) => people.find((person) => person.id === id) || null;

    // --- Editor ------------------------------------------------------------------------

    /*
     * Add or change one person. Resolves with the saved profile, or null if it was closed.
     *
     * It stacks on top of whatever opened it — the queue sheet, or the manager — because
     * adding a person is always something someone is in the middle of, never the errand
     * they set out on.
     */
    function openEditor(existing = null) {
        return new Promise((resolve) => {
            const name = h('input', {
                type: 'text', class: 'bs-input', maxlength: '100', autocomplete: 'off',
                placeholder: 'Family name first, e.g. Kuan Fisher', value: existing ? existing.name : ''
            });
            const email = h('input', {
                type: 'email', class: 'bs-input', placeholder: 'name@student.kuleuven.be', value: ''
            });
            // No country code, no spaces: KU Leuven's form takes the number as typed, and a
            // placeholder shaped like "+32 4xx xx xx xx" reads as a format requirement.
            const phone = h('input', {
                type: 'tel', class: 'bs-input', placeholder: '0470123456', value: ''
            });

            const card = sportCardField('bp-sport-card');

            const error = h('div', { class: 'bs-error', role: 'alert', hidden: true });
            const save = h('button', { type: 'button', class: 'btn btn-solid bs-next', text: existing ? 'Save' : 'Add' });

            const fields = [
                h('div', { class: 'bs-field' }, [
                    h('label', { class: 'bs-label', text: 'Name' }),
                    h('p', { class: 'bs-note bs-hint', text: 'Family name first, then given name — the order KU Leuven expects.' }),
                    name,
                    h('p', { class: 'bs-note', text: 'This name goes on the form, and it is what counts the two slots a week.' })
                ]),
                card.field,
                h('div', { class: 'bs-field' }, [
                    h('label', { class: 'bs-label', text: 'Email KU Leuven replies to' }),
                    email
                ]),
                h('div', { class: 'bs-field' }, [
                    h('label', { class: 'bs-label', text: 'Phone' }),
                    phone,
                    h('p', { class: 'bs-note', text: 'Any format KU Leuven can dial. No country code needed.' })
                ]),
                h('p', { class: 'bs-note', text: 'Email, phone and sport card ID never appear on the board — only the name does. They are filled into the KU Leuven form and nothing else.' })
            ];
            const loading = h('p', { class: 'bs-note', text: 'Loading…' });

            const layer = h('div', { class: 'bs-root bp-layer' }, [
                h('div', { class: 'bs-backdrop', onclick: () => done(null) }),
                h('section', { class: 'bs-sheet bp-sheet', role: 'dialog', 'aria-modal': 'true' }, [
                    h('header', { class: 'bs-head' }, [
                        h('div', {}, [
                            h('div', { class: 'bs-title', text: existing ? 'Edit this person' : 'Add a person' }),
                            h('div', { class: 'bs-step', text: 'Asked once, used for every booking' })
                        ]),
                        h('button', { type: 'button', class: 'bs-close icon-btn', 'aria-label': 'Close', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>', onclick: () => done(null) })
                    ]),
                    h('div', { class: 'bs-body' }, existing ? [loading] : fields),
                    error,
                    h('div', { class: 'bs-footer' }, [
                        h('button', { type: 'button', class: 'text-btn', text: 'Cancel', onclick: () => done(null) }),
                        save
                    ])
                ])
            ]);

            function fail(message) {
                error.textContent = message;
                error.hidden = false;
                save.disabled = false;
                save.textContent = existing ? 'Save' : 'Add';
            }

            function done(value) {
                layer.remove();
                document.removeEventListener('keydown', onKey);
                resolve(value);
            }

            function onKey(event) {
                if (event.key === 'Escape') { event.stopPropagation(); done(null); }
            }

            save.addEventListener('click', async () => {
                error.hidden = true;
                if (card.problem()) return;
                save.disabled = true;
                save.textContent = 'Saving…';
                const body = JSON.stringify({
                    name: name.value.trim(), email: email.value.trim(), phone: phone.value.trim(),
                    sportCardId: card.input.value.trim()
                });
                try {
                    const response = await fetch(
                        existing ? `/api/booking-profiles/${encodeURIComponent(existing.id)}` : '/api/booking-profiles',
                        { method: existing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body }
                    );
                    const data = await readJson(response);
                    if (!data.success) {
                        if (data.field !== 'sportCardId') return fail(data.message || 'Could not save that.');
                        fail('');
                        error.hidden = true;
                        card.show(data.message);
                        return card.input.focus();
                    }
                    await load();
                    done(data.profile);
                } catch (fetchError) {
                    fail(whyItFailed(fetchError));
                }
            });

            document.addEventListener('keydown', onKey);
            document.body.append(layer);

            /*
             * An edit reads the stored details before it shows a single field. Empty boxes over
             * a read that failed look like cleared values, and saving them would clear them.
             */
            async function fill() {
                const body = layer.querySelector('.bs-body');
                save.disabled = true;
                body.replaceChildren(loading);
                let profile;
                try {
                    const data = await readJson(await fetch(`/api/booking-profiles/${encodeURIComponent(existing.id)}`));
                    if (!data.success) throw new Error(data.message);
                    profile = data.profile;
                } catch (loadError) {
                    body.replaceChildren(
                        h('p', { class: 'bs-note bp-error', role: 'alert', text: `Could not load ${existing.name}’s details. Nothing was changed.` }),
                        h('button', { type: 'button', class: 'btn btn-line bs-wide', text: 'Try again', onclick: fill })
                    );
                    return;
                }
                name.value = profile.name;
                email.value = profile.email;
                phone.value = profile.phone;
                card.input.value = profile.sportCardId;
                body.replaceChildren(...fields);
                save.disabled = false;
                (profile.sportCardId ? name : card.input).focus();
            }

            if (existing) fill();
            else name.focus();
        });
    }

    // --- Manager -----------------------------------------------------------------------

    async function remove(person) {
        try {
            const data = await readJson(
                await fetch(`/api/booking-profiles/${encodeURIComponent(person.id)}`, { method: 'DELETE' }));
            if (!data.success) return data.message || 'Could not remove that person.';
        } catch (error) {
            return whyItFailed(error);
        }
        await load();
        return null;
    }

    function renderManager() {
        const body = root.querySelector('.bs-body');
        body.textContent = '';

        if (people.length === 0) {
            body.append(h('p', { class: 'bs-note', text: loaded
                ? 'Nobody here yet. Add the people who book, and the request form stops asking for their details every time.'
                : failed ? 'Could not load the people who book. Close this and try again.' : 'Loading…' }));
        }

        for (const person of people) {
            body.append(h('div', { class: 'bp-row' }, [
                h('div', { class: 'bp-who' }, [
                    h('div', { class: 'bp-name', text: person.name }),
                    h('div', { class: 'bp-contact', text: `${person.emailMasked} · ${person.phoneMasked}${person.sportCardMasked ? ` · ID\u00a0${person.sportCardMasked}` : ''}` }),
                    person.sportCardMasked ? null : h('div', { class: 'bp-contact bp-error', text: SPORT_CARD_MISSING })
                ]),
                h('div', { class: 'bp-acts' }, [
                    h('button', {
                        type: 'button', class: 'bs-swap', text: 'Edit',
                        onclick: async () => {
                            if (!await openEditor(person)) return;
                            renderManager();
                            // An ID reaches the bookings still waiting, so the board changed too.
                            if (window.bookingBoard) window.bookingBoard.load();
                        }
                    }),
                    h('button', {
                        type: 'button', class: 'bp-remove', text: 'Remove',
                        onclick: () => confirmRemoval(person)
                    })
                ])
            ]));
        }

        body.append(h('button', {
            type: 'button', class: 'btn btn-line bs-wide', text: 'Add a person',
            onclick: async () => { if (await openEditor(null)) renderManager(); }
        }));
    }

    /*
     * Removing a person takes them out of the picker and nothing else: requests already
     * queued keep the name, email and phone they were made with and still go out at
     * midnight. That is worth saying in the confirmation, because "remove" reads like it
     * might cancel them.
     */
    function confirmRemoval(person) {
        const body = root.querySelector('.bs-body');
        body.textContent = '';
        const error = h('p', { class: 'bs-note bp-error', hidden: true });
        body.append(
            h('div', { class: 'bs-full' }, [
                h('div', { class: 'bs-full-head' }, [
                    h('span', { class: 'bs-full-title', text: `Remove ${person.name}?` })
                ]),
                h('p', { class: 'bs-note', text: 'They come out of the picker. Requests already in the queue keep the details they were made with and still go out — nothing is cancelled.' }),
                error,
                h('div', { class: 'bp-acts' }, [
                    h('button', { type: 'button', class: 'bs-swap', text: 'Keep them', onclick: renderManager }),
                    h('button', {
                        type: 'button', class: 'bp-remove', text: 'Remove',
                        onclick: async () => {
                            const message = await remove(person);
                            if (message) {
                                error.textContent = message;
                                error.hidden = false;
                                return;
                            }
                            renderManager();
                            if (window.bookingBoard) window.bookingBoard.load();
                        }
                    })
                ])
            ])
        );
    }

    function closeManager() {
        if (!root) return;
        root.remove();
        root = null;
    }

    async function openManager() {
        if (root) return;
        root = h('div', { class: 'bs-root' }, [
            h('div', { class: 'bs-backdrop', onclick: closeManager }),
            h('section', { class: 'bs-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'People' }, [
                h('header', { class: 'bs-head' }, [
                    h('div', {}, [
                        h('div', { class: 'bs-title', text: 'People' }),
                        h('div', { class: 'bs-step', text: 'Who this board books for' })
                    ]),
                    h('button', { type: 'button', class: 'bs-close icon-btn', 'aria-label': 'Close', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>', onclick: closeManager })
                ]),
                h('div', { class: 'bs-body' }),
                h('div', { class: 'bs-footer' }, [
                    h('button', { type: 'button', class: 'btn btn-solid bs-wide', text: 'Done', onclick: closeManager })
                ])
            ])
        ]);
        document.body.append(root);
        renderManager();
        await load();
        if (root) renderManager();
    }

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && root) closeManager();
    });

    window.bookingPeople = {
        load, list, byId, openEditor, openManager,
        loaded: () => loaded,
        failed: () => failed,
        readLast, rememberLast
    };
})();
