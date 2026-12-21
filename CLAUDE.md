# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Planning Documents

When creating implementation plans, improvement analyses, or deployment guides:
- Store all planning documents in `.plans/` directory (git-ignored)
- Use descriptive filenames: `FEATURE_NAME_plan.md`, `IMPROVEMENT_analysis.md`, etc.
- Reference this directory when looking for existing plans or creating new ones

## Visual design: Shape Calendar

The old design system (`design-mockup.html`, `public/styles.css`) and a ligne claire comic attempt were both retired on 2026-09-27. The current world is Bauhaus form-colour grammar: each enabled calendar owns one primary shape in config order (blue circle, red square, yellow triangle), primaries appear only inside shapes, and text, rules and buttons stay black on white. `DESIGN.md` (repo root) is the visual authority; `PRODUCT.md` holds product truth. Copy rule: the design explains itself; a hint line only for a caveat or something not obvious (DESIGN.md, Do's). Every page loads `public/bauhaus/tokens.css` first, then `public/css/lilai.css` (lilai's additions and shared components), then its own page stylesheet in `public/css/` (`faq.css`, `donate.css`, `admin.css` for all admin pages, `booking.css`, `events.css` for Make an event and the host page). `tokens.css` is a verbatim copy of the owner's Bauhaus kit (`~/code/bauhaus`, commit in `public/bauhaus/KIT_COMMIT`): it owns the palette, both themes, `--ground`, `color-scheme`, strokes, radii and Jost (`public/bauhaus/fonts/`); lilai does not load the kit's `components.css`. Never edit it here; change the kit, copy the file over and bump `KIT_COMMIT`. Lilai keeps two deliberate deviations from the kit: primaries only inside calendar shapes (no red buttons or error marks), and the system sans for everything except page titles and big numerals (dates, the balance, the clock), which keep Jost. Pages are light by default whatever the device uses (no Auto since 2026-10-25); the footer's Dark switch (`js/theme.js`) and Profile's Dark switch pick Dark per device, and each page's head script always sets `data-theme`, so the device's dark setting never applies. Lilai's own dark additions (`--ink-3`, `--past`, `--scrim`) live twice in `lilai.css` (the `prefers-color-scheme` block and `:root[data-theme="dark"]`); keep both in sync. Colours belong in tokens, so a new hard-coded colour needs a copy in both dark blocks. The legacy `styles.css` is deleted. The date rail (replaced the 14-day band on 2026-10-22, which had replaced the Google Calendar iframe and the month grid) is the only calendar view; do not bring the others back. The events-list filter must not affect the rail — it reads its own `allCalendarEvents` source (`/api/events?from=&to=`, the rail's 14 days only). The rail's green (`--rail-sel`, `--rail-accent`) is the owner's choice and the one colour outside a shape besides links and focus; an event's chat reuses it for my bubbles and a liked heart (`--chat-*` tokens).

## Development Commands

### Running the Application
```bash
npm install                 # Install dependencies
npm start                   # Start production server (node server/app.js)
npm run dev                 # Start development server with auto-reload (nodemon)
```

The server runs on `http://localhost:3000` by default (configurable via PORT env var).

