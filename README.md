# Sunset Motel

Cyberpunk Badlands live review board built with vanilla HTML/CSS/JS, Cloudflare Pages Functions, and D1.

## Features

- Yellow Badlands terminal UI with light/dark toggle and Media Inspector lightbox
- Live 1–5 star guest reviews with aggregate rating summary, 140-char limit, link/profanity filters, and atomic rate limiting
- Randomized handles with `[ REROLL ]` (persisted in `localStorage`)
- `[ ELEVATE ACCESS ]` Breach Protocol minigame
- 77Net relay links to Justice For Steve ! and Justice For Ozob

## Local Dev

Requires Node.js >= 22.5 (`node:sqlite`).

```bash
npm run dev    # http://127.0.0.1:8788
npm test       # unit & API tests
npm run check  # syntax check
```

## Deploy (Cloudflare Pages)

1. Connect the repo with **Framework preset:** `None`, **Build command:** *(empty)*, **Build output directory:** `public`.
2. Create a D1 database and run `migrations/0001_init.sql` in its Console tab.
3. In **Settings (Production)**, bind the database as `DB` and set secret `RATE_LIMIT_SALT`.
4. Redeploy.
