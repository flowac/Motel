# Sunset Motel

Cyberpunk Badlands live review board built for **Cloudflare Pages + Cloudflare D1** with zero runtime npm dependencies and zero bundler.

## Features

- **77Net/Review Badlands UI**: Yellow-on-black double-rail crossing-corner terminal frames, system monospace typography, high-contrast `LIGHT / DARK` toggle, and a `Media Inspector` lightbox.
- **Breach Protocol Local Purge (`public/js/breach.js`)**: Hidden `[ ELEVATE ACCESS ]` Cyberpunk 2077 Breach Protocol minigame (`5x5` matrix, 3-byte daemon sequence, 5-slot buffer, `30.0s` timer) that grants a 100% client-side local delete token (`localStorage` only; server reviews and aggregate rating stats remain untouched) with `[ RESTORE (N) ]`.
- **77Net Sponsored Relays**: Configured in `public/index.html` (`https://justiceforsteve.pages.dev` and `https://justiceforozob.pages.dev`) for easy swapping if Cloudflare Pages subdomains change.
- **1–5 Star Live Reviews**: Accessible star rating picker, per-review star meters, and live average rating badge (`★ 4.6 (12)`) computed directly in D1.
- **Isomorphic Moderation (`public/js/moderation.js`)**: Shared pure-ESM validation running in both browser and Cloudflare Pages Functions — 140 Unicode code-point limit, integer `1..5` rating validation, anti-bypass link blocker, and profanity/slur filter.
- **Atomic D1 Rate Limiting (`functions/_lib/db.js`)**: Single-statement atomic `INSERT ... SELECT ... RETURNING` enforcing 3s cooldown, 8 reviews / 60s rolling window, and 30s duplicate guard using salted SHA-256 IP hashes (IPv6 normalized to `/64`).
- **Adaptive Free-Tier Polling (`public/js/chat-client.js`)**: Polls `/api/messages?after=<id>` every `3s`, backing off `3s -> 6s -> 12s -> 20s` on quiet periods (`204 No Content`), resetting on post/focus, and pausing when `document.hidden`.

## Local Development (Zero Dependencies)

Requires Node.js >= 22.5 (built-in `node:sqlite`).

```bash
# Run local dev server (default http://127.0.0.1:8789, in-memory SQLite)
npm run dev

# Optional: persist local SQLite database to a file
DB_PATH=./.local-motel.sqlite npm run dev

# Run unit & API integration tests (against real node:sqlite + migrations/0001_init.sql)
npm test

# Run syntax checks across all JS/MJS modules
npm run check
```

## Cloudflare Pages + D1 Setup (Dashboard Managed)

This repository intentionally omits `wrangler.toml` so Cloudflare Pages dashboard bindings and secrets are preserved across deployments.

1. **Create a D1 database** in the Cloudflare Dashboard (e.g., `sunset-motel-db`).
2. **Apply the schema migration** (`migrations/0001_init.sql`) via the D1 Console or Wrangler:
   ```bash
   npx wrangler d1 execute sunset-motel-db --remote --file=migrations/0001_init.sql
   ```
3. **Connect the Git repository** in Cloudflare Pages with build output directory `public` (no build command needed).
4. **Configure Pages Settings -> Bindings & Environment Variables** (for Production and Preview):
   - **D1 Database Binding**: Variable name `DB` -> select `sunset-motel-db`.
   - **Secret Environment Variable**: `RATE_LIMIT_SALT` -> set a strong random string *(production fails closed with HTTP `500` if unset)*.
5. **Deploy** from Git or via `npx wrangler pages deploy public`.
