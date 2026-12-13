-- Cloudflare D1 / SQLite Schema Migration: 0002_complete_schema.sql
-- Additive, non-destructive upgrade for existing tv-series-db databases.

PRAGMA foreign_keys = ON;

-- 1. Extend tv_shows with content rating
ALTER TABLE tv_shows ADD COLUMN content_rating TEXT DEFAULT 'TV-MA';

-- 2. Extend episodes with language, quality, and multi-source playback array
ALTER TABLE episodes ADD COLUMN language TEXT DEFAULT 'English';
ALTER TABLE episodes ADD COLUMN quality TEXT DEFAULT '1080p';
ALTER TABLE episodes ADD COLUMN video_sources TEXT DEFAULT '[]';

-- 3. Extend admin_sessions with per-session CSRF token
ALTER TABLE admin_sessions ADD COLUMN csrf_token TEXT;

-- 4. Track uploaded & registered media assets safely (for R2 & library management)
CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  storage_key TEXT UNIQUE NOT NULL,
  url TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_provider TEXT NOT NULL DEFAULT 'r2',
  created_at TEXT NOT NULL
);

-- 5. Performance indexes
CREATE INDEX IF NOT EXISTS idx_tv_shows_updated ON tv_shows(updated_at);
CREATE INDEX IF NOT EXISTS idx_episodes_order ON episodes(season_id, display_order, episode_number);
CREATE INDEX IF NOT EXISTS idx_media_assets_created ON media_assets(created_at);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_token ON admin_sessions(token);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at);

-- 6. Ensure baseline genres exist without overwriting existing customizations
INSERT OR IGNORE INTO genres (id, name, slug, description) VALUES
  ('genre-action', 'Action', 'action', 'High-octane excitement and combat'),
  ('genre-drama', 'Drama', 'drama', 'Intense narrative and human conflict'),
  ('genre-scifi', 'Sci-Fi', 'sci-fi', 'Futuristic concepts and interstellar journeys'),
  ('genre-crime', 'Crime', 'crime', 'Detectives, heists, syndicates and mysteries'),
  ('genre-thriller', 'Thriller', 'thriller', 'Suspenseful and psychological intrigue'),
  ('genre-fantasy', 'Fantasy', 'fantasy', 'Mythical realms, magic, and epic lore'),
  ('genre-comedy', 'Comedy', 'comedy', 'Humor, satire, and lighthearted entertainment'),
  ('genre-mystery', 'Mystery', 'mystery', 'Puzzles, secrets, and investigations');

-- 7. Ensure baseline site settings exist without overwriting existing customizations
INSERT OR IGNORE INTO site_settings (key, value, updated_at) VALUES
  ('site_name', 'Spectra TV', '2026-01-01T00:00:00.000Z'),
  ('site_tagline', 'Prestige TV Series & Episodes Catalog', '2026-01-01T00:00:00.000Z'),
  ('site_description', 'Streamlined discovery for modern television series, seasons, trailers, and episode guides.', '2026-01-01T00:00:00.000Z'),
  ('contact_email', 'contact@spectratv.com', '2026-01-01T00:00:00.000Z'),
  ('footer_text', '© 2026 Spectra TV Catalog. All rights reserved.', '2026-01-01T00:00:00.000Z'),
  ('enable_downloads', 'true', '2026-01-01T00:00:00.000Z'),
  ('default_trailer_youtube_id', '', '2026-01-01T00:00:00.000Z'),
  ('primary_accent_color', '#e11d48', '2026-01-01T00:00:00.000Z');
