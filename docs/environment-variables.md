# Environment variables

Moved from CLAUDE.md. Open this before adding or changing an env var.

Required in `.env`:
- `DATABASE_URL` - PostgreSQL connection string (format: postgresql://user:password@host:port/database)
- `DONATION_IBAN`, `DONATION_ACCOUNT_HOLDER` - Optional. Bank details on the Donate page; set both or neither. An invalid IBAN stops startup
- `DONATION_BIC`, `DONATION_REFERENCE`, `DONATION_PAY_LINK` - Optional: BIC, transfer message (default "Lilai donation"), an https card-payment link such as revolut.me
- `RESEND_API_KEY` - Optional. Without it feedback is saved but not emailed
- `FEEDBACK_EMAIL_TO` - Optional, comma-separated; overrides the default inbox `lilai@fisherkuan.com`
- `FEEDBACK_EMAIL_FROM` - Optional. Needs a domain verified in Resend, else the default `onboarding@resend.dev` only delivers to the Resend account's own address
- `NOTIFY_EMAIL_FROM` - Optional. Sender of sign-in links; falls back to `FEEDBACK_EMAIL_FROM`. Without `RESEND_API_KEY` the page answers 503
- `GOOGLE_SERVICE_ACCOUNT_JSON` - A Google service account key (the JSON file, or base64 of it) that publishes events to the Google calendars and runs the one-time import. Share every calendar in `config/app.json` with its `client_email` ("Make changes to events"); the address is logged at startup. Without it events still work in Lilai and their copies wait. A value that does not parse stops startup
- `GOOGLE_MAPS_API_KEY` - Optional. A Google Cloud API key with Places API (New) enabled; turns on Google Maps search in Where and on `/admin/places`. The key may be restricted to the website `lilai.fisherkuan.com` ("Websites" in Cloud Console): the server sends `publicUrl` as Referer. A local run with `PUBLIC_URL=localhost` is then refused, so test search against production's address or with an unrestricted key. Each search is one billed Autocomplete request (10,000 free a month); cap the daily quota in Cloud Console so it cannot bill
- `ADMIN_EMAILS` - Optional, comma-separated. Who may sign in to the admin (default `lilai@fisherkuan.com`). Taking an address off ends its sessions. Admins may also make events in every restricted calendar
- `CALENDAR_WRITERS` - Who may make events in a restricted calendar: `TSA=a@x.be,b@y.be`, several calendars split by `;`. Kept out of `config/app.json` because the repo is public
- `ADMIN_API_KEY` - Optional. Sent as `X-Admin-Key`, it still opens the admin APIs, for scripts; the pages use the sign-in
- `PUBLIC_URL` - Optional. Overrides `publicUrl` (local runs)
- `PORT` - Server port (default: 3000)
- `NODE_ENV` - Set to "production" to enable SSL for PostgreSQL

