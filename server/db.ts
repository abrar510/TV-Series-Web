import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import fs from 'fs';
import path from 'path';

let dbInstance: SqlJsDatabase | null = null;
const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'database.sqlite');
const MIGRATION_FILE = path.resolve(process.cwd(), 'migrations', '0001_initial_schema.sql');

export async function getDatabase(): Promise<SqlJsDatabase> {
  if (dbInstance) {
    return dbInstance;
  }

  const SQL = await initSqlJs();

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  if (fs.existsSync(DB_FILE)) {
    try {
      const fileBuffer = fs.readFileSync(DB_FILE);
      dbInstance = new SQL.Database(fileBuffer);
    } catch (err) {
      console.error('Error loading existing sqlite file, creating fresh database:', err);
      dbInstance = new SQL.Database();
    }
  } else {
    dbInstance = new SQL.Database();
  }

  // Execute base schema migration
  if (fs.existsSync(MIGRATION_FILE)) {
    const migrationSql = fs.readFileSync(MIGRATION_FILE, 'utf8');
    dbInstance.run(migrationSql);
  }

  // Enforce foreign keys
  dbInstance.run('PRAGMA foreign_keys = ON;');

  // Apply additive schema upgrades safely (mirrors migrations/0002_complete_schema.sql)
  applyAdditiveMigrations(dbInstance);

  // Ensure baseline genres & settings exist (never seeds fake shows or default admin passwords)
  seedBaselines(dbInstance);

  saveDatabase();
  return dbInstance;
}

function getTableColumns(db: SqlJsDatabase, table: string): Set<string> {
  const res = db.exec(`PRAGMA table_info(${table})`);
  const cols = new Set<string>();
  if (res[0]?.values) {
    for (const row of res[0].values) {
      cols.add(String(row[1]));
    }
  }
  return cols;
}

