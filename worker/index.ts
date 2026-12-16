/**
 * Cloudflare Workers Entry Point
 * Production edge backend using Cloudflare D1 (binding: DB) and optional R2 (binding: MEDIA_BUCKET).
 */
import bcrypt from 'bcryptjs';

export interface D1PreparedStatement {
  bind(...params: any[]): D1PreparedStatement;
  all<T = Record<string, any>>(): Promise<{ results: T[] }>;
  first<T = Record<string, any>>(): Promise<T | null>;
  run(): Promise<{ success: boolean; meta: any }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<any[]>;
  exec(query: string): Promise<any>;
}

export interface R2ObjectBody {
  body: ReadableStream;
  httpMetadata?: { contentType?: string };
  writeHttpMetadata(headers: Headers): void;
}

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: ArrayBuffer | Uint8Array | ReadableStream | string, options?: { httpMetadata?: { contentType?: string } }): Promise<any>;
  delete(key: string): Promise<void>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<any>): void;
  passThroughOnException(): void;
}

export interface Env {
  DB?: D1Database;
  MEDIA_BUCKET?: R2Bucket;
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  ENVIRONMENT?: string;
  ADMIN_SETUP_SECRET?: string;
  LIVE_SYNC_SECRET?: string;
}

interface AdminUser {
  id: string;
  email: string;
  display_name: string;
  role: string;
}

const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const PBKDF2_ITERATIONS = 100_000;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const VALID_STATUSES = new Set(['Ongoing', 'Completed', 'Upcoming']);
const VALID_SOURCE_TYPES = new Set(['embed', 'youtube', 'hls', 'direct']);

// -----------------------------------------------------------------------------
// CRYPTO, COOKIES & SECURITY UTILITIES
// -----------------------------------------------------------------------------

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < arr.length; i++) {
    arr[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return arr;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

function generateId(prefix = 'id'): string {
  return `${prefix}_${randomHex(12)}`;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  if (ba.length !== bb.length) {
    let dummy = 0;
    for (let i = 0; i < ba.length; i++) dummy |= ba[i] ^ ba[i];
    return dummy === -1;
  }
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256$${toHex(salt)}$${toHex(new Uint8Array(derivedBits))}`;
}

async function comparePassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash) return false;
  if (storedHash.startsWith('pbkdf2_sha256$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const salt = fromHex(parts[1]);
    const expectedHex = parts[2];
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const saltCopy = new Uint8Array(salt.byteLength);
    saltCopy.set(salt);
    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltCopy,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    );
    return timingSafeEqualStr(toHex(new Uint8Array(derivedBits)), expectedHex);
  }

  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    return bcrypt.compare(password, storedHash);
  }

  return false;
}

function parseCookies(cookieHeader: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function buildSessionCookie(url: URL, token: string): string {
  const isHttps = url.protocol === 'https:';
  const parts = [`admin_session=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'Max-Age=604800'];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

function buildClearCookie(url: URL): string {
  const isHttps = url.protocol === 'https:';
  const parts = ['admin_session=', 'Path=/', 'HttpOnly', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT'];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

function getClientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0].trim() ||
    'unknown'
  );
}

function isValidSameOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');
  const referer = request.headers.get('Referer');
  const host = (request.headers.get('X-Forwarded-Host') || request.headers.get('Host') || '').split(',')[0].trim().toLowerCase();

  if (!host) return true;
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return true;
}

function normalizeMediaUrl(raw: unknown): string {
  if (!raw || typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:') || lower.startsWith('data:text/html')) {
    return trimmed;
  }
  if (trimmed.startsWith('/api/media/') || trimmed.startsWith('/src/assets/') || trimmed.startsWith('/assets/')) {
    return trimmed;
  }
  if (trimmed.startsWith('//')) {
    trimmed = `https:${trimmed}`;
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/|$)/.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();

    if (host === 'drive.google.com' || host === 'docs.google.com') {
      const fileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
      const id = fileMatch ? fileMatch[1] : parsed.searchParams.get('id');
      if (id && /^[a-zA-Z0-9_-]{10,}$/.test(id)) {
        return `https://lh3.googleusercontent.com/d/${id}`;
      }
    }

    if (host === 'www.dropbox.com' || host === 'dropbox.com') {
      parsed.searchParams.delete('dl');
      parsed.searchParams.set('raw', '1');
      return parsed.toString();
    }

    if (host === 'github.com') {
      const ghMatch = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
      if (ghMatch) {
        return `https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/${ghMatch[3]}`;
      }
    }

    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function isSafeMediaUrl(url: unknown): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = normalizeMediaUrl(url);
  if (!trimmed) return true;
  if (trimmed.startsWith('/api/media/') || trimmed.startsWith('/src/assets/') || trimmed.startsWith('/assets/')) {
    return !trimmed.includes('..');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isSafeExternalUrl(url: unknown): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function parseVideoSources(raw: unknown): Array<{ label: string; type: string; url: string }> {
  let list: any[] = [];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      return [];
    }
  } else if (Array.isArray(raw)) {
    list = raw;
  }

  const sanitized: Array<{ label: string; type: string; url: string }> = [];
  for (const item of list.slice(0, 10)) {
    if (!item || typeof item !== 'object') continue;
    const url = String(item.url || '').trim();
    if (!url || !isSafeExternalUrl(url)) continue;
    const type = VALID_SOURCE_TYPES.has(String(item.type)) ? String(item.type) : 'embed';
    const label = String(item.label || 'Server').trim().slice(0, 40) || 'Server';
    sanitized.push({ label, type, url });
  }
  return sanitized;
}

function hydrateEpisode<T extends Record<string, any>>(ep: T): T & { video_sources: Array<{ label: string; type: string; url: string }> } {
  return {
    ...ep,
    video_sources: parseVideoSources(ep.video_sources),
  };
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function detectImageType(buf: Uint8Array): { mime: string; ext: string } | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mime: 'image/png', ext: 'png' };
  }
  const riff = String.fromCharCode(buf[0], buf[1], buf[2], buf[3]);
  const webp = String.fromCharCode(buf[8], buf[9], buf[10], buf[11]);
  if (riff === 'RIFF' && webp === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function jsonResponse(data: any, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

async function readJsonBody(request: Request): Promise<any> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

// -----------------------------------------------------------------------------
// D1 AUTH & RATE LIMIT HELPERS
// -----------------------------------------------------------------------------

async function checkRateLimit(db: D1Database, ip: string): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  const cutoff = new Date(Date.now() - RATE_LIMIT_WINDOW_MS).toISOString();
  await db.prepare('DELETE FROM login_attempts WHERE attempt_time < ?').bind(cutoff).run();

  const { results } = await db
    .prepare('SELECT id, attempt_time FROM login_attempts WHERE ip_address = ? AND attempt_time >= ? ORDER BY attempt_time DESC')
    .bind(ip, cutoff)
    .all<{ id: string; attempt_time: string }>();

  if (results.length >= MAX_LOGIN_ATTEMPTS) {
    const oldest = new Date(results[results.length - 1].attempt_time).getTime();
    const retryAfterSec = Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - Date.now()) / 1000);
    return { allowed: false, retryAfterSec: Math.max(1, retryAfterSec) };
  }
  return { allowed: true };
}

async function recordFailedAttempt(db: D1Database, ip: string): Promise<void> {
  await db
    .prepare('INSERT INTO login_attempts (id, ip_address, attempt_time) VALUES (?, ?, ?)')
    .bind(generateId('att'), ip, new Date().toISOString())
    .run();
}

async function clearFailedAttempts(db: D1Database, ip: string): Promise<void> {
  await db.prepare('DELETE FROM login_attempts WHERE ip_address = ?').bind(ip).run();
}

async function createSession(
  db: D1Database,
  adminId: string,
  ip: string,
  userAgent: string | null
): Promise<{ token: string; csrfToken: string }> {
  const token = randomHex(32);
  const csrfToken = randomHex(24);
  const id = generateId('sess');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_DURATION_MS).toISOString();

  await db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').bind(now.toISOString()).run();

  try {
    await db
      .prepare(
        'INSERT INTO admin_sessions (id, admin_id, token, csrf_token, ip_address, user_agent, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(id, adminId, token, csrfToken, ip, userAgent, expiresAt, now.toISOString())
      .run();
  } catch {
    // Fallback if 0002 migration has not added csrf_token column yet
    await db
      .prepare(
        'INSERT INTO admin_sessions (id, admin_id, token, ip_address, user_agent, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(id, adminId, token, ip, userAgent, expiresAt, now.toISOString())
      .run();
  }

  return { token, csrfToken };
}

async function authenticateAdmin(
  request: Request,
  db: D1Database
): Promise<{ ok: true; user: AdminUser; csrfToken: string; token: string } | { ok: false; response: Response }> {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const token = cookies.admin_session;
  if (!token) {
    return { ok: false, response: jsonResponse({ error: 'Unauthorized: Admin session required' }, 401) };
  }

  const now = new Date().toISOString();
  let session: {
    id: string;
    admin_id: string;
    csrf_token?: string | null;
    email: string;
    display_name: string;
    role: string;
  } | null = null;

  try {
    session = await db
      .prepare(
        `SELECT s.id, s.admin_id, s.csrf_token, a.email, a.display_name, a.role
         FROM admin_sessions s
         JOIN admins a ON s.admin_id = a.id
         WHERE s.token = ? AND s.expires_at > ?`
      )
      .bind(token, now)
      .first();
  } catch {
    session = await db
      .prepare(
        `SELECT s.id, s.admin_id, a.email, a.display_name, a.role
         FROM admin_sessions s
         JOIN admins a ON s.admin_id = a.id
         WHERE s.token = ? AND s.expires_at > ?`
      )
      .bind(token, now)
      .first();
  }

  if (!session) {
    return { ok: false, response: jsonResponse({ error: 'Unauthorized: Session expired or invalid' }, 401) };
  }

  const csrfToken = session.csrf_token || token.slice(0, 32);

  if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
    if (!isValidSameOrigin(request)) {
      return { ok: false, response: jsonResponse({ error: 'Forbidden: Cross-origin request blocked' }, 403) };
    }
    const headerCsrf = request.headers.get('X-CSRF-Token') || '';
    if (!headerCsrf || !timingSafeEqualStr(headerCsrf, csrfToken)) {
      return { ok: false, response: jsonResponse({ error: 'Forbidden: Missing or invalid CSRF token' }, 403) };
    }
  }

  return {
    ok: true,
    user: {
      id: session.admin_id,
      email: session.email,
      display_name: session.display_name,
      role: session.role,
    },
    csrfToken,
    token,
  };
}

// -----------------------------------------------------------------------------
// SAFE NON-DESTRUCTIVE D1 SCHEMA BOOTSTRAP
// -----------------------------------------------------------------------------

let d1SchemaReady: Promise<void> | null = null;

