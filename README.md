# Spectra TV — Cloudflare Workers + D1 TV Series Catalog Platform

A full-stack TV Shows & TV Series Catalog platform with a protected Admin Dashboard, built for **Cloudflare Workers + Cloudflare D1 (`tv-series-db`, binding `DB`)**, storing all poster, backdrop, episode thumbnail, YouTube trailer, and external video/download URLs directly in D1 without requiring Cloudflare R2.

---

## 1. Architecture Overview

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Lucide Icons, client-side routing (`/`, `/shows`, `/genres`, `/tv-show/:slug`, `/admin/*`).
  - Renders strictly published records (`is_published = 1`) from Cloudflare D1 (`DB`) / local SQLite, with a clean empty state when no shows exist.
  - Admin Dashboard provides manual HTTPS URL inputs and live image/trailer previews for **Poster Image URL**, **Backdrop Image URL**, **Episode Thumbnail URL**, **YouTube Trailer URL**, and external episode stream/download URLs.
- **Cloudflare Worker (`worker/index.ts`)**:
  - Uses `env.DB` (`D1Database`) with parameterized `.bind(...)` queries for every public and admin route (`/api/shows*`, `/api/series*`, `/api/episodes/recent`, `/api/genres`, `/api/search`, `/api/settings/public`, `/api/admin/*`, `/sitemap.xml`, `/robots.txt`).
  - Optional future R2 readiness: `MEDIA_BUCKET?: R2Bucket` remains wired in `worker/index.ts` (`/api/media/:key` + `/api/admin/upload`) without requiring R2 or `R2_PUBLIC_URL`.
- **Database Schema & Non-Destructive Migrations (`migrations/`)**:
  - `0001_initial_schema.sql`: Core relational schema with foreign keys (`ON DELETE CASCADE`) and indexes. Zero hardcoded admin passwords.
  - `0002_complete_schema.sql`: Safe additive migration adding `tv_shows.content_rating`, `episodes.language`, `episodes.quality`, `episodes.video_sources`, `admin_sessions.csrf_token`, `media_assets` table, performance indexes, and baseline genres/site settings (`INSERT OR IGNORE`).
- **Security**:
  - **Password Hashing**: Web Crypto PBKDF2-SHA256 (`100,000` iterations, random 16-byte salt) across both Cloudflare Workers and local Node, plus legacy `$2a$`/`$2b$`/`$2y$` bcrypt verification with automatic transparent upgrade on login.
  - **Session & CSRF Protection**: `HttpOnly` cookie (`admin_session`, with `Secure; SameSite=None; Partitioned` on HTTPS and `SameSite=Lax` on local HTTP), server-side session expiration (`admin_sessions`), per-session `X-CSRF-Token` validation, and Origin/Referer verification.
  - **Rate Limiting**: IP-based brute-force protection on `/api/admin/login` and `/api/admin/setup` (locks for 15 minutes after 5 failed attempts).
  - **Zero Hardcoded Credentials & Zero Public Signup**: Admins are created only via `ADMIN_SETUP_SECRET`-protected initial setup or the CLI helper (`npm run admin:create`).

---

## 2. Cloudflare Deployment & Migration Guide (`tv-series-db`)

Your repository is configured in `wrangler.jsonc` for Cloudflare Workers with Static Assets (`tv-series-web`). No R2 bucket or `R2_PUBLIC_URL` variable is required.

Verify in **Cloudflare Dashboard → Workers & Pages → `tv-series-web` → Settings → Bindings**:
- **D1 Database (Required)**: Variable name `DB` → Database `tv-series-db`

### Step 1: Verify & Apply D1 Migrations on `tv-series-db`

```bash
# Authenticate with Cloudflare
npx wrangler login

# Check current migration status on tv-series-db
npx wrangler d1 migrations list tv-series-db --remote

# Apply all unapplied migrations (safe & non-destructive)
npx wrangler d1 migrations apply tv-series-db --remote
```

### Step 2: Configure Required Secret (`ADMIN_SETUP_SECRET`)

Set a strong secret (`>= 8` characters) for initial browser-based admin setup (if no admin exists in `tv-series-db` yet):

```bash
npx wrangler secret put ADMIN_SETUP_SECRET
```

### Step 3: Create the First Administrator Account

**Option A — Browser Initial Setup (requires `ADMIN_SETUP_SECRET`)**
1. Deploy your updated code and visit `https://tv-series-web.mdabrarkhondokar.workers.dev/admin/login`.
2. When the `admins` table is empty and `ADMIN_SETUP_SECRET` is configured, enter your Setup Secret, Display Name, Email, and Password (min 8 chars).
3. Once the first admin is created, `/api/admin/setup` permanently locks (`403`).

**Option B — CLI SQL Generator for Remote D1**
```bash
npm run admin:create -- --email "you@example.com" --password "YourStrongPassword123!" --name "Site Admin" --sql-only
```
Copy the printed `INSERT INTO admins ...` statement and execute it directly against `tv-series-db`:
```bash
npx wrangler d1 execute tv-series-db --remote --command "<INSERT_STATEMENT>"
```

### Step 4: Build & Deploy

```bash
npm install
npm run build
npx wrangler deploy
```

Or commit and push to `https://github.com/abrar510/TV-Series-Web` to trigger your Cloudflare Workers Git deployment.

---

## 3. Local Development

```bash
cp .env.example .env
# Edit .env and set ADMIN_SETUP_SECRET (min 8 chars) for first-time local setup
npm install
npm run dev
```

To create a local admin via CLI directly into `data/database.sqlite`:

```bash
npm run admin:create -- --email "you@example.com" --password "YourStrongPassword123!" --name "Local Admin"
```

---

## 4. Instant Live Sync (AI Studio Preview -> Live Cloudflare Website)

Because AI Studio Preview writes to local SQLite (`data/database.sqlite`) while your production site (`https://tv-series-web.mdabrarkhondokar.workers.dev`) reads from Cloudflare D1 (`tv-series-db`), an automatic server-to-server Live Sync Bridge is built into `server/routes.ts` and `worker/index.ts` (`POST /api/admin/sync`).

1. Deploy your updated repository and apply D1 migrations (`npx wrangler d1 migrations apply tv-series-db --remote`).
2. Generate a random secret (`>= 16` characters) and store it on your Cloudflare Worker:
   ```bash
   npx wrangler secret put LIVE_SYNC_SECRET
   ```
3. Set the following in AI Studio Environment Variables (or local `.env`):
   - `LIVE_SITE_URL="https://tv-series-web.mdabrarkhondokar.workers.dev"`
   - `LIVE_SYNC_SECRET="<exact-same-secret>"`
4. Every series, season, episode, genre, media URL, and setting you create, edit, or delete in AI Studio immediately syncs live to Cloudflare D1. Use **Sync All Local Data to Live Site** in **Admin Overview** to push existing local items at any time.

