# Release flow and deployment

Moved from CLAUDE.md. Open this before a release, before trying `staging`, or before changing how production runs.

## Release flow

Feature branches open their PRs against `staging`, never `main`. Several merged PRs are tried together on `staging` locally: there is no staging Heroku app (it would cost $5–12 a month). When `staging` holds a complete version, a release PR merges `staging` into `main`, and Heroku deploys `main` to production by itself within a few minutes of the merge (no `git push heroku`). Fixes made on `main` directly are merged back into `staging` straight after.

To try `staging`, run it against its own scratch database, never `event_attendance` or production, and without the production keys, so nothing reaches people:
```bash
createdb lilai_staging   # once
git checkout staging
DATABASE_URL=postgresql://localhost/lilai_staging PUBLIC_URL=http://localhost:3100 PORT=3100 GOOGLE_SERVICE_ACCOUNT_JSON= npm start
```
- No `GOOGLE_SERVICE_ACCOUNT_JSON` while `config/app.json` lists the real calendars. Without it, events stay in the local database and the legacy feed only reads Google
- No `BOOKING_SUBMIT=live`, so booking requests stop short of KU Leuven (`not_sent`)
- No `RESEND_API_KEY`, so feedback is saved and never emailed

## Deployment Notes

Taking the calendars over (once, when this lands in production):
1. Create a Google Cloud service account with the Calendar API enabled; set its key as `GOOGLE_SERVICE_ACCOUNT_JSON` on `lilai-eu`
2. Share each of the three calendars with the service account's email, "Make changes to events"
3. Deploy. On boot each calendar is imported (`[import]` lines in the log) and upcoming events are re-published
4. Make the calendars read-only in Google: remove other people's edit access (the Leuven Taiwanese Google Group on 揪團啦, organizers on SportsCenter, TSA managers on TSA); keep "See all event details" for the public
5. Set who may add TSA events: `heroku config:set -a lilai-eu CALENDAR_WRITERS="TSA=<emails>"`

- Designed for Heroku-style deployment (Procfile present)
- Production is the Heroku app `lilai-eu` (region eu, Basic dyno) serving `lilai.fisherkuan.com` (DNS on Cloudflare, DNS only). Its database is the Heroku Postgres `essential-0` add-on in eu-west-1, with daily backups at 04:00 Brussels (`heroku pg:backups -a lilai-eu`). The Supabase `lilai` project is a paused leftover, not production. Moved from the US app `lilai` on 2026-10-22
- PostgreSQL required in production (DATABASE_URL must be set)
- Static files served from `public/` directory
- WebSocket requires HTTP server support (not just Express)
- SSL automatically enabled for PostgreSQL when NODE_ENV=production
