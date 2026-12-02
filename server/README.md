# BacklinkFlow dashboard (link.rankmacy.com)

A multi-site control panel on top of the BacklinkFlow directory database.

- **Sites** — add a URL; the AI reads it and drafts the listing (name, tagline, descriptions, tags, niche, matching categories).
- **Automatic queue** — a headless Chromium worker opens each directory, finds the real submit page, reads the form, lets the AI map every field to the site's copy (heuristic fallback without AI), uploads the logo, submits and saves a screenshot.
- **Your queue** — anything with a CAPTCHA, a login wall or an unclear result goes to a one-screen queue with the copy ready to paste (keyboard: J/K, O, D, S). CAPTCHAs are never bypassed.
- **Learning** — a directory that shows a CAPTCHA or needs a login is remembered, and every other site's submission to it moves to your queue. Proven-automatic directories are tried first.
- **Inbox watcher** — reads the submissions mailbox over IMAP, clicks confirmation links, records approvals and rejections.
- **Live-link checker** — checks listing pages for a link back (dofollow / nofollow).
- **Directory growth** — weekly sync from this repo's `data/directories.yaml`, weekly niche discovery via Brave Search or Serper, monthly health check, manual add.
- **Saved logins** — paste exported cookies for a directory so the worker can submit while logged in.
- Per-site daily limits, minimum DR, pause/resume, CSV export, activity log.

## Run

```bash
npm ci                      # repo root (playwright, js-yaml)
cd server && npm ci
npx playwright install --with-deps chromium
ADMIN_PASSWORD=… DATA_DIR=./data-runtime npm start   # http://localhost:3000
npm test                    # end-to-end tests against local fixture forms
```

Node 22.5+ (uses the built-in `node:sqlite`).

## Deploy (Coolify)

Build pack: **Dockerfile** (repo root). Port **3000**. Persistent volume mounted at **/data**.

| Variable | Required | Notes |
|---|---|---|
| `ADMIN_PASSWORD` | yes | Dashboard password |
| `SESSION_SECRET` | recommended | Long random string; keeps sessions valid across restarts |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` | optional | Can also be set in Settings |
| `IMAP_HOST`, `IMAP_USER`, `IMAP_PASS`, `SUBMIT_EMAIL` | optional | Can also be set in Settings |
| `SEARCH_PROVIDER` (`brave`/`serper`), `SEARCH_API_KEY` | optional | Directory finder |
| `WORKER=0` | optional | Run the UI without the background worker |
