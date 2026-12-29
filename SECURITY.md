# Security and privacy

What TrailCrew does to protect accounts, data and the service.

## Accounts and sign-in
- Passwords: at least 8 characters, common ones refused; stored only as a salted scrypt hash (computed asynchronously so the server stays responsive).
- Login does the same hashing work whether or not the username exists, so response time does not reveal real usernames.
- 8 wrong passwords lock that username for 15 minutes, from any address. Per address: 12 sign-in attempts a minute, 10 new accounts an hour, 300 API calls a minute, 40 ride-code lookups a minute. 30 friend requests an hour per account.
- Sessions are signed (HMAC) tokens that expire after 30 days and are renewed when the app is opened. Deleting an account kills its token immediately.

## Network
- HTTPS only in production, with HSTS. Content-Security-Policy (no inline scripts, no plugins, no framing, `base-uri 'none'`), `nosniff`, COOP/CORP same-origin, no caching of API answers.
- WebSocket connections from pages on other sites are refused (Origin check). At most 30 sockets per address, 25 messages a second per socket, 64 KB per message.
- Uploads: allow-listed image/video types, size cap, per-room cap, 3 at a time. Media lives in a private bucket and is served only through the app, and is deleted after 24 hours.

## Privacy
- Live location is held in server memory during a ride and is not written to the database. Hike history is only saved for logged-in hikers on hikes of 1 km or more.
- Friends' profiles are visible to accepted friends only. API responses never include password data.
- In the app: **Profile → Privacy and account** → Download my data / Delete my account. Web version of deletion: `/delete-account`. Policy: `/privacy`, terms: `/terms`.
- Database access uses the Supabase **secret** key, which lives only in Render's environment. Row level security is on with no public policies.

## About copying the app
Nothing sensitive is in the app package: it is only a link to the website. Accounts, friends, hikes and media are all on the server and every request needs a valid login (or a ride code). A pirated copy of the app cannot reach anyone's data any more than the website itself can. The protection is therefore on the server, as above.
What it cannot stop: someone installing the free app from the Store (that is the point), or someone writing their own client for the public website. If you want to block unofficial clients later, the native Android version can add Google's Play Integrity check, which tells the server a request really comes from the Play-installed app.

## Reporting a problem
Email the contact address in the privacy policy.

## Your checklist on Render
`SESSION_SECRET` set to long random text; `SUPABASE_SERVICE_KEY` only there (never in the repo or chat); `CONTACT_EMAIL`; a paid always-on plan for the Store version.