### Database
- PostgreSQL is used for production (connection via `DATABASE_URL` env var)
- Database schema is auto-initialized on server startup via `initializeDatabase()` in server/app.js
- Tables: `events`, `rsvps`, `places`, `admin_codes`, `admin_sessions`, `event_series`, `event_host_links`, `event_activity`, `calendar_keys`, `calendar_state`, `donations`, `feedback`, `booking_queue`, `booking_profiles`, `booking_series`, `contacts`, `contact_tokens`, `device_sessions`, `event_messages`, `event_message_likes`, `organizers`
- `rsvps.attendance` is `yes` (holds a seat), `pending` (asked to join an approval event), `waiting` (on a full event's waiting list, in `timestamp, id` order) or `declined` (the host said no). Every count of who is coming filters on `yes`
- Schema migrations are idempotent and run automatically on startup

### Testing
```bash
npm test                    # node --test, unit tests only (DB-backed tests skip)
npm run test:db             # also runs the DB-backed tests
```
`test:db` needs a scratch Postgres database and refuses to run unless the database
name contains `test`, `scratch` or `local` — the suite truncates tables. Override the
target with `TEST_DATABASE_URL`; it defaults to `postgresql://localhost/lilai_booking_test`.
Files run with `--test-concurrency=1` because several truncate the same tables.

## Architecture Overview

### Application Flow
An event and RSVP app whose events live in its own database and are published to public Google calendars, plus bank-transfer donations and the booking queue.

**Who owns what (since 2026-10-24).** Lilai's database is the source of truth for every event. Each calendar in `config/app.json` is a **published** Google calendar: Lilai writes it through the API and nobody edits it in Google; people subscribe to it from their own calendar apps. There is no two-way sync and nothing is read back from Google once Lilai has taken a calendar over. Design notes: `.plans/LILAI_OWNS_EVENTS_plan.md`.

**Core data flow:**
1. Events are made, edited and cancelled in Lilai (Home's "Make an event" sheet, the event's management page). Each change bumps the row's `version`
2. The publisher (`server/calendar-publish.js`) copies every changed event to its Google calendar, retrying with backoff; the management page shows where the copy stands
3. People RSVP in Lilai; WebSocket broadcasts attendance and event changes to every open page
4. Once per calendar, with Google credentials, the import (`server/calendar-import.js`) takes the calendar over from Google onto the rows the old feed had made. Until then the legacy iCal feed still reads that calendar (never touching a Lilai-owned row)

### Server Architecture (server/app.js)
Express server in one file (~2,800 lines), with domain modules beside it in `server/`. It handles:
- **WebSocket Server**: Real-time attendance updates via `broadcast()` function
- **Events**: make, edit, cancel and restore (management links, calendar keys), published to Google by `server/calendar-publish.js`; the legacy iCal feed (`fetchCalendarEvents()`) only for calendars not yet imported
- **RSVP System**: Add/remove attendance with capacity limits
- **Donation System**: Tracks donations entered by hand; the Donate page shows bank details (`server/donation-bank.js`)
- **Database**: PostgreSQL via `pg` Pool with auto-schema initialization

**Key patterns:**
- An event's `source` is its Google calendar id; `managed = true` means Lilai owns the row (every event once its calendar is imported, and every event made in Lilai)
- Lilai owns everything about an event: title, time, place, description, `attendance_limit`, `links` (JSONB `[{url, label?}]`), approval, host. Nothing is read out of a description
- WebSocket broadcasts attendance and event changes to all clients for real-time updates
- Bank details for donations come from env vars, never `config/app.json` (the repo is public)

### Frontend Architecture (public/)

Full detail (pages, scripts, stylesheets, UI rules) lives in `docs/frontend-architecture.md`. Open it before changing anything under `public/`.

### Configuration (config/app.json)
Central configuration file with:
- `publicUrl` - Where links in emails and in the Google copies point (`https://lilai.fisherkuan.com`). `PUBLIC_URL` overrides it
- `calendars[]` - The published Google calendars, by embed URL, in shape order. `enabled`; `restricted: true` (TSA) means only signed-in addresses on its `CALENDAR_WRITERS` list, or on `ADMIN_EMAILS`, may make events in it
- `events.autoFetch` - The legacy feed, for a calendar not yet imported. Harmless once every calendar is
- `events.defaultTimeRange` - Default filter ("future", "past", "all")
- `events.defaultCreateCalendar` - The calendar pre-selected in Make an event. Must match a `calendars[].name`
- `places[]` - Seed only: copied into the `places` table the first time it is made. After that the list lives in the database and is edited on `/admin/places`; changing this array does nothing
- `rsvp` - RSVP behavior settings
- `joinGroupUrl` - Link to external group (displayed in UI)

## Key Implementation Details

### Events

Lilai owns events; Google calendars are published copies. The full rules live in `docs/events.md`. Open it before changing event creation, edits, publishing or the host page.

### Chat in an event

The chat rules (sign-in, names, limits, retention) live in `docs/event-chat.md`. Open it before changing `server/event-chat.js` or the chat UI.

### RSVP System
- Actions: "add" (RSVP yes) or "remove" (cancel RSVP)
- Attendee name is required for both actions
- Capacity checking: if attendance_limit is set, prevents RSVPs when full
- Real-time updates via WebSocket broadcast after each RSVP action
- Only `yes` holds a seat; `pending` (asked to join) and `declined` exist for approval events
- A full event puts `add` on the waiting list instead of refusing it; `remove` gives up a place, else a spot on the list, and the first name waiting moves up. The whole route runs in one transaction with the event row locked

### WebSocket Real-Time Updates
WebSocket server runs on same HTTP server as Express. Broadcast messages:
- `attendance_update` - Sent when an RSVP or a host decision changes who is coming (eventId, attendingCount, attendees, pendingCount, waitlist)
- `event_created`, `event_update`, `event_cancelled` - `{ ids }` of events made, edited or restored, cancelled; Home reloads its lists
- `event_published` - `{ id }` after the publisher tried an event's Google copy; its management page reloads the status
- `event_message` - `{ action: posted|edited|deleted|liked|renamed, eventId, message?, id?, likes?, count? }`. An open thread reloads (likes only update the count); cards update their chat count

Clients connect via WebSocket and listen for these messages to update UI without refresh.

### Environment Variables

Every env var is listed in `docs/environment-variables.md`; open it before adding or changing one. Keys and bank details stay in env vars, never `config/app.json` (public repo).

## Coding Conventions

### Style
- 4-space indentation
- Semicolons required
- `const`/`let` (no `var`)
- camelCase for variables and functions
- kebab-case for filenames

### Organization
- Server logic in `server/app.js` (monolithic currently)
- Client scripts in `public/` (HTML) and `public/js/` (modular JS)
- Configuration in `config/app.json`
- Static assets (icons, manifest) in `public/icons/`

### Database Patterns
- Use parameterized queries ($1, $2, etc.) to prevent SQL injection
- Release client connections in `finally` blocks
- Transactions for multi-step operations (BEGIN/COMMIT)
- Schema changes use idempotent migrations with error suppression for existing columns

## API Endpoints

The endpoint catalog (core, chat, sign-in, donation, feedback, booking queue, admin sign-in, configuration) lives in `docs/api-endpoints.md`. Open it before adding or changing a route.

## Booking Queue

The booking queue design and rules live in `docs/booking-queue.md`. Open it before changing booking, waitlist or queue code.

## Release flow

Feature branches open their PRs against `staging`, never `main`; a release PR merges `staging` into `main` and Heroku deploys it. Open `docs/release-and-deployment.md` before a release or before trying `staging` (use a scratch database, never production).

A tiny change (a copy tweak or a one-line fix, a few lines with no logic or schema change) is committed directly on `staging` and pushed, with no feature branch and no PR. Larger work still goes branch, then PR against `staging`. `main` stays gated: only the release PR from `staging` reaches it.

## Deployment Notes

Production is Heroku app `lilai-eu`; the calendar take-over steps and hosting facts live in `docs/release-and-deployment.md`. Open it before changing deploy or production config.