function applyAdditiveMigrations(db: SqlJsDatabase): void {
  const showCols = getTableColumns(db, 'tv_shows');
  if (!showCols.has('content_rating')) {
    db.run("ALTER TABLE tv_shows ADD COLUMN content_rating TEXT DEFAULT 'TV-MA';");
  }

  const epCols = getTableColumns(db, 'episodes');
  if (!epCols.has('language')) {
    db.run("ALTER TABLE episodes ADD COLUMN language TEXT DEFAULT 'English';");
  }
  if (!epCols.has('quality')) {
    db.run("ALTER TABLE episodes ADD COLUMN quality TEXT DEFAULT '1080p';");
  }
  if (!epCols.has('video_sources')) {
    db.run("ALTER TABLE episodes ADD COLUMN video_sources TEXT DEFAULT '[]';");
  }

  const sessCols = getTableColumns(db, 'admin_sessions');
  if (!sessCols.has('csrf_token')) {
    db.run('ALTER TABLE admin_sessions ADD COLUMN csrf_token TEXT;');
  }

  const seasonCols = getTableColumns(db, 'seasons');
  if (!seasonCols.has('all_episodes_count')) {
    db.run('ALTER TABLE seasons ADD COLUMN all_episodes_count TEXT;');
  }
  if (!seasonCols.has('all_episodes_resolution')) {
    db.run('ALTER TABLE seasons ADD COLUMN all_episodes_resolution TEXT;');
  }
  if (!seasonCols.has('all_episodes_language')) {
    db.run('ALTER TABLE seasons ADD COLUMN all_episodes_language TEXT;');
  }
  if (!seasonCols.has('all_episodes_watch_url')) {
    db.run('ALTER TABLE seasons ADD COLUMN all_episodes_watch_url TEXT;');
  }
  if (!seasonCols.has('all_episodes_external_url')) {
    db.run('ALTER TABLE seasons ADD COLUMN all_episodes_external_url TEXT;');
  }
  if (!seasonCols.has('download_link')) {
    db.run('ALTER TABLE seasons ADD COLUMN download_link TEXT;');
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS media_assets (
      id TEXT PRIMARY KEY,
      storage_key TEXT UNIQUE NOT NULL,
      url TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      storage_provider TEXT NOT NULL DEFAULT 'local',
      created_at TEXT NOT NULL
    );
  `);

  db.run('CREATE INDEX IF NOT EXISTS idx_tv_shows_updated ON tv_shows(updated_at);');
  db.run('CREATE INDEX IF NOT EXISTS idx_episodes_order ON episodes(season_id, display_order, episode_number);');
  db.run('CREATE INDEX IF NOT EXISTS idx_media_assets_created ON media_assets(created_at);');
  db.run('CREATE INDEX IF NOT EXISTS idx_admin_sessions_token ON admin_sessions(token);');
  db.run('CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at);');
}

export function saveDatabase(): void {
  if (!dbInstance) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const data = dbInstance.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(DB_FILE, buffer);
  } catch (err) {
    console.error('Failed to save SQLite database to disk:', err);
  }
}

function seedBaselines(db: SqlJsDatabase): void {
  const now = new Date().toISOString();

  // Baseline genres (only if table is empty)
  const genreRes = db.exec('SELECT COUNT(*) as count FROM genres');
  const genreCount = (genreRes[0]?.values[0]?.[0] as number) || 0;

  if (genreCount === 0) {
    const defaultGenres = [
      { id: 'genre-action', name: 'Action', slug: 'action', description: 'High-octane excitement and combat' },
      { id: 'genre-drama', name: 'Drama', slug: 'drama', description: 'Intense narrative and human conflict' },
      { id: 'genre-scifi', name: 'Sci-Fi', slug: 'sci-fi', description: 'Futuristic concepts and interstellar journeys' },
      { id: 'genre-crime', name: 'Crime', slug: 'crime', description: 'Detectives, heists, syndicates and mysteries' },
      { id: 'genre-thriller', name: 'Thriller', slug: 'thriller', description: 'Suspenseful and psychological intrigue' },
      { id: 'genre-fantasy', name: 'Fantasy', slug: 'fantasy', description: 'Mythical realms, magic, and epic lore' },
      { id: 'genre-comedy', name: 'Comedy', slug: 'comedy', description: 'Humor, satire, and lighthearted entertainment' },
      { id: 'genre-mystery', name: 'Mystery', slug: 'mystery', description: 'Puzzles, secrets, and investigations' },
    ];

    for (const g of defaultGenres) {
      db.run('INSERT OR IGNORE INTO genres (id, name, slug, description) VALUES (?, ?, ?, ?)', [
        g.id,
        g.name,
        g.slug,
        g.description,
      ]);
    }
  }

  // Baseline site settings (only missing keys)
  const defaultSettings: Record<string, string> = {
    site_name: 'Spectra TV',
    site_tagline: 'Prestige TV Series & Episodes Catalog',
    site_description: 'Streamlined discovery for modern television series, seasons, trailers, and episode guides.',
    contact_email: 'contact@spectratv.com',
    footer_text: '© 2026 Spectra TV Catalog. All rights reserved.',
    enable_downloads: 'true',
    default_trailer_youtube_id: '',
    primary_accent_color: '#e11d48',
  };

  for (const [key, value] of Object.entries(defaultSettings)) {
    db.run('INSERT OR IGNORE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)', [key, value, now]);
  }
}

// Helper query wrappers for parameterized SQLite operations
export function queryAll<T = any>(db: SqlJsDatabase, sql: string, params: any[] = []): T[] {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const results: T[] = [];
    while (stmt.step()) {
      results.push(stmt.getAsObject() as unknown as T);
    }
    return results;
  } finally {
    stmt.free();
  }
}

export function queryOne<T = any>(db: SqlJsDatabase, sql: string, params: any[] = []): T | null {
  const results = queryAll<T>(db, sql, params);
  return results.length > 0 ? results[0] : null;
}

export function execute(db: SqlJsDatabase, sql: string, params: any[] = []): void {
  db.run(sql, params);
  saveDatabase();
}