async function ensureD1Schema(db: D1Database): Promise<void> {
  if (d1SchemaReady) {
    try {
      await d1SchemaReady;
      return;
    } catch {
      d1SchemaReady = null;
    }
  }

  d1SchemaReady = (async () => {
    const { results: existingTables } = await db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (
          'admins', 'admin_sessions', 'login_attempts', 'tv_shows',
          'genres', 'tv_show_genres', 'seasons', 'episodes', 'site_settings', 'media_assets'
        )`
      )
      .all<{ name: string }>();

    const tableSet = new Set((existingTables || []).map((r) => r.name));
    const hasAllTables =
      tableSet.has('admins') &&
      tableSet.has('admin_sessions') &&
      tableSet.has('login_attempts') &&
      tableSet.has('tv_shows') &&
      tableSet.has('genres') &&
      tableSet.has('tv_show_genres') &&
      tableSet.has('seasons') &&
      tableSet.has('episodes') &&
      tableSet.has('site_settings') &&
      tableSet.has('media_assets');

    if (!hasAllTables) {
      const ddlStatements = [
        `CREATE TABLE IF NOT EXISTS admins (
          id TEXT PRIMARY KEY,
          email TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          display_name TEXT NOT NULL,
          role TEXT DEFAULT 'admin',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS admin_sessions (
          id TEXT PRIMARY KEY,
          admin_id TEXT NOT NULL,
          token TEXT UNIQUE NOT NULL,
          ip_address TEXT,
          user_agent TEXT,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          csrf_token TEXT,
          FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
        )`,
        `CREATE TABLE IF NOT EXISTS login_attempts (
          id TEXT PRIMARY KEY,
          ip_address TEXT NOT NULL,
          attempt_time TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS tv_shows (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          slug TEXT UNIQUE NOT NULL,
          original_title TEXT,
          overview TEXT,
          full_description TEXT,
          release_year INTEGER NOT NULL,
          end_year INTEGER,
          status TEXT DEFAULT 'Ongoing',
          content_rating TEXT DEFAULT 'TV-MA',
          country TEXT DEFAULT 'United States',
          language TEXT DEFAULT 'English',
          imdb_rating REAL DEFAULT 0.0,
          seasons_count INTEGER DEFAULT 0,
          episodes_count INTEGER DEFAULT 0,
          cast_members TEXT,
          director TEXT,
          creator TEXT,
          poster_url TEXT,
          backdrop_url TEXT,
          youtube_trailer_id TEXT,
          seo_title TEXT,
          seo_meta_description TEXT,
          keywords TEXT,
          is_featured INTEGER DEFAULT 0,
          is_trending INTEGER DEFAULT 0,
          is_published INTEGER DEFAULT 1,
          view_count INTEGER DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS genres (
          id TEXT PRIMARY KEY,
          name TEXT UNIQUE NOT NULL,
          slug TEXT UNIQUE NOT NULL,
          description TEXT
        )`,
        `CREATE TABLE IF NOT EXISTS tv_show_genres (
          tv_show_id TEXT NOT NULL,
          genre_id TEXT NOT NULL,
          PRIMARY KEY (tv_show_id, genre_id),
          FOREIGN KEY (tv_show_id) REFERENCES tv_shows(id) ON DELETE CASCADE,
          FOREIGN KEY (genre_id) REFERENCES genres(id) ON DELETE CASCADE
        )`,
        `CREATE TABLE IF NOT EXISTS seasons (
          id TEXT PRIMARY KEY,
          tv_show_id TEXT NOT NULL,
          season_number INTEGER NOT NULL,
          title TEXT,
          overview TEXT,
          poster_url TEXT,
          all_episodes_count TEXT,
          all_episodes_resolution TEXT,
          all_episodes_language TEXT,
          all_episodes_watch_url TEXT,
          all_episodes_external_url TEXT,
          download_link TEXT,
          release_date TEXT,
          episode_count INTEGER DEFAULT 0,
          display_order INTEGER DEFAULT 1,
          is_published INTEGER DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (tv_show_id) REFERENCES tv_shows(id) ON DELETE CASCADE,
          UNIQUE (tv_show_id, season_number)
        )`,
        `CREATE TABLE IF NOT EXISTS episodes (
          id TEXT PRIMARY KEY,
          season_id TEXT NOT NULL,
          tv_show_id TEXT NOT NULL,
          episode_number INTEGER NOT NULL,
          season_number INTEGER NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          thumbnail_url TEXT,
          release_date TEXT,
          runtime_minutes INTEGER DEFAULT 45,
          language TEXT DEFAULT 'English',
          quality TEXT DEFAULT '1080p',
          video_source_type TEXT DEFAULT 'embed',
          video_url TEXT,
          external_watch_link TEXT,
          download_link TEXT,
          video_sources TEXT DEFAULT '[]',
          display_order INTEGER DEFAULT 1,
          is_published INTEGER DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (season_id) REFERENCES seasons(id) ON DELETE CASCADE,
          FOREIGN KEY (tv_show_id) REFERENCES tv_shows(id) ON DELETE CASCADE,
          UNIQUE (season_id, episode_number)
        )`,
        `CREATE TABLE IF NOT EXISTS site_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS media_assets (
          id TEXT PRIMARY KEY,
          storage_key TEXT UNIQUE NOT NULL,
          url TEXT NOT NULL,
          filename TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          storage_provider TEXT NOT NULL DEFAULT 'external',
          created_at TEXT NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS idx_tv_shows_slug ON tv_shows(slug)`,
        `CREATE INDEX IF NOT EXISTS idx_tv_shows_published ON tv_shows(is_published)`,
        `CREATE INDEX IF NOT EXISTS idx_tv_shows_featured ON tv_shows(is_featured)`,
        `CREATE INDEX IF NOT EXISTS idx_tv_shows_trending ON tv_shows(is_trending)`,
        `CREATE INDEX IF NOT EXISTS idx_tv_shows_updated ON tv_shows(updated_at)`,
        `CREATE INDEX IF NOT EXISTS idx_seasons_show ON seasons(tv_show_id)`,
        `CREATE INDEX IF NOT EXISTS idx_episodes_season ON episodes(season_id)`,
        `CREATE INDEX IF NOT EXISTS idx_episodes_show ON episodes(tv_show_id)`,
        `CREATE INDEX IF NOT EXISTS idx_episodes_order ON episodes(season_id, display_order, episode_number)`,
        `CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts(ip_address, attempt_time)`,
        `CREATE INDEX IF NOT EXISTS idx_admin_sessions_token ON admin_sessions(token)`,
        `CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at)`,
        `CREATE INDEX IF NOT EXISTS idx_media_assets_created ON media_assets(created_at)`,
      ];
      await db.batch(ddlStatements.map((sql) => db.prepare(sql)));
    }

    const getCols = async (table: string): Promise<Set<string>> => {
      const res = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
      return new Set((res.results || []).map((r) => String(r.name)));
    };

    const [showCols, epCols, sessCols, seasonCols] = await Promise.all([
      getCols('tv_shows'),
      getCols('episodes'),
      getCols('admin_sessions'),
      getCols('seasons'),
    ]);

    const alterStatements: string[] = [];
    if (!showCols.has('content_rating')) {
      alterStatements.push("ALTER TABLE tv_shows ADD COLUMN content_rating TEXT DEFAULT 'TV-MA'");
    }
    if (!epCols.has('language')) {
      alterStatements.push("ALTER TABLE episodes ADD COLUMN language TEXT DEFAULT 'English'");
    }
    if (!epCols.has('quality')) {
      alterStatements.push("ALTER TABLE episodes ADD COLUMN quality TEXT DEFAULT '1080p'");
    }
    if (!epCols.has('video_sources')) {
      alterStatements.push("ALTER TABLE episodes ADD COLUMN video_sources TEXT DEFAULT '[]'");
    }
    if (!sessCols.has('csrf_token')) {
      alterStatements.push('ALTER TABLE admin_sessions ADD COLUMN csrf_token TEXT');
    }
    if (!seasonCols.has('all_episodes_count')) {
      alterStatements.push('ALTER TABLE seasons ADD COLUMN all_episodes_count TEXT');
    }
    if (!seasonCols.has('all_episodes_resolution')) {
      alterStatements.push('ALTER TABLE seasons ADD COLUMN all_episodes_resolution TEXT');
    }
    if (!seasonCols.has('all_episodes_language')) {
      alterStatements.push('ALTER TABLE seasons ADD COLUMN all_episodes_language TEXT');
    }
    if (!seasonCols.has('all_episodes_watch_url')) {
      alterStatements.push('ALTER TABLE seasons ADD COLUMN all_episodes_watch_url TEXT');
    }
    if (!seasonCols.has('all_episodes_external_url')) {
      alterStatements.push('ALTER TABLE seasons ADD COLUMN all_episodes_external_url TEXT');
    }
    if (!seasonCols.has('download_link')) {
      alterStatements.push('ALTER TABLE seasons ADD COLUMN download_link TEXT');
    }
    for (const alterSql of alterStatements) {
      try {
        await db.prepare(alterSql).run();
      } catch (e: any) {
        if (!String(e?.message || '').toLowerCase().includes('duplicate column')) throw e;
      }
    }

    const genreCountRow = await db.prepare('SELECT COUNT(*) as c FROM genres').first<{ c: number }>();
    if ((genreCountRow?.c || 0) === 0) {
      const defaultGenres = [
        ['genre-action', 'Action', 'action', 'High-octane excitement and combat'],
        ['genre-drama', 'Drama', 'drama', 'Intense narrative and human conflict'],
        ['genre-scifi', 'Sci-Fi', 'sci-fi', 'Futuristic concepts and interstellar journeys'],
        ['genre-crime', 'Crime', 'crime', 'Detectives, heists, syndicates and mysteries'],
        ['genre-thriller', 'Thriller', 'thriller', 'Suspenseful and psychological intrigue'],
        ['genre-fantasy', 'Fantasy', 'fantasy', 'Mythical realms, magic, and epic lore'],
        ['genre-comedy', 'Comedy', 'comedy', 'Humor, satire, and lighthearted entertainment'],
        ['genre-mystery', 'Mystery', 'mystery', 'Puzzles, secrets, and investigations'],
      ];
      await db.batch(
        defaultGenres.map((g) =>
          db.prepare('INSERT OR IGNORE INTO genres (id, name, slug, description) VALUES (?, ?, ?, ?)').bind(...g)
        )
      );
    }

    const settingsCountRow = await db.prepare('SELECT COUNT(*) as c FROM site_settings').first<{ c: number }>();
    if ((settingsCountRow?.c || 0) < 8) {
      const now = '2026-01-01T00:00:00.000Z';
      const defaultSettings: Array<[string, string]> = [
        ['site_name', 'Spectra TV'],
        ['site_tagline', 'Prestige TV Series & Episodes Catalog'],
        ['site_description', 'Streamlined discovery for modern television series, seasons, trailers, and episode guides.'],
        ['contact_email', 'contact@spectratv.com'],
        ['footer_text', '© 2026 Spectra TV Catalog. All rights reserved.'],
        ['enable_downloads', 'true'],
        ['default_trailer_youtube_id', ''],
        ['primary_accent_color', '#e11d48'],
      ];
      await db.batch(
        defaultSettings.map(([k, v]) =>
          db
            .prepare('INSERT OR IGNORE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)')
            .bind(k, v, now)
        )
      );
    }
  })();

  try {
    await d1SchemaReady;
  } catch (err) {
    d1SchemaReady = null;
    throw err;
  }
}

// -----------------------------------------------------------------------------
// WORKER ROUTER
// -----------------------------------------------------------------------------

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    const requireDb = async (): Promise<D1Database | Response> => {
      if (!env.DB) {
        return jsonResponse(
          {
            error: "Cloudflare D1 database binding 'DB' is not configured.",
            instruction:
              "Bind your D1 database 'tv-series-db' to variable name 'DB' in Cloudflare Dashboard > Workers & Pages > tv-series-web > Settings > Bindings.",
          },
          503
        );
      }
      await ensureD1Schema(env.DB);
      return env.DB;
    };

    try {
      // =======================================================================
      // SEO: /sitemap.xml & /robots.txt (both root and /api/*)
      // =======================================================================
      if ((pathname === '/sitemap.xml' || pathname === '/api/sitemap.xml') && method === 'GET') {
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;
        const baseUrl = `${url.protocol}//${url.host}`;
        const { results } = await dbOrRes
          .prepare('SELECT slug, updated_at FROM tv_shows WHERE is_published = 1 ORDER BY updated_at DESC')
          .all<{ slug: string; updated_at: string }>();

        let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
        xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
        xml += `  <url>\n    <loc>${baseUrl}/</loc>\n    <changefreq>daily</changefreq>\n    <priority>1.0</priority>\n  </url>\n`;
        xml += `  <url>\n    <loc>${baseUrl}/shows</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>\n`;
        xml += `  <url>\n    <loc>${baseUrl}/genres</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.7</priority>\n  </url>\n`;

        for (const s of results) {
          const date = s.updated_at ? s.updated_at.split('T')[0] : new Date().toISOString().split('T')[0];
          xml += `  <url>\n    <loc>${baseUrl}/tv-show/${encodeURIComponent(s.slug)}</loc>\n    <lastmod>${date}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.9</priority>\n  </url>\n`;
        }
        xml += `</urlset>`;

        return new Response(xml, {
          headers: { 'Content-Type': 'application/xml; charset=utf-8' },
        });
      }

      if ((pathname === '/robots.txt' || pathname === '/api/robots.txt') && method === 'GET') {
        const baseUrl = `${url.protocol}//${url.host}`;
        const txt = `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/admin\n\nSitemap: ${baseUrl}/sitemap.xml\n`;
        return new Response(txt, {
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      // =======================================================================
      // R2 PUBLIC MEDIA DELIVERY: GET /api/media/:key
      // =======================================================================
      if (pathname.startsWith('/api/media/') && method === 'GET') {
        const key = decodeURIComponent(pathname.replace('/api/media/', ''));
        if (!/^[a-zA-Z0-9._-]+$/.test(key)) {
          return jsonResponse({ error: 'Invalid media key' }, 400);
        }
        if (!env.MEDIA_BUCKET) {
          return jsonResponse({ error: 'Cloudflare R2 bucket (MEDIA_BUCKET) is not configured.' }, 503);
        }
        const obj = await env.MEDIA_BUCKET.get(key);
        if (!obj) {
          return jsonResponse({ error: 'Media asset not found' }, 404);
        }
        const headers = new Headers();
        obj.writeHttpMetadata(headers);
        if (!headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/octet-stream');
        }
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        headers.set('X-Content-Type-Options', 'nosniff');
        return new Response(obj.body, { headers });
      }

      // =======================================================================
      // PUBLIC CATALOG ENDPOINTS
      // =======================================================================
      if (pathname === '/api/settings/public' && method === 'GET') {
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;
        const { results } = await dbOrRes.prepare('SELECT key, value FROM site_settings').all<{ key: string; value: string }>();
        const settings: Record<string, string> = {};
        for (const r of results) {
          if (!r.key.includes('secret') && !r.key.includes('token') && !r.key.includes('password')) {
            settings[r.key] = r.value;
          }
        }
        return jsonResponse(settings);
      }

      if (pathname === '/api/genres' && method === 'GET') {
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;
        const { results } = await dbOrRes
          .prepare(
            `SELECT g.id, g.name, g.slug, g.description, COUNT(s.id) as show_count
             FROM genres g
             LEFT JOIN tv_show_genres tsg ON g.id = tsg.genre_id
             LEFT JOIN tv_shows s ON tsg.tv_show_id = s.id AND s.is_published = 1
             GROUP BY g.id
             ORDER BY g.name ASC`
          )
          .all();
        return jsonResponse(results);
      }

      if (pathname === '/api/search' && method === 'GET') {
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;
        const q = (url.searchParams.get('q') || '').trim();
        if (!q || q.length < 2) return jsonResponse([]);
        const term = `%${q}%`;
        const { results } = await dbOrRes
          .prepare(
            `SELECT s.id, s.title, s.slug, s.release_year, s.imdb_rating, s.poster_url, s.backdrop_url, s.overview, s.status, s.seasons_count
             FROM tv_shows s
             WHERE s.is_published = 1 AND (s.title LIKE ? OR s.original_title LIKE ? OR s.cast_members LIKE ? OR s.overview LIKE ?)
             ORDER BY s.imdb_rating DESC, s.view_count DESC
             LIMIT 10`
          )
          .bind(term, term, term, term)
          .all();
        return jsonResponse(results);
      }

      if (pathname === '/api/episodes/recent' && method === 'GET') {
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;
        const limit = Math.min(20, Math.max(1, parseInt(url.searchParams.get('limit') || '10', 10) || 10));
        const { results } = await dbOrRes
          .prepare(
            `SELECT e.id, e.title, e.episode_number, e.season_number, e.runtime_minutes,
                    e.thumbnail_url, e.release_date, e.updated_at,
                    s.title as show_title, s.slug as show_slug, s.poster_url as show_poster_url,
                    s.backdrop_url as show_backdrop_url
             FROM episodes e
             JOIN seasons sea ON e.season_id = sea.id
             JOIN tv_shows s ON e.tv_show_id = s.id
             WHERE e.is_published = 1 AND sea.is_published = 1 AND s.is_published = 1
             ORDER BY e.updated_at DESC, e.created_at DESC
             LIMIT ?`
          )
          .bind(limit)
          .all();
        return jsonResponse(results);
      }

      // Public Shows / Series list: GET /api/shows or /api/series
      if ((pathname === '/api/shows' || pathname === '/api/series') && method === 'GET') {
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;

        const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '18', 10) || 18));
        const offset = (page - 1) * limit;

        const search = (url.searchParams.get('search') || '').trim();
        const genre = (url.searchParams.get('genre') || '').trim();
        const status = (url.searchParams.get('status') || '').trim();
        const yearParam = url.searchParams.get('year');
        const year = yearParam ? parseInt(yearParam, 10) : null;
        const sort = (url.searchParams.get('sort') || 'newest').trim();
        const featured = url.searchParams.get('featured') === 'true';
        const trending = url.searchParams.get('trending') === 'true';

        const whereClauses: string[] = ['s.is_published = 1'];
        const params: any[] = [];

        if (search) {
          whereClauses.push('(s.title LIKE ? OR s.original_title LIKE ? OR s.overview LIKE ? OR s.cast_members LIKE ?)');
          const term = `%${search}%`;
          params.push(term, term, term, term);
        }
        if (status && VALID_STATUSES.has(status)) {
          whereClauses.push('s.status = ?');
          params.push(status);
        }
        if (year && year >= 1900 && year <= 2100) {
          whereClauses.push('s.release_year = ?');
          params.push(year);
        }
        if (featured) whereClauses.push('s.is_featured = 1');
        if (trending) whereClauses.push('s.is_trending = 1');

        let genreJoin = '';
        if (genre) {
          genreJoin = 'JOIN tv_show_genres tsg ON s.id = tsg.tv_show_id JOIN genres g ON tsg.genre_id = g.id';
          whereClauses.push('(g.slug = ? OR g.id = ?)');
          params.push(genre, genre);
        }

        let orderBy = 's.created_at DESC';
        if (sort === 'rating') orderBy = 's.imdb_rating DESC, s.updated_at DESC';
        else if (sort === 'title') orderBy = 's.title ASC';
        else if (sort === 'year') orderBy = 's.release_year DESC, s.created_at DESC';
        else if (sort === 'popular') orderBy = 's.view_count DESC, s.imdb_rating DESC';
        else if (sort === 'updated') orderBy = 's.updated_at DESC';

        const whereSql = `WHERE ${whereClauses.join(' AND ')}`;
        const countRes = await dbOrRes
          .prepare(`SELECT COUNT(DISTINCT s.id) as count FROM tv_shows s ${genreJoin} ${whereSql}`)
          .bind(...params)
          .first<{ count: number }>();
        const total = countRes ? countRes.count : 0;

        const { results: shows } = await dbOrRes
          .prepare(
            `SELECT DISTINCT s.* FROM tv_shows s ${genreJoin} ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
          )
          .bind(...params, limit, offset)
          .all<any>();

        for (const show of shows) {
          const gRes = await dbOrRes
            .prepare(
              `SELECT g.id, g.name, g.slug FROM genres g
               JOIN tv_show_genres tsg ON g.id = tsg.genre_id
               WHERE tsg.tv_show_id = ?`
            )
            .bind(show.id)
            .all();
          show.genres = gRes.results;
        }

        return jsonResponse({
          shows,
          total,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        });
      }

      // Public Show sub-routes & detail: /api/shows/:slug[/seasons|/episodes] or /api/series/:slug[...]
      const showRouteMatch = pathname.match(/^\/api\/(?:shows|series)\/([^/]+)(?:\/(seasons|episodes))?$/);
      if (showRouteMatch && method === 'GET') {
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;
        const slug = decodeURIComponent(showRouteMatch[1]);
        const sub = showRouteMatch[2];

        const show = await dbOrRes
          .prepare('SELECT * FROM tv_shows WHERE slug = ? AND is_published = 1')
          .bind(slug)
          .first<any>();

        if (!show) {
          return jsonResponse({ error: 'TV Show not found' }, 404);
        }

        if (sub === 'seasons') {
          const { results } = await dbOrRes
            .prepare('SELECT * FROM seasons WHERE tv_show_id = ? AND is_published = 1 ORDER BY season_number ASC')
            .bind(show.id)
            .all();
          return jsonResponse(results);
        }

        if (sub === 'episodes') {
          const seasonNum = url.searchParams.get('season') ? parseInt(url.searchParams.get('season')!, 10) : null;
          let sql = 'SELECT * FROM episodes WHERE tv_show_id = ? AND is_published = 1';
          const params: any[] = [show.id];
          if (seasonNum) {
            sql += ' AND season_number = ?';
            params.push(seasonNum);
          }
          sql += ' ORDER BY season_number ASC, display_order ASC, episode_number ASC';
          const { results } = await dbOrRes.prepare(sql).bind(...params).all();
          return jsonResponse(results.map(hydrateEpisode));
        }

        await dbOrRes.prepare('UPDATE tv_shows SET view_count = view_count + 1 WHERE id = ?').bind(show.id).run();

        const genresRes = await dbOrRes
          .prepare(
            `SELECT g.id, g.name, g.slug, g.description FROM genres g
             JOIN tv_show_genres tsg ON g.id = tsg.genre_id
             WHERE tsg.tv_show_id = ?`
          )
          .bind(show.id)
          .all<{ id: string; name: string; slug: string; description: string }>();
        show.genres = genresRes.results;

        const seasonsRes = await dbOrRes
          .prepare('SELECT * FROM seasons WHERE tv_show_id = ? AND is_published = 1 ORDER BY season_number ASC')
          .bind(show.id)
          .all<any>();

        for (const season of seasonsRes.results) {
          const epsRes = await dbOrRes
            .prepare('SELECT * FROM episodes WHERE season_id = ? AND is_published = 1 ORDER BY display_order ASC, episode_number ASC')
            .bind(season.id)
            .all<any>();
          season.episodes = epsRes.results.map(hydrateEpisode);
        }
        show.seasons = seasonsRes.results;

        let related: any[] = [];
        if (genresRes.results.length > 0) {
          const placeholders = genresRes.results.map(() => '?').join(',');
          const genreIds = genresRes.results.map((g) => g.id);
          const relRes = await dbOrRes
            .prepare(
              `SELECT DISTINCT s.id, s.title, s.slug, s.release_year, s.imdb_rating, s.poster_url, s.backdrop_url, s.status, s.seasons_count
               FROM tv_shows s
               JOIN tv_show_genres tsg ON s.id = tsg.tv_show_id
               WHERE tsg.genre_id IN (${placeholders}) AND s.id != ? AND s.is_published = 1
               ORDER BY s.imdb_rating DESC
               LIMIT 6`
            )
            .bind(...genreIds, show.id)
            .all();
          related = relRes.results;
        }
        show.related = related;

        return jsonResponse(show);
      }

      // =======================================================================
      // ADMIN AUTHENTICATION ENDPOINTS
      // =======================================================================
      if (pathname === '/api/admin/setup-status' && method === 'GET') {
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;
        const row = await dbOrRes.prepare('SELECT COUNT(*) as count FROM admins').first<{ count: number }>();
        const count = row ? row.count : 0;
        const setupSecret = (env.ADMIN_SETUP_SECRET || '').trim();
        return jsonResponse({
          needsSetup: count === 0,
          adminCount: count,
          setupSecretConfigured: setupSecret.length >= 8,
        });
      }

      if (pathname === '/api/admin/setup' && method === 'POST') {
        if (!isValidSameOrigin(request)) {
          return jsonResponse({ error: 'Forbidden: Cross-origin request blocked' }, 403);
        }
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;

        const row = await dbOrRes.prepare('SELECT COUNT(*) as count FROM admins').first<{ count: number }>();
        if ((row?.count || 0) > 0) {
          return jsonResponse({ error: 'Initial administrator already exists. Public registration is disabled.' }, 403);
        }

        const expectedSecret = (env.ADMIN_SETUP_SECRET || '').trim();
        if (expectedSecret.length < 8) {
          return jsonResponse(
            {
              error: 'Initial admin setup is locked until ADMIN_SETUP_SECRET (min 8 chars) is configured in Worker Secrets.',
            },
            503
          );
        }

        const ip = getClientIp(request);
        const rateCheck = await checkRateLimit(dbOrRes, ip);
        if (!rateCheck.allowed) {
          return jsonResponse(
            {
              error: `Too many failed setup attempts. Retry in ${rateCheck.retryAfterSec} seconds.`,
              retryAfter: rateCheck.retryAfterSec,
            },
            429
          );
        }

        const body = await readJsonBody(request);
        const { setupSecret, email, password, display_name } = body || {};

        if (!setupSecret || typeof setupSecret !== 'string' || !timingSafeEqualStr(setupSecret.trim(), expectedSecret)) {
          await recordFailedAttempt(dbOrRes, ip);
          return jsonResponse({ error: 'Invalid setup secret token.' }, 403);
        }
        if (!email || typeof email !== 'string' || !email.includes('@')) {
          return jsonResponse({ error: 'A valid email address is required.' }, 400);
        }
        if (!password || typeof password !== 'string' || password.length < 8) {
          return jsonResponse({ error: 'Password must be at least 8 characters long.' }, 400);
        }

        await clearFailedAttempts(dbOrRes, ip);

        const name = String(display_name || '').trim() || 'System Administrator';
        const passwordHash = await hashPassword(password);
        const adminId = generateId('adm');
        const now = new Date().toISOString();
        const normalizedEmail = email.toLowerCase().trim();

        await dbOrRes
          .prepare('INSERT INTO admins (id, email, password_hash, display_name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(adminId, normalizedEmail, passwordHash, name, 'superadmin', now, now)
          .run();

        const { token, csrfToken } = await createSession(dbOrRes, adminId, ip, request.headers.get('User-Agent'));

        return jsonResponse(
          {
            success: true,
            csrfToken,
            user: {
              id: adminId,
              email: normalizedEmail,
              display_name: name,
              role: 'superadmin',
            },
          },
          200,
          { 'Set-Cookie': buildSessionCookie(url, token) }
        );
      }

      if (pathname === '/api/admin/login' && method === 'POST') {
        if (!isValidSameOrigin(request)) {
          return jsonResponse({ error: 'Forbidden: Cross-origin request blocked' }, 403);
        }
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;

        const ip = getClientIp(request);
        const rateCheck = await checkRateLimit(dbOrRes, ip);
        if (!rateCheck.allowed) {
          return jsonResponse(
            {
              error: `Too many failed login attempts. Account temporarily locked. Please retry in ${rateCheck.retryAfterSec} seconds.`,
              retryAfter: rateCheck.retryAfterSec,
            },
            429
          );
        }

        const body = await readJsonBody(request);
        const { email, password } = body || {};
        if (!email || typeof email !== 'string' || !password || typeof password !== 'string') {
          return jsonResponse({ error: 'Email and password are required' }, 400);
        }

        const admin = await dbOrRes
          .prepare('SELECT id, email, password_hash, display_name, role FROM admins WHERE email = ?')
          .bind(email.toLowerCase().trim())
          .first<{ id: string; email: string; password_hash: string; display_name: string; role: string }>();

        if (!admin) {
          await recordFailedAttempt(dbOrRes, ip);
          return jsonResponse({ error: 'Invalid email or password' }, 401);
        }

        const valid = await comparePassword(password, admin.password_hash);
        if (!valid) {
          await recordFailedAttempt(dbOrRes, ip);
          return jsonResponse({ error: 'Invalid email or password' }, 401);
        }

        if (!admin.password_hash.startsWith('pbkdf2_sha256$')) {
          const upgradedHash = await hashPassword(password);
          await dbOrRes
            .prepare('UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?')
            .bind(upgradedHash, new Date().toISOString(), admin.id)
            .run();
        }

        await clearFailedAttempts(dbOrRes, ip);
        const { token, csrfToken } = await createSession(dbOrRes, admin.id, ip, request.headers.get('User-Agent'));

        return jsonResponse(
          {
            success: true,
            csrfToken,
            user: {
              id: admin.id,
              email: admin.email,
              display_name: admin.display_name,
              role: admin.role,
            },
          },
          200,
          { 'Set-Cookie': buildSessionCookie(url, token) }
        );
      }

      if (pathname === '/api/admin/logout' && method === 'POST') {
        if (env.DB) {
          const cookies = parseCookies(request.headers.get('Cookie'));
          if (cookies.admin_session) {
            try {
              await env.DB.prepare('DELETE FROM admin_sessions WHERE token = ?').bind(cookies.admin_session).run();
            } catch {}
          }
        }
        return jsonResponse({ success: true, message: 'Logged out successfully' }, 200, {
          'Set-Cookie': buildClearCookie(url),
        });
      }

      // =======================================================================
      // SERVER-TO-SERVER LIVE SYNC ENDPOINT (Protected by LIVE_SYNC_SECRET)
      // =======================================================================
      if (pathname === '/api/admin/sync' && method === 'POST') {
        const expectedSyncSecret = (env.LIVE_SYNC_SECRET || '').trim();
        if (expectedSyncSecret.length < 16) {
          return jsonResponse(
            {
              error: 'Live sync is not enabled on this Cloudflare Worker. Configure LIVE_SYNC_SECRET (min 16 chars) in Worker Secrets.',
            },
            503
          );
        }

        const providedSecret = (request.headers.get('X-Sync-Secret') || '').trim();
        if (!providedSecret || !timingSafeEqualStr(providedSecret, expectedSyncSecret)) {
          return jsonResponse({ error: 'Unauthorized: Invalid sync secret' }, 401);
        }

        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;

        const body = await readJsonBody(request);
        const action = String(body?.action || '').trim();
        const now = new Date().toISOString();

        const upsertGenreRow = async (g: any) => {
          if (!g?.id || !g?.name) return;
          const gSlug = g.slug ? slugify(String(g.slug)) : slugify(String(g.name));
          if (!gSlug) return;
          const dup = await dbOrRes
            .prepare('SELECT id FROM genres WHERE (slug = ? OR name = ?) AND id != ?')
            .bind(gSlug, String(g.name).trim(), String(g.id))
            .first<{ id: string }>();
          const targetSlug = dup ? `${gSlug}-${String(g.id).slice(-4)}` : gSlug;
          const targetName = dup ? `${String(g.name).trim()} (${String(g.id).slice(-4)})` : String(g.name).trim();
          await dbOrRes
            .prepare(
              `INSERT INTO genres (id, name, slug, description)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET name = excluded.name, slug = excluded.slug, description = excluded.description`
            )
            .bind(String(g.id), targetName, targetSlug, String(g.description || '').trim())
            .run();
        };

        const upsertShowRow = async (s: any, genreIds?: string[]) => {
          if (!s?.id || !s?.title) return;
          if (!isSafeMediaUrl(s.poster_url) || !isSafeMediaUrl(s.backdrop_url)) {
            throw new Error('Unsafe poster or backdrop URL');
          }
          const baseSlug = s.slug ? slugify(String(s.slug)) : slugify(String(s.title));
          let finalSlug = baseSlug || `show-${Date.now()}`;
          const dup = await dbOrRes
            .prepare('SELECT id FROM tv_shows WHERE slug = ? AND id != ?')
            .bind(finalSlug, String(s.id))
            .first<{ id: string }>();
          if (dup) {
            finalSlug = `${finalSlug}-${String(s.id).slice(-4)}`;
          }
          const showStatus = VALID_STATUSES.has(s.status) ? s.status : 'Ongoing';
          const releaseYear = Math.min(2100, Math.max(1900, parseInt(s.release_year, 10) || new Date().getFullYear()));
          const endYear = s.end_year ? Math.min(2100, Math.max(1900, parseInt(s.end_year, 10))) : null;
          const imdbRating = Math.min(10, Math.max(0, parseFloat(s.imdb_rating) || 0.0));

          await dbOrRes
            .prepare(
              `INSERT INTO tv_shows (
                id, title, slug, original_title, overview, full_description, release_year, end_year,
                status, content_rating, country, language, imdb_rating, seasons_count, episodes_count, cast_members,
                director, creator, poster_url, backdrop_url, youtube_trailer_id, seo_title,
                seo_meta_description, keywords, is_featured, is_trending, is_published, view_count, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                title = excluded.title, slug = excluded.slug, original_title = excluded.original_title,
                overview = excluded.overview, full_description = excluded.full_description,
                release_year = excluded.release_year, end_year = excluded.end_year, status = excluded.status,
                content_rating = excluded.content_rating, country = excluded.country, language = excluded.language,
                imdb_rating = excluded.imdb_rating, cast_members = excluded.cast_members,
                director = excluded.director, creator = excluded.creator,
                poster_url = excluded.poster_url, backdrop_url = excluded.backdrop_url,
                youtube_trailer_id = excluded.youtube_trailer_id, seo_title = excluded.seo_title,
                seo_meta_description = excluded.seo_meta_description, keywords = excluded.keywords,
                is_featured = excluded.is_featured, is_trending = excluded.is_trending,
                is_published = excluded.is_published, updated_at = excluded.updated_at`
            )
            .bind(
              String(s.id),
              String(s.title).trim(),
              finalSlug,
              String(s.original_title || s.title).trim(),
              String(s.overview || '').trim(),
              String(s.full_description || '').trim(),
              releaseYear,
              endYear,
              showStatus,
              String(s.content_rating || 'TV-MA').trim() || 'TV-MA',
              String(s.country || 'United States').trim(),
              String(s.language || 'English').trim(),
              imdbRating,
              parseInt(s.seasons_count, 10) || 0,
              parseInt(s.episodes_count, 10) || 0,
              String(s.cast_members || '').trim(),
              String(s.director || '').trim(),
              String(s.creator || '').trim(),
              normalizeMediaUrl(s.poster_url),
              normalizeMediaUrl(s.backdrop_url),
              String(s.youtube_trailer_id || '').trim(),
              String(s.seo_title || s.title).trim(),
              String(s.seo_meta_description || s.overview || '').trim(),
              String(s.keywords || '').trim(),
              s.is_featured ? 1 : 0,
              s.is_trending ? 1 : 0,
              s.is_published ? 1 : 0,
              parseInt(s.view_count, 10) || 0,
              String(s.created_at || now),
              String(s.updated_at || now)
            )
            .run();

          if (Array.isArray(genreIds)) {
            await dbOrRes.prepare('DELETE FROM tv_show_genres WHERE tv_show_id = ?').bind(String(s.id)).run();
            for (const gId of genreIds) {
              if (typeof gId === 'string' && gId) {
                await dbOrRes
                  .prepare('INSERT OR IGNORE INTO tv_show_genres (tv_show_id, genre_id) VALUES (?, ?)')
                  .bind(String(s.id), gId)
                  .run();
              }
            }
          }
        };

        const recomputeShowCounts = async (showId: string) => {
          const sCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM seasons WHERE tv_show_id = ?').bind(showId).first<{ c: number }>())?.c || 0;
          const eCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes WHERE tv_show_id = ?').bind(showId).first<{ c: number }>())?.c || 0;
          await dbOrRes
            .prepare('UPDATE tv_shows SET seasons_count = ?, episodes_count = ?, updated_at = ? WHERE id = ?')
            .bind(sCount, eCount, now, showId)
            .run();
        };

        const upsertSeasonRow = async (sea: any) => {
          if (!sea?.id || !sea?.tv_show_id) return;
          if (
            !isSafeMediaUrl(sea.poster_url) ||
            !isSafeExternalUrl(sea.all_episodes_watch_url) ||
            !isSafeExternalUrl(sea.all_episodes_external_url) ||
            !isSafeExternalUrl(sea.download_link)
          ) {
            throw new Error('Unsafe season URL');
          }
          const sNum = Math.max(1, parseInt(sea.season_number, 10) || 1);
          await dbOrRes
            .prepare(
              `INSERT INTO seasons (
                id, tv_show_id, season_number, title, overview, poster_url,
                all_episodes_count, all_episodes_resolution, all_episodes_language, all_episodes_watch_url, all_episodes_external_url, download_link, release_date,
                episode_count, display_order, is_published, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                season_number = excluded.season_number, title = excluded.title, overview = excluded.overview,
                poster_url = excluded.poster_url, all_episodes_count = excluded.all_episodes_count,
                all_episodes_resolution = excluded.all_episodes_resolution, all_episodes_language = excluded.all_episodes_language,
                all_episodes_watch_url = excluded.all_episodes_watch_url,
                all_episodes_external_url = excluded.all_episodes_external_url, download_link = excluded.download_link,
                release_date = excluded.release_date, display_order = excluded.display_order,
                is_published = excluded.is_published, updated_at = excluded.updated_at`
            )
            .bind(
              String(sea.id),
              String(sea.tv_show_id),
              sNum,
              String(sea.title || `Season ${sNum}`).trim(),
              String(sea.overview || '').trim(),
              normalizeMediaUrl(sea.poster_url),
              String(sea.all_episodes_count ?? '').trim().slice(0, 80),
              String(sea.all_episodes_resolution ?? '').trim().slice(0, 60),
              String(sea.all_episodes_language ?? '').trim().slice(0, 80),
              String(sea.all_episodes_watch_url || '').trim(),
              String(sea.all_episodes_external_url || '').trim(),
              String(sea.download_link || '').trim(),
              String(sea.release_date || '').trim(),
              parseInt(sea.episode_count, 10) || 0,
              parseInt(sea.display_order, 10) || sNum,
              sea.is_published ? 1 : 0,
              String(sea.created_at || now),
              String(sea.updated_at || now)
            )
            .run();
          await dbOrRes.prepare('UPDATE episodes SET season_number = ? WHERE season_id = ?').bind(sNum, String(sea.id)).run();
          await recomputeShowCounts(String(sea.tv_show_id));
        };

        const upsertEpisodeRow = async (ep: any) => {
          if (!ep?.id || !ep?.season_id || !ep?.tv_show_id) return;
          if (
            !isSafeMediaUrl(ep.thumbnail_url) ||
            !isSafeExternalUrl(ep.video_url) ||
            !isSafeExternalUrl(ep.external_watch_link) ||
            !isSafeExternalUrl(ep.download_link)
          ) {
            throw new Error('Unsafe episode URL');
          }
          const epNum = Math.max(1, parseInt(ep.episode_number, 10) || 1);
          const sNum = Math.max(1, parseInt(ep.season_number, 10) || 1);
          const sourceType = VALID_SOURCE_TYPES.has(ep.video_source_type) ? ep.video_source_type : 'embed';
          const sanitizedSources = parseVideoSources(ep.video_sources);
          await dbOrRes
            .prepare(
              `INSERT INTO episodes (
                id, season_id, tv_show_id, episode_number, season_number, title, description,
                thumbnail_url, release_date, runtime_minutes, video_source_type, video_url,
                external_watch_link, download_link, language, quality, video_sources,
                display_order, is_published, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                episode_number = excluded.episode_number, season_number = excluded.season_number,
                title = excluded.title, description = excluded.description,
                thumbnail_url = excluded.thumbnail_url, release_date = excluded.release_date,
                runtime_minutes = excluded.runtime_minutes, video_source_type = excluded.video_source_type,
                video_url = excluded.video_url, external_watch_link = excluded.external_watch_link,
                download_link = excluded.download_link, language = excluded.language,
                quality = excluded.quality, video_sources = excluded.video_sources,
                display_order = excluded.display_order, is_published = excluded.is_published,
                updated_at = excluded.updated_at`
            )
            .bind(
              String(ep.id),
              String(ep.season_id),
              String(ep.tv_show_id),
              epNum,
              sNum,
              String(ep.title || `Episode ${epNum}`).trim(),
              String(ep.description || '').trim(),
              normalizeMediaUrl(ep.thumbnail_url),
              String(ep.release_date || '').trim(),
              Math.max(1, parseInt(ep.runtime_minutes, 10) || 45),
              sourceType,
              String(ep.video_url || '').trim(),
              String(ep.external_watch_link || '').trim(),
              String(ep.download_link || '').trim(),
              String(ep.language || 'English').trim() || 'English',
              String(ep.quality || '1080p').trim() || '1080p',
              JSON.stringify(sanitizedSources),
              parseInt(ep.display_order, 10) || epNum,
              ep.is_published ? 1 : 0,
              String(ep.created_at || now),
              String(ep.updated_at || now)
            )
            .run();
          const seaCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes WHERE season_id = ?').bind(String(ep.season_id)).first<{ c: number }>())?.c || 0;
          await dbOrRes.prepare('UPDATE seasons SET episode_count = ?, updated_at = ? WHERE id = ?').bind(seaCount, now, String(ep.season_id)).run();
          await recomputeShowCounts(String(ep.tv_show_id));
        };

        try {
          if (action === 'upsert_genre') {
            await upsertGenreRow(body.genre);
          } else if (action === 'delete_genre' && body?.id) {
            await dbOrRes.prepare('DELETE FROM genres WHERE id = ?').bind(String(body.id)).run();
          } else if (action === 'upsert_show') {
            await upsertShowRow(body.show, body.genre_ids);
            await recomputeShowCounts(String(body.show?.id || ''));
          } else if (action === 'delete_show' && body?.id) {
            await dbOrRes.prepare('DELETE FROM tv_shows WHERE id = ?').bind(String(body.id)).run();
          } else if (action === 'upsert_season') {
            await upsertSeasonRow(body.season);
          } else if (action === 'delete_season' && body?.id) {
            const seasonRow = await dbOrRes.prepare('SELECT tv_show_id FROM seasons WHERE id = ?').bind(String(body.id)).first<{ tv_show_id: string }>();
            await dbOrRes.prepare('DELETE FROM seasons WHERE id = ?').bind(String(body.id)).run();
            const targetShowId = seasonRow?.tv_show_id || body.tv_show_id;
            if (targetShowId) await recomputeShowCounts(String(targetShowId));
          } else if (action === 'upsert_episode') {
            await upsertEpisodeRow(body.episode);
          } else if (action === 'delete_episode' && body?.id) {
            const epRow = await dbOrRes.prepare('SELECT season_id, tv_show_id FROM episodes WHERE id = ?').bind(String(body.id)).first<{ season_id: string; tv_show_id: string }>();
            await dbOrRes.prepare('DELETE FROM episodes WHERE id = ?').bind(String(body.id)).run();
            const targetSeasonId = epRow?.season_id || body.season_id;
            const targetShowId = epRow?.tv_show_id || body.tv_show_id;
            if (targetSeasonId) {
              const seaCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes WHERE season_id = ?').bind(String(targetSeasonId)).first<{ c: number }>())?.c || 0;
              await dbOrRes.prepare('UPDATE seasons SET episode_count = ?, updated_at = ? WHERE id = ?').bind(seaCount, now, String(targetSeasonId)).run();
            }
            if (targetShowId) await recomputeShowCounts(String(targetShowId));
          } else if (action === 'reorder_episodes' && body?.season_id && Array.isArray(body?.orderedIds)) {
            const stmts = body.orderedIds.map((epId: any, idx: number) =>
              dbOrRes
                .prepare('UPDATE episodes SET display_order = ?, updated_at = ? WHERE id = ? AND season_id = ?')
                .bind(idx + 1, now, String(epId), String(body.season_id))
            );
            if (stmts.length > 0) await dbOrRes.batch(stmts);
          } else if (action === 'upsert_settings' && body?.settings && typeof body.settings === 'object') {
            for (const [k, v] of Object.entries(body.settings)) {
              if (!/^[a-z0-9_]{1,64}$/i.test(k)) continue;
              if (k.includes('secret') || k.includes('password') || k.includes('token')) continue;
              await dbOrRes
                .prepare(
                  `INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)
                   ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
                )
                .bind(k, String(v ?? ''), now)
                .run();
            }
          } else if (action === 'upsert_media' && body?.asset?.id && body?.asset?.url) {
            const a = body.asset;
            if (!isSafeExternalUrl(a.url)) throw new Error('Unsafe media URL');
            await dbOrRes
              .prepare(
                `INSERT INTO media_assets (id, storage_key, url, filename, mime_type, size_bytes, storage_provider, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET url = excluded.url, filename = excluded.filename`
              )
              .bind(
                String(a.id),
                String(a.storage_key || `ext_${a.id}`),
                normalizeMediaUrl(a.url),
                String(a.filename || 'external-image').slice(0, 120),
                String(a.mime_type || 'image/external'),
                parseInt(a.size_bytes, 10) || 0,
                'external',
                String(a.created_at || now)
              )
              .run();
          } else if (action === 'delete_media' && body?.id) {
            await dbOrRes.prepare('DELETE FROM media_assets WHERE id = ?').bind(String(body.id)).run();
          } else if (action === 'full_snapshot' && body?.data) {
            const d = body.data;
            if (Array.isArray(d.genres)) {
              for (const g of d.genres) await upsertGenreRow(g);
            }
            if (Array.isArray(d.shows)) {
              const showGenreMap = new Map<string, string[]>();
              if (Array.isArray(d.showGenres)) {
                for (const sg of d.showGenres) {
                  if (sg?.tv_show_id && sg?.genre_id) {
                    const arr = showGenreMap.get(sg.tv_show_id) || [];
                    arr.push(sg.genre_id);
                    showGenreMap.set(sg.tv_show_id, arr);
                  }
                }
              }
              for (const s of d.shows) {
                await upsertShowRow(s, showGenreMap.get(s.id) || []);
              }
            }
            if (Array.isArray(d.seasons)) {
              for (const sea of d.seasons) await upsertSeasonRow(sea);
            }
            if (Array.isArray(d.episodes)) {
              for (const ep of d.episodes) await upsertEpisodeRow(ep);
            }
            if (d.settings && typeof d.settings === 'object') {
              for (const [k, v] of Object.entries(d.settings)) {
                if (!/^[a-z0-9_]{1,64}$/i.test(k)) continue;
                if (k.includes('secret') || k.includes('password') || k.includes('token')) continue;
                await dbOrRes
                  .prepare(
                    `INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
                  )
                  .bind(k, String(v ?? ''), now)
                  .run();
              }
            }
            if (Array.isArray(d.mediaAssets)) {
              for (const a of d.mediaAssets) {
                if (a?.id && isSafeExternalUrl(a.url)) {
                  await dbOrRes
                    .prepare(
                      `INSERT INTO media_assets (id, storage_key, url, filename, mime_type, size_bytes, storage_provider, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(id) DO UPDATE SET url = excluded.url, filename = excluded.filename`
                    )
                    .bind(
                      String(a.id),
                      String(a.storage_key || `ext_${a.id}`),
                      normalizeMediaUrl(a.url),
                      String(a.filename || 'external-image').slice(0, 120),
                      String(a.mime_type || 'image/external'),
                      parseInt(a.size_bytes, 10) || 0,
                      'external',
                      String(a.created_at || now)
                    )
                    .run();
                }
              }
            }
          } else {
            return jsonResponse({ error: `Unsupported sync action: ${action}` }, 400);
          }
          return jsonResponse({ success: true, action });
        } catch (syncErr: any) {
          return jsonResponse({ error: syncErr?.message || 'Sync operation failed' }, 400);
        }
      }

      // =======================================================================
      // PROTECTED ADMIN ROUTES
      // =======================================================================
      if (pathname.startsWith('/api/admin/')) {
        const dbOrRes = await requireDb();
        if (dbOrRes instanceof Response) return dbOrRes;

        const auth = await authenticateAdmin(request, dbOrRes);
        if (auth.ok === false) return auth.response;
        const adminUser = auth.user;
        const csrfToken = auth.csrfToken;
        const sessionToken = auth.token;

        // GET /api/admin/me
        if (pathname === '/api/admin/me' && method === 'GET') {
          return jsonResponse({ user: adminUser, csrfToken });
        }

        // GET /api/admin/sync-status
        if (pathname === '/api/admin/sync-status' && method === 'GET') {
          return jsonResponse({
            mode: 'direct-d1',
            configured: true,
            syncEndpointReady: (env.LIVE_SYNC_SECRET || '').trim().length >= 16,
          });
        }

        // POST /api/admin/change-password
        if (pathname === '/api/admin/change-password' && method === 'POST') {
          const body = await readJsonBody(request);
          const { currentPassword, newPassword } = body || {};
          if (!currentPassword || !newPassword || typeof newPassword !== 'string' || newPassword.length < 8) {
            return jsonResponse({ error: 'New password must be at least 8 characters long.' }, 400);
          }

          const admin = await dbOrRes
            .prepare('SELECT password_hash FROM admins WHERE id = ?')
            .bind(adminUser.id)
            .first<{ password_hash: string }>();
          if (!admin) return jsonResponse({ error: 'Admin record not found' }, 404);

          const matches = await comparePassword(String(currentPassword), admin.password_hash);
          if (!matches) return jsonResponse({ error: 'Current password does not match.' }, 400);

          const newHash = await hashPassword(newPassword);
          await dbOrRes
            .prepare('UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?')
            .bind(newHash, new Date().toISOString(), adminUser.id)
            .run();

          await dbOrRes
            .prepare('DELETE FROM admin_sessions WHERE admin_id = ? AND token != ?')
            .bind(adminUser.id, sessionToken)
            .run();

          return jsonResponse({ success: true, message: 'Password updated successfully' });
        }

        // GET /api/admin/stats & /api/admin/dashboard
        if ((pathname === '/api/admin/stats' || pathname === '/api/admin/dashboard') && method === 'GET') {
          const totalShows = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM tv_shows').first<{ c: number }>())?.c || 0;
          const publishedShows = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM tv_shows WHERE is_published = 1').first<{ c: number }>())?.c || 0;
          const draftShows = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM tv_shows WHERE is_published = 0').first<{ c: number }>())?.c || 0;
          const totalSeasons = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM seasons').first<{ c: number }>())?.c || 0;
          const totalEpisodes = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes').first<{ c: number }>())?.c || 0;
          const totalGenres = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM genres').first<{ c: number }>())?.c || 0;
          let totalMedia = 0;
          try {
            totalMedia = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM media_assets').first<{ c: number }>())?.c || 0;
          } catch {}

          const { results: recentlyUpdated } = await dbOrRes
            .prepare('SELECT id, title, slug, is_published, imdb_rating, updated_at FROM tv_shows ORDER BY updated_at DESC LIMIT 5')
            .all();

          return jsonResponse({
            totalShows,
            publishedShows,
            draftShows,
            totalSeasons,
            totalEpisodes,
            totalGenres,
            totalMedia,
            recentlyUpdated,
          });
        }

        // GET /api/admin/shows & /api/admin/series
        if ((pathname === '/api/admin/shows' || pathname === '/api/admin/series') && method === 'GET') {
          const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
          const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
          const offset = (page - 1) * limit;
          const search = (url.searchParams.get('search') || '').trim();
          const status = (url.searchParams.get('status') || '').trim();
          const publication = url.searchParams.get('publication') || '';

          const whereClauses: string[] = [];
          const params: any[] = [];
          if (search) {
            whereClauses.push('(title LIKE ? OR slug LIKE ? OR cast_members LIKE ?)');
            const term = `%${search}%`;
            params.push(term, term, term);
          }
          if (status && VALID_STATUSES.has(status)) {
            whereClauses.push('status = ?');
            params.push(status);
          }
          if (publication === 'published') whereClauses.push('is_published = 1');
          else if (publication === 'draft') whereClauses.push('is_published = 0');

          const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
          const countRes = await dbOrRes
            .prepare(`SELECT COUNT(*) as count FROM tv_shows ${whereSql}`)
            .bind(...params)
            .first<{ count: number }>();
          const total = countRes ? countRes.count : 0;

          const { results: shows } = await dbOrRes
            .prepare(
              `SELECT id, title, slug, original_title, release_year, end_year, status, content_rating, imdb_rating,
                      seasons_count, episodes_count, poster_url, backdrop_url, is_featured, is_trending, is_published,
                      view_count, created_at, updated_at
               FROM tv_shows ${whereSql} ORDER BY updated_at DESC LIMIT ? OFFSET ?`
            )
            .bind(...params, limit, offset)
            .all<any>();

          for (const show of shows) {
            const gRes = await dbOrRes
              .prepare(
                `SELECT g.id, g.name, g.slug FROM genres g
                 JOIN tv_show_genres tsg ON g.id = tsg.genre_id
                 WHERE tsg.tv_show_id = ?`
              )
              .bind(show.id)
              .all();
            show.genres = gRes.results;
          }

          return jsonResponse({
            shows,
            total,
            page,
            limit,
            totalPages: Math.max(1, Math.ceil(total / limit)),
          });
        }

        // POST /api/admin/shows & /api/admin/series
        if ((pathname === '/api/admin/shows' || pathname === '/api/admin/series') && method === 'POST') {
          const body = await readJsonBody(request);
          if (!body?.title || typeof body.title !== 'string' || !body.title.trim()) {
            return jsonResponse({ error: 'Series title is required' }, 400);
          }
          if (!isSafeMediaUrl(body.poster_url) || !isSafeMediaUrl(body.backdrop_url)) {
            return jsonResponse({ error: 'Poster and backdrop URLs must use http://, https://, or /api/media/ paths.' }, 400);
          }

          const status = VALID_STATUSES.has(body.status) ? body.status : 'Ongoing';
          const releaseYear = Math.min(2100, Math.max(1900, parseInt(body.release_year, 10) || new Date().getFullYear()));
          const endYear = body.end_year ? Math.min(2100, Math.max(1900, parseInt(body.end_year, 10))) : null;
          const imdbRating = Math.min(10, Math.max(0, parseFloat(body.imdb_rating) || 0.0));

          let slug = body.slug ? slugify(String(body.slug)) : slugify(body.title);
          if (!slug) slug = `show-${Date.now()}`;
          const existing = await dbOrRes.prepare('SELECT id FROM tv_shows WHERE slug = ?').bind(slug).first();
          if (existing) slug = `${slug}-${Date.now().toString().slice(-4)}`;

          const id = generateId('show');
          const now = new Date().toISOString();

          await dbOrRes
            .prepare(
              `INSERT INTO tv_shows (
                id, title, slug, original_title, overview, full_description, release_year, end_year,
                status, content_rating, country, language, imdb_rating, seasons_count, episodes_count, cast_members,
                director, creator, poster_url, backdrop_url, youtube_trailer_id, seo_title,
                seo_meta_description, keywords, is_featured, is_trending, is_published, view_count, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(
              id,
              body.title.trim(),
              slug,
              String(body.original_title || body.title).trim(),
              String(body.overview || '').trim(),
              String(body.full_description || '').trim(),
              releaseYear,
              endYear,
              status,
              String(body.content_rating || 'TV-MA').trim() || 'TV-MA',
              String(body.country || 'United States').trim(),
              String(body.language || 'English').trim(),
              imdbRating,
              0,
              0,
              String(body.cast_members || '').trim(),
              String(body.director || '').trim(),
              String(body.creator || '').trim(),
              normalizeMediaUrl(body.poster_url),
              normalizeMediaUrl(body.backdrop_url),
              String(body.youtube_trailer_id || '').trim(),
              String(body.seo_title || body.title).trim(),
              String(body.seo_meta_description || body.overview || '').trim(),
              String(body.keywords || '').trim(),
              body.is_featured ? 1 : 0,
              body.is_trending ? 1 : 0,
              body.is_published ? 1 : 0,
              0,
              now,
              now
            )
            .run();

          if (Array.isArray(body.genre_ids)) {
            for (const genreId of body.genre_ids) {
              if (typeof genreId === 'string') {
                await dbOrRes
                  .prepare('INSERT OR IGNORE INTO tv_show_genres (tv_show_id, genre_id) VALUES (?, ?)')
                  .bind(id, genreId)
                  .run();
              }
            }
          }

          return jsonResponse({ success: true, id, slug }, 201);
        }

        // GET /api/admin/shows/:showId/seasons & /api/admin/series/:showId/seasons
        const adminShowSeasonsMatch = pathname.match(/^\/api\/admin\/(?:shows|series)\/([^/]+)\/seasons$/);
        if (adminShowSeasonsMatch && method === 'GET') {
          const showId = decodeURIComponent(adminShowSeasonsMatch[1]);
          const { results } = await dbOrRes
            .prepare('SELECT * FROM seasons WHERE tv_show_id = ? ORDER BY season_number ASC')
            .bind(showId)
            .all();
          return jsonResponse(results);
        }

        // GET/PUT/DELETE /api/admin/shows/:id & /api/admin/series/:id
        const adminShowMatch = pathname.match(/^\/api\/admin\/(?:shows|series)\/([^/]+)$/);
        if (adminShowMatch) {
          const id = decodeURIComponent(adminShowMatch[1]);

          if (method === 'GET') {
            const show = await dbOrRes.prepare('SELECT * FROM tv_shows WHERE id = ?').bind(id).first<any>();
            if (!show) return jsonResponse({ error: 'TV Show not found' }, 404);

            show.genres = (
              await dbOrRes
                .prepare(
                  `SELECT g.id, g.name, g.slug FROM genres g
                   JOIN tv_show_genres tsg ON g.id = tsg.genre_id
                   WHERE tsg.tv_show_id = ?`
                )
                .bind(id)
                .all()
            ).results;

            const seasons = (
              await dbOrRes.prepare('SELECT * FROM seasons WHERE tv_show_id = ? ORDER BY season_number ASC').bind(id).all<any>()
            ).results;
            for (const season of seasons) {
              const eps = await dbOrRes
                .prepare('SELECT * FROM episodes WHERE season_id = ? ORDER BY display_order ASC, episode_number ASC')
                .bind(season.id)
                .all();
              season.episodes = eps.results.map(hydrateEpisode);
            }
            show.seasons = seasons;
            return jsonResponse(show);
          }

          if (method === 'PUT') {
            const body = await readJsonBody(request);
            const existing = await dbOrRes.prepare('SELECT id FROM tv_shows WHERE id = ?').bind(id).first();
            if (!existing) return jsonResponse({ error: 'TV Show not found' }, 404);

            if (!body?.title || typeof body.title !== 'string' || !body.title.trim()) {
              return jsonResponse({ error: 'Series title is required' }, 400);
            }
            if (!isSafeMediaUrl(body.poster_url) || !isSafeMediaUrl(body.backdrop_url)) {
              return jsonResponse({ error: 'Poster and backdrop URLs must use http://, https://, or /api/media/ paths.' }, 400);
            }

            const slug = body.slug ? slugify(String(body.slug)) : slugify(body.title);
            if (!slug) return jsonResponse({ error: 'Valid slug is required' }, 400);
            const duplicate = await dbOrRes
              .prepare('SELECT id FROM tv_shows WHERE slug = ? AND id != ?')
              .bind(slug, id)
              .first();
            if (duplicate) {
              return jsonResponse({ error: `Slug "${slug}" is already in use by another TV series.` }, 400);
            }

            const status = VALID_STATUSES.has(body.status) ? body.status : 'Ongoing';
            const releaseYear = Math.min(2100, Math.max(1900, parseInt(body.release_year, 10) || new Date().getFullYear()));
            const endYear = body.end_year ? Math.min(2100, Math.max(1900, parseInt(body.end_year, 10))) : null;
            const imdbRating = Math.min(10, Math.max(0, parseFloat(body.imdb_rating) || 0.0));
            const now = new Date().toISOString();

            await dbOrRes
              .prepare(
                `UPDATE tv_shows SET
                  title = ?, slug = ?, original_title = ?, overview = ?, full_description = ?,
                  release_year = ?, end_year = ?, status = ?, content_rating = ?, country = ?, language = ?,
                  imdb_rating = ?, cast_members = ?, director = ?, creator = ?, poster_url = ?,
                  backdrop_url = ?, youtube_trailer_id = ?, seo_title = ?, seo_meta_description = ?,
                  keywords = ?, is_featured = ?, is_trending = ?, is_published = ?, updated_at = ?
                WHERE id = ?`
              )
              .bind(
                body.title.trim(),
                slug,
                String(body.original_title || body.title).trim(),
                String(body.overview || '').trim(),
                String(body.full_description || '').trim(),
                releaseYear,
                endYear,
                status,
                String(body.content_rating || 'TV-MA').trim() || 'TV-MA',
                String(body.country || 'United States').trim(),
                String(body.language || 'English').trim(),
                imdbRating,
                String(body.cast_members || '').trim(),
                String(body.director || '').trim(),
                String(body.creator || '').trim(),
                normalizeMediaUrl(body.poster_url),
                normalizeMediaUrl(body.backdrop_url),
                String(body.youtube_trailer_id || '').trim(),
                String(body.seo_title || '').trim(),
                String(body.seo_meta_description || '').trim(),
                String(body.keywords || '').trim(),
                body.is_featured ? 1 : 0,
                body.is_trending ? 1 : 0,
                body.is_published ? 1 : 0,
                now,
                id
              )
              .run();

            if (Array.isArray(body.genre_ids)) {
              await dbOrRes.prepare('DELETE FROM tv_show_genres WHERE tv_show_id = ?').bind(id).run();
              for (const genreId of body.genre_ids) {
                if (typeof genreId === 'string') {
                  await dbOrRes
                    .prepare('INSERT OR IGNORE INTO tv_show_genres (tv_show_id, genre_id) VALUES (?, ?)')
                    .bind(id, genreId)
                    .run();
                }
              }
            }

            const sCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM seasons WHERE tv_show_id = ?').bind(id).first<{ c: number }>())?.c || 0;
            const eCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes WHERE tv_show_id = ?').bind(id).first<{ c: number }>())?.c || 0;
            await dbOrRes.prepare('UPDATE tv_shows SET seasons_count = ?, episodes_count = ? WHERE id = ?').bind(sCount, eCount, id).run();

            return jsonResponse({ success: true, id, slug });
          }

          if (method === 'DELETE') {
            const existing = await dbOrRes.prepare('SELECT id FROM tv_shows WHERE id = ?').bind(id).first();
            if (!existing) return jsonResponse({ error: 'TV Show not found' }, 404);
            await dbOrRes.prepare('DELETE FROM tv_shows WHERE id = ?').bind(id).run();
            return jsonResponse({ success: true, message: 'TV Show deleted successfully' });
          }
        }

        // POST /api/admin/seasons
        if (pathname === '/api/admin/seasons' && method === 'POST') {
          const body = await readJsonBody(request);
          const {
            tv_show_id,
            season_number,
            title,
            overview,
            poster_url,
            all_episodes_count,
            all_episodes_resolution,
            all_episodes_language,
            all_episodes_watch_url,
            all_episodes_external_url,
            download_link,
            release_date,
            is_published,
          } = body || {};
          if (!tv_show_id || !season_number) {
            return jsonResponse({ error: 'TV Show ID and season number are required.' }, 400);
          }
          if (!isSafeMediaUrl(poster_url)) {
            return jsonResponse({ error: 'Invalid season poster URL' }, 400);
          }
          if (
            !isSafeExternalUrl(all_episodes_watch_url) ||
            !isSafeExternalUrl(all_episodes_external_url) ||
            !isSafeExternalUrl(download_link)
          ) {
            return jsonResponse({ error: 'Invalid All Episodes URL (must be http/https)' }, 400);
          }

          const sNum = Math.max(1, parseInt(season_number, 10) || 1);
          const existing = await dbOrRes
            .prepare('SELECT id FROM seasons WHERE tv_show_id = ? AND season_number = ?')
            .bind(tv_show_id, sNum)
            .first();
          if (existing) {
            return jsonResponse({ error: `Season ${sNum} already exists for this TV series.` }, 400);
          }

          const id = generateId('sea');
          const now = new Date().toISOString();
          await dbOrRes
            .prepare(
              `INSERT INTO seasons (
                id, tv_show_id, season_number, title, overview, poster_url,
                all_episodes_count, all_episodes_resolution, all_episodes_language, all_episodes_watch_url, all_episodes_external_url, download_link, release_date,
                episode_count, display_order, is_published, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(
              id,
              tv_show_id,
              sNum,
              String(title || `Season ${sNum}`).trim(),
              String(overview || '').trim(),
              normalizeMediaUrl(poster_url),
              String(all_episodes_count ?? '').trim().slice(0, 80),
              String(all_episodes_resolution ?? '').trim().slice(0, 60),
              String(all_episodes_language ?? '').trim().slice(0, 80),
              String(all_episodes_watch_url || '').trim(),
              String(all_episodes_external_url || '').trim(),
              String(download_link || '').trim(),
              String(release_date || '').trim(),
              0,
              sNum,
              is_published ? 1 : 0,
              now,
              now
            )
            .run();

          const sCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM seasons WHERE tv_show_id = ?').bind(tv_show_id).first<{ c: number }>())?.c || 0;
          await dbOrRes.prepare('UPDATE tv_shows SET seasons_count = ?, updated_at = ? WHERE id = ?').bind(sCount, now, tv_show_id).run();

          return jsonResponse({ success: true, id }, 201);
        }

        // PUT/DELETE /api/admin/seasons/:id
        const adminSeasonMatch = pathname.match(/^\/api\/admin\/seasons\/([^/]+)$/);
        if (adminSeasonMatch) {
          const id = decodeURIComponent(adminSeasonMatch[1]);

          if (method === 'PUT') {
            const body = await readJsonBody(request);
            const season = await dbOrRes.prepare('SELECT tv_show_id FROM seasons WHERE id = ?').bind(id).first<{ tv_show_id: string }>();
            if (!season) return jsonResponse({ error: 'Season not found' }, 404);
            if (!isSafeMediaUrl(body?.poster_url)) return jsonResponse({ error: 'Invalid season poster URL' }, 400);
            if (
              !isSafeExternalUrl(body?.all_episodes_watch_url) ||
              !isSafeExternalUrl(body?.all_episodes_external_url) ||
              !isSafeExternalUrl(body?.download_link)
            ) {
              return jsonResponse({ error: 'Invalid All Episodes URL (must be http/https)' }, 400);
            }

            const sNum = Math.max(1, parseInt(body.season_number, 10) || 1);
            const dup = await dbOrRes
              .prepare('SELECT id FROM seasons WHERE tv_show_id = ? AND season_number = ? AND id != ?')
              .bind(season.tv_show_id, sNum, id)
              .first();
            if (dup) return jsonResponse({ error: `Season ${sNum} already exists for this TV series.` }, 400);

            const now = new Date().toISOString();
            await dbOrRes
              .prepare(
                `UPDATE seasons SET
                  season_number = ?, title = ?, overview = ?, poster_url = ?,
                  all_episodes_count = ?, all_episodes_resolution = ?, all_episodes_language = ?, all_episodes_watch_url = ?, all_episodes_external_url = ?, download_link = ?, release_date = ?,
                  display_order = ?, is_published = ?, updated_at = ?
                WHERE id = ?`
              )
              .bind(
                sNum,
                String(body.title || `Season ${sNum}`).trim(),
                String(body.overview || '').trim(),
                normalizeMediaUrl(body.poster_url),
                String(body.all_episodes_count ?? '').trim().slice(0, 80),
                String(body.all_episodes_resolution ?? '').trim().slice(0, 60),
                String(body.all_episodes_language ?? '').trim().slice(0, 80),
                String(body.all_episodes_watch_url || '').trim(),
                String(body.all_episodes_external_url || '').trim(),
                String(body.download_link || '').trim(),
                String(body.release_date || '').trim(),
                parseInt(body.display_order, 10) || sNum,
                body.is_published ? 1 : 0,
                now,
                id
              )
              .run();

            await dbOrRes.prepare('UPDATE episodes SET season_number = ? WHERE season_id = ?').bind(sNum, id).run();
            await dbOrRes.prepare('UPDATE tv_shows SET updated_at = ? WHERE id = ?').bind(now, season.tv_show_id).run();
            return jsonResponse({ success: true });
          }

          if (method === 'DELETE') {
            const season = await dbOrRes.prepare('SELECT tv_show_id FROM seasons WHERE id = ?').bind(id).first<{ tv_show_id: string }>();
            if (!season) return jsonResponse({ error: 'Season not found' }, 404);
            await dbOrRes.prepare('DELETE FROM seasons WHERE id = ?').bind(id).run();

            const now = new Date().toISOString();
            const sCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM seasons WHERE tv_show_id = ?').bind(season.tv_show_id).first<{ c: number }>())?.c || 0;
            const eCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes WHERE tv_show_id = ?').bind(season.tv_show_id).first<{ c: number }>())?.c || 0;
            await dbOrRes
              .prepare('UPDATE tv_shows SET seasons_count = ?, episodes_count = ?, updated_at = ? WHERE id = ?')
              .bind(sCount, eCount, now, season.tv_show_id)
              .run();

            return jsonResponse({ success: true });
          }
        }

        // GET /api/admin/seasons/:seasonId/episodes
        const seasonEpsMatch = pathname.match(/^\/api\/admin\/seasons\/([^/]+)\/episodes$/);
        if (seasonEpsMatch && method === 'GET') {
          const seasonId = decodeURIComponent(seasonEpsMatch[1]);
          const { results } = await dbOrRes
            .prepare('SELECT * FROM episodes WHERE season_id = ? ORDER BY display_order ASC, episode_number ASC')
            .bind(seasonId)
            .all();
          return jsonResponse(results.map(hydrateEpisode));
        }

        // PUT /api/admin/seasons/:seasonId/episodes/reorder
        const reorderEpsMatch = pathname.match(/^\/api\/admin\/seasons\/([^/]+)\/episodes\/reorder$/);
        if (reorderEpsMatch && method === 'PUT') {
          const seasonId = decodeURIComponent(reorderEpsMatch[1]);
          const body = await readJsonBody(request);
          const orderedIds = body?.orderedIds;
          if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
            return jsonResponse({ error: 'orderedIds array is required' }, 400);
          }
          const now = new Date().toISOString();
          const stmts = orderedIds.map((epId: any, idx: number) =>
            dbOrRes
              .prepare('UPDATE episodes SET display_order = ?, updated_at = ? WHERE id = ? AND season_id = ?')
              .bind(idx + 1, now, String(epId), seasonId)
          );
          await dbOrRes.batch(stmts);
          return jsonResponse({ success: true });
        }

        // POST /api/admin/episodes
        if (pathname === '/api/admin/episodes' && method === 'POST') {
          const body = await readJsonBody(request);
          const {
            season_id,
            episode_number,
            title,
            description,
            thumbnail_url,
            release_date,
            runtime_minutes,
            video_source_type,
            video_url,
            external_watch_link,
            download_link,
            language,
            quality,
            video_sources,
            is_published,
            display_order,
          } = body || {};

          if (!season_id) return jsonResponse({ error: 'season_id is required' }, 400);

          const season = await dbOrRes
            .prepare('SELECT tv_show_id, season_number FROM seasons WHERE id = ?')
            .bind(season_id)
            .first<{ tv_show_id: string; season_number: number }>();
          if (!season) return jsonResponse({ error: 'Season not found' }, 404);

          if (
            !isSafeMediaUrl(thumbnail_url) ||
            !isSafeExternalUrl(video_url) ||
            !isSafeExternalUrl(external_watch_link) ||
            !isSafeExternalUrl(download_link)
          ) {
            return jsonResponse({ error: 'One or more episode URLs are invalid or unsafe.' }, 400);
          }

          const epNum = Math.max(1, parseInt(episode_number, 10) || 1);
          const existing = await dbOrRes
            .prepare('SELECT id FROM episodes WHERE season_id = ? AND episode_number = ?')
            .bind(season_id, epNum)
            .first();
          if (existing) {
            return jsonResponse({ error: `Episode ${epNum} already exists in this season.` }, 400);
          }

          const id = generateId('ep');
          const now = new Date().toISOString();
          const sanitizedSources = parseVideoSources(video_sources);
          const sourceType = VALID_SOURCE_TYPES.has(video_source_type) ? video_source_type : 'embed';

          await dbOrRes
            .prepare(
              `INSERT INTO episodes (
                id, season_id, tv_show_id, episode_number, season_number, title, description,
                thumbnail_url, release_date, runtime_minutes, video_source_type, video_url,
                external_watch_link, download_link, language, quality, video_sources,
                display_order, is_published, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(
              id,
              season_id,
              season.tv_show_id,
              epNum,
              season.season_number,
              String(title || `Episode ${epNum}`).trim(),
              String(description || '').trim(),
              normalizeMediaUrl(thumbnail_url),
              String(release_date || '').trim(),
              Math.max(1, parseInt(runtime_minutes, 10) || 45),
              sourceType,
              String(video_url || '').trim(),
              String(external_watch_link || '').trim(),
              String(download_link || '').trim(),
              String(language || 'English').trim() || 'English',
              String(quality || '1080p').trim() || '1080p',
              JSON.stringify(sanitizedSources),
              parseInt(display_order, 10) || epNum,
              is_published ? 1 : 0,
              now,
              now
            )
            .run();

          const seaCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes WHERE season_id = ?').bind(season_id).first<{ c: number }>())?.c || 0;
          await dbOrRes.prepare('UPDATE seasons SET episode_count = ?, updated_at = ? WHERE id = ?').bind(seaCount, now, season_id).run();

          const showCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes WHERE tv_show_id = ?').bind(season.tv_show_id).first<{ c: number }>())?.c || 0;
          await dbOrRes.prepare('UPDATE tv_shows SET episodes_count = ?, updated_at = ? WHERE id = ?').bind(showCount, now, season.tv_show_id).run();

          return jsonResponse({ success: true, id }, 201);
        }

        // PUT/DELETE /api/admin/episodes/:id
        const adminEpMatch = pathname.match(/^\/api\/admin\/episodes\/([^/]+)$/);
        if (adminEpMatch) {
          const id = decodeURIComponent(adminEpMatch[1]);

          if (method === 'PUT') {
            const body = await readJsonBody(request);
            const ep = await dbOrRes.prepare('SELECT season_id, tv_show_id FROM episodes WHERE id = ?').bind(id).first<{ season_id: string; tv_show_id: string }>();
            if (!ep) return jsonResponse({ error: 'Episode not found' }, 404);

            if (
              !isSafeMediaUrl(body?.thumbnail_url) ||
              !isSafeExternalUrl(body?.video_url) ||
              !isSafeExternalUrl(body?.external_watch_link) ||
              !isSafeExternalUrl(body?.download_link)
            ) {
              return jsonResponse({ error: 'One or more episode URLs are invalid or unsafe.' }, 400);
            }

            const epNum = Math.max(1, parseInt(body.episode_number, 10) || 1);
            const dup = await dbOrRes
              .prepare('SELECT id FROM episodes WHERE season_id = ? AND episode_number = ? AND id != ?')
              .bind(ep.season_id, epNum, id)
              .first();
            if (dup) return jsonResponse({ error: `Episode ${epNum} already exists in this season.` }, 400);

            const now = new Date().toISOString();
            const sanitizedSources = parseVideoSources(body.video_sources);
            const sourceType = VALID_SOURCE_TYPES.has(body.video_source_type) ? body.video_source_type : 'embed';

            await dbOrRes
              .prepare(
                `UPDATE episodes SET
                  episode_number = ?, title = ?, description = ?, thumbnail_url = ?,
                  release_date = ?, runtime_minutes = ?, video_source_type = ?, video_url = ?,
                  external_watch_link = ?, download_link = ?, language = ?, quality = ?, video_sources = ?,
                  display_order = ?, is_published = ?, updated_at = ?
                WHERE id = ?`
              )
              .bind(
                epNum,
                String(body.title || `Episode ${epNum}`).trim(),
                String(body.description || '').trim(),
                normalizeMediaUrl(body.thumbnail_url),
                String(body.release_date || '').trim(),
                Math.max(1, parseInt(body.runtime_minutes, 10) || 45),
                sourceType,
                String(body.video_url || '').trim(),
                String(body.external_watch_link || '').trim(),
                String(body.download_link || '').trim(),
                String(body.language || 'English').trim() || 'English',
                String(body.quality || '1080p').trim() || '1080p',
                JSON.stringify(sanitizedSources),
                parseInt(body.display_order, 10) || epNum,
                body.is_published ? 1 : 0,
                now,
                id
              )
              .run();

            await dbOrRes.prepare('UPDATE tv_shows SET updated_at = ? WHERE id = ?').bind(now, ep.tv_show_id).run();
            return jsonResponse({ success: true });
          }

          if (method === 'DELETE') {
            const ep = await dbOrRes.prepare('SELECT season_id, tv_show_id FROM episodes WHERE id = ?').bind(id).first<{ season_id: string; tv_show_id: string }>();
            if (!ep) return jsonResponse({ error: 'Episode not found' }, 404);
            await dbOrRes.prepare('DELETE FROM episodes WHERE id = ?').bind(id).run();

            const now = new Date().toISOString();
            const seaCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes WHERE season_id = ?').bind(ep.season_id).first<{ c: number }>())?.c || 0;
            await dbOrRes.prepare('UPDATE seasons SET episode_count = ?, updated_at = ? WHERE id = ?').bind(seaCount, now, ep.season_id).run();

            const showCount = (await dbOrRes.prepare('SELECT COUNT(*) as c FROM episodes WHERE tv_show_id = ?').bind(ep.tv_show_id).first<{ c: number }>())?.c || 0;
            await dbOrRes.prepare('UPDATE tv_shows SET episodes_count = ?, updated_at = ? WHERE id = ?').bind(showCount, now, ep.tv_show_id).run();

            return jsonResponse({ success: true });
          }
        }

        // GENRES CRUD
        if (pathname === '/api/admin/genres' && method === 'GET') {
          const { results } = await dbOrRes
            .prepare(
              `SELECT g.id, g.name, g.slug, g.description, COUNT(tsg.tv_show_id) as show_count
               FROM genres g
               LEFT JOIN tv_show_genres tsg ON g.id = tsg.genre_id
               GROUP BY g.id
               ORDER BY g.name ASC`
            )
            .all();
          return jsonResponse(results);
        }

        if (pathname === '/api/admin/genres' && method === 'POST') {
          const body = await readJsonBody(request);
          const { name, slug, description } = body || {};
          if (!name || typeof name !== 'string' || !name.trim()) {
            return jsonResponse({ error: 'Genre name is required' }, 400);
          }
          const genSlug = slug ? slugify(String(slug)) : slugify(name);
          if (!genSlug) return jsonResponse({ error: 'Valid genre slug is required' }, 400);
          const existing = await dbOrRes
            .prepare('SELECT id FROM genres WHERE slug = ? OR name = ?')
            .bind(genSlug, name.trim())
            .first();
          if (existing) return jsonResponse({ error: 'A genre with this name or slug already exists' }, 400);

          const id = generateId('genre');
          await dbOrRes
            .prepare('INSERT INTO genres (id, name, slug, description) VALUES (?, ?, ?, ?)')
            .bind(id, name.trim(), genSlug, String(description || '').trim())
            .run();
          return jsonResponse({ success: true, id, name: name.trim(), slug: genSlug }, 201);
        }

        const adminGenreMatch = pathname.match(/^\/api\/admin\/genres\/([^/]+)$/);
        if (adminGenreMatch) {
          const id = decodeURIComponent(adminGenreMatch[1]);
          if (method === 'PUT') {
            const body = await readJsonBody(request);
            const { name, slug, description } = body || {};
            const existing = await dbOrRes.prepare('SELECT id FROM genres WHERE id = ?').bind(id).first();
            if (!existing) return jsonResponse({ error: 'Genre not found' }, 404);
            if (!name || typeof name !== 'string' || !name.trim()) {
              return jsonResponse({ error: 'Genre name is required' }, 400);
            }
            const genSlug = slug ? slugify(String(slug)) : slugify(name);
            const dup = await dbOrRes
              .prepare('SELECT id FROM genres WHERE (slug = ? OR name = ?) AND id != ?')
              .bind(genSlug, name.trim(), id)
              .first();
            if (dup) return jsonResponse({ error: 'Another genre already uses this name or slug' }, 400);

            await dbOrRes
              .prepare('UPDATE genres SET name = ?, slug = ?, description = ? WHERE id = ?')
              .bind(name.trim(), genSlug, String(description || '').trim(), id)
              .run();
            return jsonResponse({ success: true });
          }

          if (method === 'DELETE') {
            await dbOrRes.prepare('DELETE FROM genres WHERE id = ?').bind(id).run();
            return jsonResponse({ success: true });
          }
        }

        // SITE SETTINGS
        if (pathname === '/api/admin/settings' && method === 'GET') {
          const { results } = await dbOrRes.prepare('SELECT key, value FROM site_settings').all<{ key: string; value: string }>();
          const settings: Record<string, string> = {};
          for (const r of results) settings[r.key] = r.value;
          return jsonResponse(settings);
        }

        if (pathname === '/api/admin/settings' && method === 'PUT') {
          const updates = await readJsonBody(request);
          const now = new Date().toISOString();
          for (const [key, value] of Object.entries(updates || {})) {
            if (!/^[a-z0-9_]{1,64}$/i.test(key)) continue;
            if (key.includes('secret') || key.includes('password') || key.includes('token')) continue;
            const existing = await dbOrRes.prepare('SELECT key FROM site_settings WHERE key = ?').bind(key).first();
            if (existing) {
              await dbOrRes.prepare('UPDATE site_settings SET value = ?, updated_at = ? WHERE key = ?').bind(String(value ?? ''), now, key).run();
            } else {
              await dbOrRes.prepare('INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)').bind(key, String(value ?? ''), now).run();
            }
          }
          return jsonResponse({ success: true, message: 'Settings saved successfully' });
        }

        // MEDIA LIBRARY & R2 UPLOAD
        if (pathname === '/api/admin/media' && method === 'GET') {
          const { results } = await dbOrRes.prepare('SELECT * FROM media_assets ORDER BY created_at DESC').all();
          return jsonResponse({
            assets: results,
            r2Configured: Boolean(env.MEDIA_BUCKET),
            storageMode: env.MEDIA_BUCKET ? 'r2' : 'external-only',
            maxUploadMb: 5,
          });
        }

        if (pathname === '/api/admin/upload' && method === 'POST') {
          const contentType = request.headers.get('Content-Type') || '';
          let bytes: Uint8Array | null = null;
          let originalFilename = 'image';

          if (contentType.includes('multipart/form-data')) {
            const form = await request.formData();
            const file = form.get('file');
            if (!file || typeof file === 'string') {
              return jsonResponse({ error: 'No image file found in multipart upload.' }, 400);
            }
            const ab = await (file as File).arrayBuffer();
            bytes = new Uint8Array(ab);
            originalFilename = (file as File).name || 'upload';
          } else {
            const body = await readJsonBody(request);
            const { url: extUrl, filename, base64Data } = body || {};

            if (extUrl && typeof extUrl === 'string') {
              const trimmedUrl = normalizeMediaUrl(extUrl);
              if (!isSafeExternalUrl(trimmedUrl)) {
                return jsonResponse({ error: 'Invalid external image URL. Only http:// and https:// URLs are allowed.' }, 400);
              }
              const id = generateId('media');
              const key = `ext_${Date.now()}_${randomHex(4)}`;
              const now = new Date().toISOString();
              const asset = {
                id,
                storage_key: key,
                url: trimmedUrl,
                filename: String(filename || trimmedUrl.split('/').pop() || 'external-image').slice(0, 120),
                mime_type: 'image/external',
                size_bytes: 0,
                storage_provider: 'external',
                created_at: now,
              };
              await dbOrRes
                .prepare(
                  'INSERT INTO media_assets (id, storage_key, url, filename, mime_type, size_bytes, storage_provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
                )
                .bind(asset.id, asset.storage_key, asset.url, asset.filename, asset.mime_type, asset.size_bytes, asset.storage_provider, asset.created_at)
                .run();
              return jsonResponse({ success: true, asset, url: asset.url, storageKey: key, source: 'external' }, 201);
            }

            if (base64Data && typeof base64Data === 'string') {
              const match = base64Data.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/i);
              if (!match) {
                return jsonResponse({ error: 'Invalid image format. Allowed formats: JPEG, PNG, WebP.' }, 400);
              }
              bytes = base64ToUint8Array(match[2]);
              originalFilename = String(filename || 'upload');
            }
          }

          if (!bytes) {
            return jsonResponse({ error: 'No valid image file or URL provided.' }, 400);
          }
          if (bytes.length > MAX_UPLOAD_BYTES) {
            return jsonResponse({ error: 'File size exceeds maximum allowed upload size (5MB).' }, 400);
          }
          const detected = detectImageType(bytes);
          if (!detected) {
            return jsonResponse({ error: 'Invalid image binary signature. Allowed formats: JPEG, PNG, WebP.' }, 400);
          }

          if (!env.MEDIA_BUCKET) {
            return jsonResponse(
              {
                error:
                  "Cloudflare R2 bucket ('MEDIA_BUCKET') is not bound yet. Bind an R2 bucket to 'MEDIA_BUCKET' in Cloudflare Workers Settings > Bindings, or enter an external HTTPS image URL instead.",
                r2Required: true,
              },
              503
            );
          }

          const key = `img_${Date.now()}_${randomHex(4)}.${detected.ext}`;
          await env.MEDIA_BUCKET.put(key, bytes, { httpMetadata: { contentType: detected.mime } });

          const assetUrl = `/api/media/${key}`;
          const cleanName = originalFilename.split('/').pop()?.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100) || key;
          const id = generateId('media');
          const now = new Date().toISOString();

          const asset = {
            id,
            storage_key: key,
            url: assetUrl,
            filename: cleanName,
            mime_type: detected.mime,
            size_bytes: bytes.length,
            storage_provider: 'r2',
            created_at: now,
          };

          await dbOrRes
            .prepare(
              'INSERT INTO media_assets (id, storage_key, url, filename, mime_type, size_bytes, storage_provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            )
            .bind(asset.id, asset.storage_key, asset.url, asset.filename, asset.mime_type, asset.size_bytes, asset.storage_provider, asset.created_at)
            .run();

          return jsonResponse({ success: true, asset, url: assetUrl, storageKey: key, source: 'r2' }, 201);
        }

        const adminMediaMatch = pathname.match(/^\/api\/admin\/media\/([^/]+)$/);
        if (adminMediaMatch && method === 'DELETE') {
          const id = decodeURIComponent(adminMediaMatch[1]);
          const asset = await dbOrRes
            .prepare('SELECT id, storage_key, url, storage_provider FROM media_assets WHERE id = ?')
            .bind(id)
            .first<{ id: string; storage_key: string; url: string; storage_provider: string }>();
          if (!asset) return jsonResponse({ error: 'Media asset not found' }, 404);

          const usedShow = await dbOrRes
            .prepare('SELECT title FROM tv_shows WHERE poster_url = ? OR backdrop_url = ? LIMIT 1')
            .bind(asset.url, asset.url)
            .first<{ title: string }>();
          if (usedShow) {
            return jsonResponse({ error: `Cannot delete: image is currently used by series "${usedShow.title}".` }, 409);
          }

          const usedSeason = await dbOrRes
            .prepare('SELECT title FROM seasons WHERE poster_url = ? LIMIT 1')
            .bind(asset.url)
            .first<{ title: string }>();
          if (usedSeason) {
            return jsonResponse({ error: `Cannot delete: image is currently used by season "${usedSeason.title}".` }, 409);
          }

          const usedEp = await dbOrRes
            .prepare('SELECT title FROM episodes WHERE thumbnail_url = ? LIMIT 1')
            .bind(asset.url)
            .first<{ title: string }>();
          if (usedEp) {
            return jsonResponse({ error: `Cannot delete: image is currently used by episode "${usedEp.title}".` }, 409);
          }

          if (asset.storage_provider === 'r2' && env.MEDIA_BUCKET) {
            await env.MEDIA_BUCKET.delete(asset.storage_key);
          }

          await dbOrRes.prepare('DELETE FROM media_assets WHERE id = ?').bind(asset.id).run();
          return jsonResponse({ success: true });
        }
      }

      // Unknown /api/* routes MUST always return JSON 404
      if (pathname.startsWith('/api/')) {
        return jsonResponse({ error: `API endpoint '${pathname}' not found` }, 404);
      }

      // Static Assets + SPA fallback
      if (env.ASSETS) {
        const res = await env.ASSETS.fetch(request);
        if (res.status === 404 && method === 'GET' && !pathname.includes('.')) {
          return env.ASSETS.fetch(new Request(new URL('/index.html', request.url).toString(), request));
        }
        return res;
      }

      return jsonResponse({ error: 'Not found' }, 404);
    } catch (err: any) {
      console.error('Worker unhandled error:', err);
      const msg = String(err?.message || 'Internal server error');
      if (msg.includes('no such table') || msg.includes('no such column')) {
        return jsonResponse(
          {
            error: `Database schema is out of date (${msg}). Apply migrations with: npx wrangler d1 migrations apply tv-series-db --remote`,
          },
          500
        );
      }
      return jsonResponse({ error: 'Internal server error' }, 500);
    }
  },
};
