import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { getDatabase, queryAll, queryOne, execute } from './db.js';
import {
  hashPassword,
  comparePassword,
  checkRateLimit,
  recordFailedAttempt,
  clearFailedAttempts,
  createSession,
  validateSession,
  deleteSession,
  deleteOtherSessions,
  countAdmins,
  generateId,
  timingSafeEqualStr,
  AdminUser,
} from './auth.js';

export const router = Router();

const UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'uploads');
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB
const VALID_STATUSES = new Set(['Ongoing', 'Completed', 'Upcoming']);
const VALID_SOURCE_TYPES = new Set(['embed', 'youtube', 'hls', 'direct']);

function getLiveSyncConfig(): { configured: boolean; liveSiteUrl: string; syncSecret: string } {
  const rawUrl = (process.env.LIVE_SITE_URL || '').trim().replace(/\/+$/, '');
  const syncSecret = (process.env.LIVE_SYNC_SECRET || '').trim();
  let safeUrl = '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        safeUrl = `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      safeUrl = '';
    }
  }
  return {
    configured: Boolean(safeUrl && syncSecret.length >= 16),
    liveSiteUrl: safeUrl,
    syncSecret,
  };
}

async function pushLiveSync(
  action: string,
  payload: Record<string, any>
): Promise<{ configured: boolean; synced: boolean; error?: string }> {
  const cfg = getLiveSyncConfig();
  if (!cfg.configured) {
    return { configured: false, synced: false };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(`${cfg.liveSiteUrl}/api/admin/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sync-Secret': cfg.syncSecret,
      },
      body: JSON.stringify({ action, ...payload }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try {
        const errBody = await resp.json();
        if (errBody?.error) msg = String(errBody.error);
      } catch {}
      return { configured: true, synced: false, error: msg };
    }
    return { configured: true, synced: true };
  } catch (err: any) {
    return { configured: true, synced: false, error: err?.message || 'Network sync error' };
  }
}

// -----------------------------------------------------------------------------
// SECURITY & VALIDATION HELPERS
// -----------------------------------------------------------------------------

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return req.secure || req.protocol === 'https' || proto === 'https';
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const https = isHttpsRequest(req);
  const parts = [`admin_session=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'Max-Age=604800'];
  if (https) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req);
  const parts = ['admin_session=', 'Path=/', 'HttpOnly', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT'];
  if (https) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function isValidSameOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();

  if (!host) return true;

  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return originHost === host;
    } catch {
      return false;
    }
  }

  if (referer) {
    try {
      const refHost = new URL(referer).host.toLowerCase();
      return refHost === host;
    } catch {
      return false;
    }
  }

  // Non-browser API clients (e.g. curl) without Origin/Referer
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

function detectImageType(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mime: 'image/png', ext: 'png' };
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

async function readMultipartFile(req: Request): Promise<{ buffer: Buffer; filename: string } | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_UPLOAD_BYTES + 256 * 1024) {
      throw new Error('Uploaded file exceeds maximum allowed size of 5MB.');
    }
    chunks.push(buf);
  }
  const fullBody = Buffer.concat(chunks);
  const contentType = req.headers['content-type'] || '';
  const form = await new Response(fullBody, { headers: { 'content-type': contentType } }).formData();
  const file = form.get('file');
  if (!file || typeof file === 'string') {
    return null;
  }
  const ab = await file.arrayBuffer();
  return {
    buffer: Buffer.from(ab),
    filename: file.name || 'upload',
  };
}

// -----------------------------------------------------------------------------
// ADMIN AUTHENTICATION & CSRF MIDDLEWARE
// -----------------------------------------------------------------------------

export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const db = await getDatabase();
    const token = req.cookies?.admin_session;

    if (!token || typeof token !== 'string') {
      res.status(401).json({ error: 'Unauthorized: Admin session required' });
      return;
    }

    const session = validateSession(db, token);
    if (!session) {
      res.status(401).json({ error: 'Unauthorized: Session expired or invalid' });
      return;
    }

    // Enforce Origin & CSRF validation on all state-changing requests
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      if (!isValidSameOrigin(req)) {
        res.status(403).json({ error: 'Forbidden: Cross-origin request blocked' });
        return;
      }
      const headerCsrf = String(req.headers['x-csrf-token'] || '');
      if (!headerCsrf || !timingSafeEqualStr(headerCsrf, session.csrfToken)) {
        res.status(403).json({ error: 'Forbidden: Missing or invalid CSRF token' });
        return;
      }
    }

    (req as any).admin = session.user;
    (req as any).csrfToken = session.csrfToken;
    (req as any).sessionToken = token;
    next();
  } catch (err) {
    console.error('Auth middleware error:', err);
    res.status(500).json({ error: 'Authentication verification failed' });
  }
}

// -----------------------------------------------------------------------------
// PUBLIC ENDPOINTS
// -----------------------------------------------------------------------------

async function handlePublicShowsList(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string, 10) || 18));
    const offset = (page - 1) * limit;

    const search = (req.query.search as string || '').trim();
    const genre = (req.query.genre as string || '').trim();
    const status = (req.query.status as string || '').trim();
    const year = req.query.year ? parseInt(req.query.year as string, 10) : null;
    const sort = (req.query.sort as string || 'newest').trim();
    const featured = req.query.featured === 'true';
    const trending = req.query.trending === 'true';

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

    if (featured) {
      whereClauses.push('s.is_featured = 1');
    }

    if (trending) {
      whereClauses.push('s.is_trending = 1');
    }

    let genreJoin = '';
    if (genre) {
      genreJoin = 'JOIN tv_show_genres tsg ON s.id = tsg.tv_show_id JOIN genres g ON tsg.genre_id = g.id';
      whereClauses.push('(g.slug = ? OR g.id = ?)');
      params.push(genre, genre);
    }

    let orderBy = 's.created_at DESC';
    if (sort === 'rating') {
      orderBy = 's.imdb_rating DESC, s.updated_at DESC';
    } else if (sort === 'title') {
      orderBy = 's.title ASC';
    } else if (sort === 'year') {
      orderBy = 's.release_year DESC, s.created_at DESC';
    } else if (sort === 'popular') {
      orderBy = 's.view_count DESC, s.imdb_rating DESC';
    } else if (sort === 'updated') {
      orderBy = 's.updated_at DESC';
    }

    const whereSql = `WHERE ${whereClauses.join(' AND ')}`;
    const countRes = queryOne<{ count: number }>(
      db,
      `SELECT COUNT(DISTINCT s.id) as count FROM tv_shows s ${genreJoin} ${whereSql}`,
      params
    );
    const total = countRes ? countRes.count : 0;

    const querySql = `
      SELECT DISTINCT
        s.id, s.title, s.slug, s.original_title, s.overview, s.release_year, s.end_year,
        s.status, s.content_rating, s.country, s.language, s.imdb_rating, s.seasons_count, s.episodes_count,
        s.cast_members, s.director, s.creator, s.poster_url, s.backdrop_url, s.youtube_trailer_id,
        s.is_featured, s.is_trending, s.view_count, s.created_at, s.updated_at
      FROM tv_shows s
      ${genreJoin}
      ${whereSql}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
    `;

    const shows = queryAll(db, querySql, [...params, limit, offset]);

    for (const show of shows) {
      show.genres = queryAll(
        db,
        `SELECT g.id, g.name, g.slug FROM genres g
         JOIN tv_show_genres tsg ON g.id = tsg.genre_id
         WHERE tsg.tv_show_id = ?`,
        [show.id]
      );
    }

    res.json({
      shows,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    console.error('Error in GET /api/shows:', err);
    res.status(500).json({ error: 'Failed to retrieve shows' });
  }
}

router.get('/shows', handlePublicShowsList);
router.get('/series', handlePublicShowsList);

async function handlePublicShowDetail(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const slug = req.params.slug;

    const show = queryOne(db, 'SELECT * FROM tv_shows WHERE slug = ? AND is_published = 1', [slug]);
    if (!show) {
      res.status(404).json({ error: 'TV Show not found' });
      return;
    }

    execute(db, 'UPDATE tv_shows SET view_count = view_count + 1 WHERE id = ?', [show.id]);

    const genres = queryAll<{ id: string; name: string; slug: string; description: string }>(
      db,
      `SELECT g.id, g.name, g.slug, g.description FROM genres g
       JOIN tv_show_genres tsg ON g.id = tsg.genre_id
       WHERE tsg.tv_show_id = ?`,
      [show.id]
    );
    show.genres = genres;

    const seasons = queryAll(
      db,
      'SELECT * FROM seasons WHERE tv_show_id = ? AND is_published = 1 ORDER BY season_number ASC',
      [show.id]
    );

    for (const season of seasons) {
      const episodes = queryAll(
        db,
        'SELECT * FROM episodes WHERE season_id = ? AND is_published = 1 ORDER BY display_order ASC, episode_number ASC',
        [season.id]
      );
      season.episodes = episodes.map(hydrateEpisode);
    }
    show.seasons = seasons;

    let related: any[] = [];
    if (genres.length > 0) {
      const placeholders = genres.map(() => '?').join(',');
      const genreIds = genres.map((g) => g.id);
      related = queryAll(
        db,
        `SELECT DISTINCT s.id, s.title, s.slug, s.release_year, s.imdb_rating, s.poster_url, s.backdrop_url, s.status, s.seasons_count
         FROM tv_shows s
         JOIN tv_show_genres tsg ON s.id = tsg.tv_show_id
         WHERE tsg.genre_id IN (${placeholders}) AND s.id != ? AND s.is_published = 1
         ORDER BY s.imdb_rating DESC
         LIMIT 6`,
        [...genreIds, show.id]
      );
    }
    show.related = related;

    res.json(show);
  } catch (err) {
    console.error('Error in GET /api/shows/:slug:', err);
    res.status(500).json({ error: 'Failed to retrieve show details' });
  }
}

router.get('/shows/:slug', handlePublicShowDetail);
router.get('/series/:slug', handlePublicShowDetail);

async function handlePublicShowSeasons(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const show = queryOne<{ id: string }>(db, 'SELECT id FROM tv_shows WHERE slug = ? AND is_published = 1', [req.params.slug]);
    if (!show) {
      res.status(404).json({ error: 'Show not found' });
      return;
    }

    const seasons = queryAll(
      db,
      'SELECT * FROM seasons WHERE tv_show_id = ? AND is_published = 1 ORDER BY season_number ASC',
      [show.id]
    );
    res.json(seasons);
  } catch {
    res.status(500).json({ error: 'Failed to fetch seasons' });
  }
}

router.get('/shows/:slug/seasons', handlePublicShowSeasons);
router.get('/series/:slug/seasons', handlePublicShowSeasons);

async function handlePublicShowEpisodes(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const show = queryOne<{ id: string }>(db, 'SELECT id FROM tv_shows WHERE slug = ? AND is_published = 1', [req.params.slug]);
    if (!show) {
      res.status(404).json({ error: 'Show not found' });
      return;
    }

    const seasonNum = req.query.season ? parseInt(req.query.season as string, 10) : null;
    let sql = 'SELECT * FROM episodes WHERE tv_show_id = ? AND is_published = 1';
    const params: any[] = [show.id];

    if (seasonNum) {
      sql += ' AND season_number = ?';
      params.push(seasonNum);
    }

    sql += ' ORDER BY season_number ASC, display_order ASC, episode_number ASC';
    const episodes = queryAll(db, sql, params).map(hydrateEpisode);
    res.json(episodes);
  } catch {
    res.status(500).json({ error: 'Failed to fetch episodes' });
  }
}

router.get('/shows/:slug/episodes', handlePublicShowEpisodes);
router.get('/series/:slug/episodes', handlePublicShowEpisodes);

// Recently updated published episodes for homepage
router.get('/episodes/recent', async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit as string, 10) || 10));
    const episodes = queryAll(
      db,
      `SELECT e.id, e.title, e.episode_number, e.season_number, e.runtime_minutes,
              e.thumbnail_url, e.release_date, e.language, e.quality, e.updated_at,
              s.title as show_title, s.slug as show_slug, s.poster_url as show_poster_url,
              s.backdrop_url as show_backdrop_url
       FROM episodes e
       JOIN seasons sea ON e.season_id = sea.id
       JOIN tv_shows s ON e.tv_show_id = s.id
       WHERE e.is_published = 1 AND sea.is_published = 1 AND s.is_published = 1
       ORDER BY e.updated_at DESC, e.created_at DESC
       LIMIT ?`,
      [limit]
    );
    res.json(episodes);
  } catch {
    res.status(500).json({ error: 'Failed to fetch recent episodes' });
  }
});

router.get('/genres', async (_req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const genres = queryAll(
      db,
      `SELECT g.id, g.name, g.slug, g.description, COUNT(s.id) as show_count
       FROM genres g
       LEFT JOIN tv_show_genres tsg ON g.id = tsg.genre_id
       LEFT JOIN tv_shows s ON tsg.tv_show_id = s.id AND s.is_published = 1
       GROUP BY g.id
       ORDER BY g.name ASC`
    );
    res.json(genres);
  } catch {
    res.status(500).json({ error: 'Failed to fetch genres' });
  }
});

router.get('/search', async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const query = (req.query.q as string || '').trim();
    if (!query || query.length < 2) {
      res.json([]);
      return;
    }

    const term = `%${query}%`;
    const results = queryAll(
      db,
      `SELECT s.id, s.title, s.slug, s.release_year, s.imdb_rating, s.poster_url, s.backdrop_url, s.overview, s.status, s.seasons_count
       FROM tv_shows s
       WHERE s.is_published = 1 AND (s.title LIKE ? OR s.original_title LIKE ? OR s.cast_members LIKE ? OR s.overview LIKE ?)
       ORDER BY s.imdb_rating DESC, s.view_count DESC
       LIMIT 10`,
      [term, term, term, term]
    );

    res.json(results);
  } catch {
    res.status(500).json({ error: 'Search failed' });
  }
});

router.get('/settings/public', async (_req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const rows = queryAll<{ key: string; value: string }>(db, 'SELECT key, value FROM site_settings');
    const settings: Record<string, string> = {};
    for (const r of rows) {
      if (!r.key.includes('secret') && !r.key.includes('token') && !r.key.includes('password')) {
        settings[r.key] = r.value;
      }
    }
    res.json(settings);
  } catch {
    res.status(500).json({ error: 'Failed to load settings' });
  }
});

// Serve locally stored uploaded media safely
router.get('/media/:key', async (req: Request, res: Response) => {
  const key = String(req.params.key || '');
  if (!/^[a-zA-Z0-9._-]+$/.test(key)) {
    res.status(400).json({ error: 'Invalid media key' });
    return;
  }

  const filePath = path.resolve(UPLOAD_DIR, key);
  if (!filePath.startsWith(UPLOAD_DIR + path.sep)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Media asset not found' });
    return;
  }

  const ext = path.extname(key).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.sendFile(filePath);
});

router.get('/sitemap.xml', async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000').split(',')[0].trim();
    const protocol = isHttpsRequest(req) ? 'https' : 'http';
    const baseUrl = `${protocol}://${host}`;

    const shows = queryAll<{ slug: string; updated_at: string }>(
      db,
      'SELECT slug, updated_at FROM tv_shows WHERE is_published = 1 ORDER BY updated_at DESC'
    );

    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
    xml += `  <url>\n    <loc>${baseUrl}/</loc>\n    <changefreq>daily</changefreq>\n    <priority>1.0</priority>\n  </url>\n`;
    xml += `  <url>\n    <loc>${baseUrl}/shows</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>\n`;
    xml += `  <url>\n    <loc>${baseUrl}/genres</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.7</priority>\n  </url>\n`;

    for (const s of shows) {
      const date = s.updated_at ? s.updated_at.split('T')[0] : new Date().toISOString().split('T')[0];
      xml += `  <url>\n    <loc>${baseUrl}/tv-show/${encodeURIComponent(s.slug)}</loc>\n    <lastmod>${date}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.9</priority>\n  </url>\n`;
    }

    xml += `</urlset>`;
    res.header('Content-Type', 'application/xml');
    res.send(xml);
  } catch {
    res.status(500).send('Error generating sitemap');
  }
});

router.get('/robots.txt', (req: Request, res: Response) => {
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000').split(',')[0].trim();
  const protocol = isHttpsRequest(req) ? 'https' : 'http';
  const baseUrl = `${protocol}://${host}`;
  const content = `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/admin\n\nSitemap: ${baseUrl}/sitemap.xml\n`;
  res.header('Content-Type', 'text/plain');
  res.send(content);
});

// -----------------------------------------------------------------------------
// ADMIN AUTHENTICATION ENDPOINTS
// -----------------------------------------------------------------------------

router.get('/admin/setup-status', async (_req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const count = countAdmins(db);
    const setupSecret = (process.env.ADMIN_SETUP_SECRET || '').trim();
    res.json({
      needsSetup: count === 0,
      adminCount: count,
      setupSecretConfigured: setupSecret.length >= 8,
    });
  } catch {
    res.status(500).json({ error: 'Failed to verify admin status' });
  }
});

router.post('/admin/setup', async (req: Request, res: Response) => {
  try {
    if (!isValidSameOrigin(req)) {
      res.status(403).json({ error: 'Forbidden: Cross-origin request blocked' });
      return;
    }

    const db = await getDatabase();
    const count = countAdmins(db);

    if (count > 0) {
      res.status(403).json({ error: 'Initial administrator already exists. Public registration is disabled.' });
      return;
    }

    const expectedSecret = (process.env.ADMIN_SETUP_SECRET || '').trim();
    if (expectedSecret.length < 8) {
      res.status(503).json({
        error: 'Initial admin setup is locked until ADMIN_SETUP_SECRET (min 8 chars) is configured in environment variables.',
      });
      return;
    }

    const ip = getClientIp(req);
    const rateCheck = checkRateLimit(db, ip);
    if (!rateCheck.allowed) {
      res.status(429).json({
        error: `Too many failed setup attempts. Please retry in ${rateCheck.retryAfterSec} seconds.`,
        retryAfter: rateCheck.retryAfterSec,
      });
      return;
    }

    const { setupSecret, email, password, display_name } = req.body || {};

    if (!setupSecret || typeof setupSecret !== 'string' || !timingSafeEqualStr(setupSecret.trim(), expectedSecret)) {
      recordFailedAttempt(db, ip);
      res.status(403).json({ error: 'Invalid setup secret token.' });
      return;
    }

    if (!email || typeof email !== 'string' || !email.includes('@')) {
      res.status(400).json({ error: 'A valid email address is required.' });
      return;
    }

    if (!password || typeof password !== 'string' || password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      return;
    }

    clearFailedAttempts(db, ip);

    const name = String(display_name || '').trim() || 'System Administrator';
    const passwordHash = await hashPassword(password);
    const adminId = generateId('adm');
    const now = new Date().toISOString();
    const normalizedEmail = email.toLowerCase().trim();

    execute(
      db,
      'INSERT INTO admins (id, email, password_hash, display_name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [adminId, normalizedEmail, passwordHash, name, 'superadmin', now, now]
    );

    const userAgent = req.headers['user-agent'];
    const { token, csrfToken } = createSession(db, adminId, ip, userAgent);
    setSessionCookie(req, res, token);

    res.json({
      success: true,
      csrfToken,
      user: {
        id: adminId,
        email: normalizedEmail,
        display_name: name,
        role: 'superadmin',
      },
    });
  } catch (err) {
    console.error('Error in /api/admin/setup:', err);
    res.status(500).json({ error: 'Failed to complete administrator setup' });
  }
});

router.post('/admin/login', async (req: Request, res: Response) => {
  try {
    if (!isValidSameOrigin(req)) {
      res.status(403).json({ error: 'Forbidden: Cross-origin request blocked' });
      return;
    }

    const db = await getDatabase();
    const ip = getClientIp(req);

    const rateCheck = checkRateLimit(db, ip);
    if (!rateCheck.allowed) {
      res.status(429).json({
        error: `Too many failed login attempts. Account temporarily locked. Please retry in ${rateCheck.retryAfterSec} seconds.`,
        retryAfter: rateCheck.retryAfterSec,
      });
      return;
    }

    const { email, password } = req.body || {};
    if (!email || typeof email !== 'string' || !password || typeof password !== 'string') {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const admin = queryOne<{ id: string; email: string; password_hash: string; display_name: string; role: string }>(
      db,
      'SELECT id, email, password_hash, display_name, role FROM admins WHERE email = ?',
      [email.toLowerCase().trim()]
    );

    if (!admin) {
      recordFailedAttempt(db, ip);
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const validPassword = await comparePassword(password, admin.password_hash);
    if (!validPassword) {
      recordFailedAttempt(db, ip);
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    // Transparently upgrade legacy bcrypt hashes to PBKDF2-SHA256
    if (!admin.password_hash.startsWith('pbkdf2_sha256$')) {
      const upgradedHash = await hashPassword(password);
      execute(db, 'UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?', [
        upgradedHash,
        new Date().toISOString(),
        admin.id,
      ]);
    }

    clearFailedAttempts(db, ip);

    const userAgent = req.headers['user-agent'];
    const { token, csrfToken } = createSession(db, admin.id, ip, userAgent);
    setSessionCookie(req, res, token);

    res.json({
      success: true,
      csrfToken,
      user: {
        id: admin.id,
        email: admin.email,
        display_name: admin.display_name,
        role: admin.role,
      },
    });
  } catch (err) {
    console.error('Error in /api/admin/login:', err);
    res.status(500).json({ error: 'Internal login error' });
  }
});

router.post('/admin/logout', async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const token = req.cookies?.admin_session;
    if (token && typeof token === 'string') {
      deleteSession(db, token);
    }
    clearSessionCookie(req, res);
    res.json({ success: true, message: 'Logged out successfully' });
  } catch {
    res.status(500).json({ error: 'Logout failed' });
  }
});

router.get('/admin/me', requireAdmin, async (req: Request, res: Response) => {
  res.json({
    user: (req as any).admin,
    csrfToken: (req as any).csrfToken,
  });
});

router.post('/admin/change-password', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const adminUser = (req as any).admin as AdminUser;
    const sessionToken = (req as any).sessionToken as string;
    const { currentPassword, newPassword } = req.body || {};

    if (!currentPassword || !newPassword || typeof newPassword !== 'string' || newPassword.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters long.' });
      return;
    }

    const admin = queryOne<{ password_hash: string }>(
      db,
      'SELECT password_hash FROM admins WHERE id = ?',
      [adminUser.id]
    );

    if (!admin) {
      res.status(404).json({ error: 'Admin record not found' });
      return;
    }

    const matches = await comparePassword(String(currentPassword), admin.password_hash);
    if (!matches) {
      res.status(400).json({ error: 'Current password does not match.' });
      return;
    }

    const newHash = await hashPassword(newPassword);
    execute(db, 'UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?', [
      newHash,
      new Date().toISOString(),
      adminUser.id,
    ]);

    deleteOtherSessions(db, adminUser.id, sessionToken);

    res.json({ success: true, message: 'Password updated successfully' });
  } catch {
    res.status(500).json({ error: 'Failed to update password' });
  }
});

router.get('/admin/sync-status', requireAdmin, async (_req: Request, res: Response) => {
  const cfg = getLiveSyncConfig();
  res.json({
    mode: 'bridge',
    configured: cfg.configured,
    liveSiteUrl: cfg.liveSiteUrl || null,
  });
});

router.post('/admin/sync-all', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const cfg = getLiveSyncConfig();
    if (!cfg.configured) {
      res.status(400).json({
        error: 'Live sync is not configured yet. Set LIVE_SITE_URL and LIVE_SYNC_SECRET (min 16 chars) in environment variables.',
      });
      return;
    }
    const db = await getDatabase();
    const genres = queryAll(db, 'SELECT * FROM genres');
    const shows = queryAll(db, 'SELECT * FROM tv_shows');
    const showGenres = queryAll(db, 'SELECT tv_show_id, genre_id FROM tv_show_genres');
    const seasons = queryAll(db, 'SELECT * FROM seasons');
    const episodes = queryAll(db, 'SELECT * FROM episodes');
    const settingsRows = queryAll<{ key: string; value: string }>(db, 'SELECT key, value FROM site_settings');
    const settings: Record<string, string> = {};
    for (const r of settingsRows) {
      if (!r.key.includes('secret') && !r.key.includes('password') && !r.key.includes('token')) {
        settings[r.key] = r.value;
      }
    }
    const mediaAssets = queryAll(db, "SELECT * FROM media_assets WHERE storage_provider = 'external'");

    const result = await pushLiveSync('full_snapshot', {
      data: { genres, shows, showGenres, seasons, episodes, settings, mediaAssets },
    });
    if (!result.synced) {
      res.status(502).json({ error: result.error || 'Failed to sync with live Cloudflare site' });
      return;
    }
    res.json({
      success: true,
      syncedShows: shows.length,
      syncedSeasons: seasons.length,
      syncedEpisodes: episodes.length,
      liveSiteUrl: cfg.liveSiteUrl,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Live sync failed' });
  }
});

// -----------------------------------------------------------------------------
// PROTECTED ADMIN CONTENT MANAGEMENT
// -----------------------------------------------------------------------------

async function handleAdminStats(_req: Request, res: Response) {
  try {
    const db = await getDatabase();

    const totalShows = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM tv_shows')?.c || 0;
    const publishedShows = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM tv_shows WHERE is_published = 1')?.c || 0;
    const draftShows = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM tv_shows WHERE is_published = 0')?.c || 0;
    const totalSeasons = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM seasons')?.c || 0;
    const totalEpisodes = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM episodes')?.c || 0;
    const totalGenres = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM genres')?.c || 0;
    const totalMedia = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM media_assets')?.c || 0;

    const recentlyUpdated = queryAll(
      db,
      `SELECT id, title, slug, is_published, imdb_rating, updated_at
       FROM tv_shows
       ORDER BY updated_at DESC
       LIMIT 5`
    );

    res.json({
      totalShows,
      publishedShows,
      draftShows,
      totalSeasons,
      totalEpisodes,
      totalGenres,
      totalMedia,
      recentlyUpdated,
    });
  } catch {
    res.status(500).json({ error: 'Failed to compute dashboard statistics' });
  }
}

router.get('/admin/stats', requireAdmin, handleAdminStats);
router.get('/admin/dashboard', requireAdmin, handleAdminStats);

async function handleAdminShowsList(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string, 10) || 20));
    const offset = (page - 1) * limit;

    const search = (req.query.search as string || '').trim();
    const status = (req.query.status as string || '').trim();
    const publication = req.query.publication as string;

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

    if (publication === 'published') {
      whereClauses.push('is_published = 1');
    } else if (publication === 'draft') {
      whereClauses.push('is_published = 0');
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const countRes = queryOne<{ count: number }>(db, `SELECT COUNT(*) as count FROM tv_shows ${whereSql}`, params);
    const total = countRes ? countRes.count : 0;

    const querySql = `
      SELECT id, title, slug, original_title, release_year, end_year, status, content_rating, imdb_rating,
             seasons_count, episodes_count, poster_url, backdrop_url, is_featured, is_trending, is_published,
             view_count, created_at, updated_at
      FROM tv_shows
      ${whereSql}
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?
    `;

    const shows = queryAll(db, querySql, [...params, limit, offset]);

    for (const show of shows) {
      show.genres = queryAll(
        db,
        `SELECT g.id, g.name, g.slug FROM genres g
         JOIN tv_show_genres tsg ON g.id = tsg.genre_id
         WHERE tsg.tv_show_id = ?`,
        [show.id]
      );
    }

    res.json({
      shows,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch {
    res.status(500).json({ error: 'Failed to list admin shows' });
  }
}

router.get('/admin/shows', requireAdmin, handleAdminShowsList);
router.get('/admin/series', requireAdmin, handleAdminShowsList);

async function handleAdminShowDetail(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const show = queryOne(db, 'SELECT * FROM tv_shows WHERE id = ?', [req.params.id]);
    if (!show) {
      res.status(404).json({ error: 'TV Show not found' });
      return;
    }

    show.genres = queryAll(
      db,
      `SELECT g.id, g.name, g.slug FROM genres g
       JOIN tv_show_genres tsg ON g.id = tsg.genre_id
       WHERE tsg.tv_show_id = ?`,
      [show.id]
    );

    const seasons = queryAll(
      db,
      'SELECT * FROM seasons WHERE tv_show_id = ? ORDER BY season_number ASC',
      [show.id]
    );

    for (const season of seasons) {
      const episodes = queryAll(
        db,
        'SELECT * FROM episodes WHERE season_id = ? ORDER BY display_order ASC, episode_number ASC',
        [season.id]
      );
      season.episodes = episodes.map(hydrateEpisode);
    }
    show.seasons = seasons;

    res.json(show);
  } catch {
    res.status(500).json({ error: 'Failed to fetch show' });
  }
}

router.get('/admin/shows/:id', requireAdmin, handleAdminShowDetail);
router.get('/admin/series/:id', requireAdmin, handleAdminShowDetail);

async function handleAdminCreateShow(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const body = req.body || {};

    if (!body.title || typeof body.title !== 'string' || !body.title.trim()) {
      res.status(400).json({ error: 'Series title is required' });
      return;
    }

    if (!isSafeMediaUrl(body.poster_url) || !isSafeMediaUrl(body.backdrop_url)) {
      res.status(400).json({ error: 'Poster and backdrop URLs must use http://, https://, or /api/media/ paths.' });
      return;
    }

    const status = VALID_STATUSES.has(body.status) ? body.status : 'Ongoing';
    const releaseYear = Math.min(2100, Math.max(1900, parseInt(body.release_year, 10) || new Date().getFullYear()));
    const endYear = body.end_year ? Math.min(2100, Math.max(1900, parseInt(body.end_year, 10))) : null;
    const imdbRating = Math.min(10, Math.max(0, parseFloat(body.imdb_rating) || 0.0));

    let slug = body.slug ? slugify(String(body.slug)) : slugify(body.title);
    if (!slug) slug = `show-${Date.now()}`;

    const existing = queryOne(db, 'SELECT id FROM tv_shows WHERE slug = ?', [slug]);
    if (existing) {
      slug = `${slug}-${Date.now().toString().slice(-4)}`;
    }

    const id = generateId('show');
    const now = new Date().toISOString();

    execute(
      db,
      `INSERT INTO tv_shows (
        id, title, slug, original_title, overview, full_description, release_year, end_year,
        status, content_rating, country, language, imdb_rating, seasons_count, episodes_count, cast_members,
        director, creator, poster_url, backdrop_url, youtube_trailer_id, seo_title,
        seo_meta_description, keywords, is_featured, is_trending, is_published, view_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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
        now,
      ]
    );

    if (Array.isArray(body.genre_ids)) {
      for (const genreId of body.genre_ids) {
        if (typeof genreId === 'string') {
          execute(db, 'INSERT OR IGNORE INTO tv_show_genres (tv_show_id, genre_id) VALUES (?, ?)', [id, genreId]);
        }
      }
    }

    const savedShow = queryOne(db, 'SELECT * FROM tv_shows WHERE id = ?', [id]);
    const savedGenres = queryAll<{ genre_id: string }>(db, 'SELECT genre_id FROM tv_show_genres WHERE tv_show_id = ?', [id]).map((g) => g.genre_id);
    const liveSync = savedShow ? await pushLiveSync('upsert_show', { show: savedShow, genre_ids: savedGenres }) : { configured: false, synced: false };

    res.status(201).json({ success: true, id, slug, liveSync });
  } catch (err) {
    console.error('Error creating show:', err);
    res.status(500).json({ error: 'Failed to create show' });
  }
}

router.post('/admin/shows', requireAdmin, handleAdminCreateShow);
router.post('/admin/series', requireAdmin, handleAdminCreateShow);

async function handleAdminUpdateShow(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const id = req.params.id;
    const body = req.body || {};

    const existing = queryOne(db, 'SELECT id FROM tv_shows WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'TV Show not found' });
      return;
    }

    if (!body.title || typeof body.title !== 'string' || !body.title.trim()) {
      res.status(400).json({ error: 'Series title is required' });
      return;
    }

    if (!isSafeMediaUrl(body.poster_url) || !isSafeMediaUrl(body.backdrop_url)) {
      res.status(400).json({ error: 'Poster and backdrop URLs must use http://, https://, or /api/media/ paths.' });
      return;
    }

    const slug = body.slug ? slugify(String(body.slug)) : slugify(body.title);
    if (!slug) {
      res.status(400).json({ error: 'Valid slug is required' });
      return;
    }

    const duplicate = queryOne(db, 'SELECT id FROM tv_shows WHERE slug = ? AND id != ?', [slug, id]);
    if (duplicate) {
      res.status(400).json({ error: `Slug "${slug}" is already in use by another TV series.` });
      return;
    }

    const status = VALID_STATUSES.has(body.status) ? body.status : 'Ongoing';
    const releaseYear = Math.min(2100, Math.max(1900, parseInt(body.release_year, 10) || new Date().getFullYear()));
    const endYear = body.end_year ? Math.min(2100, Math.max(1900, parseInt(body.end_year, 10))) : null;
    const imdbRating = Math.min(10, Math.max(0, parseFloat(body.imdb_rating) || 0.0));
    const now = new Date().toISOString();

    execute(
      db,
      `UPDATE tv_shows SET
        title = ?, slug = ?, original_title = ?, overview = ?, full_description = ?,
        release_year = ?, end_year = ?, status = ?, content_rating = ?, country = ?, language = ?,
        imdb_rating = ?, cast_members = ?, director = ?, creator = ?, poster_url = ?,
        backdrop_url = ?, youtube_trailer_id = ?, seo_title = ?, seo_meta_description = ?,
        keywords = ?, is_featured = ?, is_trending = ?, is_published = ?, updated_at = ?
      WHERE id = ?`,
      [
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
        id,
      ]
    );

    if (Array.isArray(body.genre_ids)) {
      execute(db, 'DELETE FROM tv_show_genres WHERE tv_show_id = ?', [id]);
      for (const genreId of body.genre_ids) {
        if (typeof genreId === 'string') {
          execute(db, 'INSERT OR IGNORE INTO tv_show_genres (tv_show_id, genre_id) VALUES (?, ?)', [id, genreId]);
        }
      }
    }

    const seasonsCount = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM seasons WHERE tv_show_id = ?', [id])?.c || 0;
    const episodesCount = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM episodes WHERE tv_show_id = ?', [id])?.c || 0;
    execute(db, 'UPDATE tv_shows SET seasons_count = ?, episodes_count = ? WHERE id = ?', [seasonsCount, episodesCount, id]);

    const savedShow = queryOne(db, 'SELECT * FROM tv_shows WHERE id = ?', [id]);
    const savedGenres = queryAll<{ genre_id: string }>(db, 'SELECT genre_id FROM tv_show_genres WHERE tv_show_id = ?', [id]).map((g) => g.genre_id);
    const liveSync = savedShow ? await pushLiveSync('upsert_show', { show: savedShow, genre_ids: savedGenres }) : { configured: false, synced: false };

    res.json({ success: true, id, slug, liveSync });
  } catch (err) {
    console.error('Error updating show:', err);
    res.status(500).json({ error: 'Failed to update show' });
  }
}

router.put('/admin/shows/:id', requireAdmin, handleAdminUpdateShow);
router.put('/admin/series/:id', requireAdmin, handleAdminUpdateShow);

async function handleAdminDeleteShow(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const id = req.params.id;
    const existing = queryOne(db, 'SELECT id FROM tv_shows WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'TV Show not found' });
      return;
    }
    execute(db, 'DELETE FROM tv_shows WHERE id = ?', [id]);
    const liveSync = await pushLiveSync('delete_show', { id });
    res.json({ success: true, message: 'TV Show deleted successfully', liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to delete show' });
  }
}

router.delete('/admin/shows/:id', requireAdmin, handleAdminDeleteShow);
router.delete('/admin/series/:id', requireAdmin, handleAdminDeleteShow);

// -----------------------------------------------------------------------------
// SEASONS MANAGEMENT
// -----------------------------------------------------------------------------

async function handleAdminShowSeasons(req: Request, res: Response) {
  try {
    const db = await getDatabase();
    const seasons = queryAll(
      db,
      'SELECT * FROM seasons WHERE tv_show_id = ? ORDER BY season_number ASC',
      [req.params.showId]
    );
    res.json(seasons);
  } catch {
    res.status(500).json({ error: 'Failed to fetch seasons' });
  }
}

router.get('/admin/shows/:showId/seasons', requireAdmin, handleAdminShowSeasons);
router.get('/admin/series/:showId/seasons', requireAdmin, handleAdminShowSeasons);

router.post('/admin/seasons', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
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
    } = req.body || {};

    if (!tv_show_id || !season_number) {
      res.status(400).json({ error: 'TV Show ID and season number are required.' });
      return;
    }

    if (!isSafeMediaUrl(poster_url)) {
      res.status(400).json({ error: 'Invalid season poster URL' });
      return;
    }
    if (
      !isSafeExternalUrl(all_episodes_watch_url) ||
      !isSafeExternalUrl(all_episodes_external_url) ||
      !isSafeExternalUrl(download_link)
    ) {
      res.status(400).json({ error: 'Invalid All Episodes URL (must be http/https)' });
      return;
    }

    const sNum = Math.max(1, parseInt(season_number, 10) || 1);
    const existing = queryOne(
      db,
      'SELECT id FROM seasons WHERE tv_show_id = ? AND season_number = ?',
      [tv_show_id, sNum]
    );
    if (existing) {
      res.status(400).json({ error: `Season ${sNum} already exists for this TV series.` });
      return;
    }

    const id = generateId('sea');
    const now = new Date().toISOString();

    execute(
      db,
      `INSERT INTO seasons (
        id, tv_show_id, season_number, title, overview, poster_url,
        all_episodes_count, all_episodes_resolution, all_episodes_language, all_episodes_watch_url, all_episodes_external_url, download_link, release_date,
        episode_count, display_order, is_published, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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
        now,
      ]
    );

    const seasonsCount = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM seasons WHERE tv_show_id = ?', [tv_show_id])?.c || 0;
    execute(db, 'UPDATE tv_shows SET seasons_count = ?, updated_at = ? WHERE id = ?', [seasonsCount, now, tv_show_id]);

    const savedSeason = queryOne(db, 'SELECT * FROM seasons WHERE id = ?', [id]);
    const liveSync = savedSeason ? await pushLiveSync('upsert_season', { season: savedSeason }) : { configured: false, synced: false };

    res.status(201).json({ success: true, id, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to create season' });
  }
});

router.put('/admin/seasons/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const id = req.params.id;
    const {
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
      display_order,
    } = req.body || {};

    const season = queryOne<{ tv_show_id: string }>(db, 'SELECT tv_show_id FROM seasons WHERE id = ?', [id]);
    if (!season) {
      res.status(404).json({ error: 'Season not found' });
      return;
    }

    if (!isSafeMediaUrl(poster_url)) {
      res.status(400).json({ error: 'Invalid season poster URL' });
      return;
    }
    if (
      !isSafeExternalUrl(all_episodes_watch_url) ||
      !isSafeExternalUrl(all_episodes_external_url) ||
      !isSafeExternalUrl(download_link)
    ) {
      res.status(400).json({ error: 'Invalid All Episodes URL (must be http/https)' });
      return;
    }

    const sNum = Math.max(1, parseInt(season_number, 10) || 1);
    const duplicate = queryOne(
      db,
      'SELECT id FROM seasons WHERE tv_show_id = ? AND season_number = ? AND id != ?',
      [season.tv_show_id, sNum, id]
    );
    if (duplicate) {
      res.status(400).json({ error: `Season ${sNum} already exists for this TV series.` });
      return;
    }

    const now = new Date().toISOString();
    execute(
      db,
      `UPDATE seasons SET
        season_number = ?, title = ?, overview = ?, poster_url = ?,
        all_episodes_count = ?, all_episodes_resolution = ?, all_episodes_language = ?, all_episodes_watch_url = ?, all_episodes_external_url = ?, download_link = ?, release_date = ?,
        display_order = ?, is_published = ?, updated_at = ?
      WHERE id = ?`,
      [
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
        parseInt(display_order, 10) || sNum,
        is_published ? 1 : 0,
        now,
        id,
      ]
    );

    execute(db, 'UPDATE episodes SET season_number = ? WHERE season_id = ?', [sNum, id]);
    execute(db, 'UPDATE tv_shows SET updated_at = ? WHERE id = ?', [now, season.tv_show_id]);

    const savedSeason = queryOne(db, 'SELECT * FROM seasons WHERE id = ?', [id]);
    const liveSync = savedSeason ? await pushLiveSync('upsert_season', { season: savedSeason }) : { configured: false, synced: false };

    res.json({ success: true, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to update season' });
  }
});

router.delete('/admin/seasons/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const id = req.params.id;
    const season = queryOne<{ tv_show_id: string }>(db, 'SELECT tv_show_id FROM seasons WHERE id = ?', [id]);
    if (!season) {
      res.status(404).json({ error: 'Season not found' });
      return;
    }

    execute(db, 'DELETE FROM seasons WHERE id = ?', [id]);

    const now = new Date().toISOString();
    const seasonsCount = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM seasons WHERE tv_show_id = ?', [season.tv_show_id])?.c || 0;
    const episodesCount = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM episodes WHERE tv_show_id = ?', [season.tv_show_id])?.c || 0;
    execute(db, 'UPDATE tv_shows SET seasons_count = ?, episodes_count = ?, updated_at = ? WHERE id = ?', [
      seasonsCount,
      episodesCount,
      now,
      season.tv_show_id,
    ]);

    const liveSync = await pushLiveSync('delete_season', { id, tv_show_id: season.tv_show_id });
    res.json({ success: true, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to delete season' });
  }
});

// -----------------------------------------------------------------------------
// EPISODES MANAGEMENT
// -----------------------------------------------------------------------------

router.get('/admin/seasons/:seasonId/episodes', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const episodes = queryAll(
      db,
      'SELECT * FROM episodes WHERE season_id = ? ORDER BY display_order ASC, episode_number ASC',
      [req.params.seasonId]
    ).map(hydrateEpisode);
    res.json(episodes);
  } catch {
    res.status(500).json({ error: 'Failed to fetch episodes' });
  }
});

router.put('/admin/seasons/:seasonId/episodes/reorder', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const { seasonId } = req.params;
    const { orderedIds } = req.body || {};

    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      res.status(400).json({ error: 'orderedIds array is required' });
      return;
    }

    const now = new Date().toISOString();
    for (let i = 0; i < orderedIds.length; i++) {
      const epId = String(orderedIds[i]);
      execute(db, 'UPDATE episodes SET display_order = ?, updated_at = ? WHERE id = ? AND season_id = ?', [
        i + 1,
        now,
        epId,
        seasonId,
      ]);
    }

    const liveSync = await pushLiveSync('reorder_episodes', { season_id: seasonId, orderedIds });
    res.json({ success: true, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to reorder episodes' });
  }
});

router.post('/admin/episodes', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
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
    } = req.body || {};

    if (!season_id) {
      res.status(400).json({ error: 'season_id is required' });
      return;
    }

    const season = queryOne<{ tv_show_id: string; season_number: number }>(
      db,
      'SELECT tv_show_id, season_number FROM seasons WHERE id = ?',
      [season_id]
    );

    if (!season) {
      res.status(404).json({ error: 'Season not found' });
      return;
    }

    if (
      !isSafeMediaUrl(thumbnail_url) ||
      !isSafeExternalUrl(video_url) ||
      !isSafeExternalUrl(external_watch_link) ||
      !isSafeExternalUrl(download_link)
    ) {
      res.status(400).json({ error: 'One or more episode URLs are invalid or unsafe.' });
      return;
    }

    const epNum = Math.max(1, parseInt(episode_number, 10) || 1);
    const existing = queryOne(
      db,
      'SELECT id FROM episodes WHERE season_id = ? AND episode_number = ?',
      [season_id, epNum]
    );

    if (existing) {
      res.status(400).json({ error: `Episode ${epNum} already exists in this season.` });
      return;
    }

    const id = generateId('ep');
    const now = new Date().toISOString();
    const sanitizedSources = parseVideoSources(video_sources);
    const sourceType = VALID_SOURCE_TYPES.has(video_source_type) ? video_source_type : 'embed';

    execute(
      db,
      `INSERT INTO episodes (
        id, season_id, tv_show_id, episode_number, season_number, title, description,
        thumbnail_url, release_date, runtime_minutes, video_source_type, video_url,
        external_watch_link, download_link, language, quality, video_sources,
        display_order, is_published, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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
        now,
      ]
    );

    const seasonEpCount = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM episodes WHERE season_id = ?', [season_id])?.c || 0;
    execute(db, 'UPDATE seasons SET episode_count = ?, updated_at = ? WHERE id = ?', [seasonEpCount, now, season_id]);

    const showEpCount = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM episodes WHERE tv_show_id = ?', [season.tv_show_id])?.c || 0;
    execute(db, 'UPDATE tv_shows SET episodes_count = ?, updated_at = ? WHERE id = ?', [showEpCount, now, season.tv_show_id]);

    const savedEp = queryOne(db, 'SELECT * FROM episodes WHERE id = ?', [id]);
    const liveSync = savedEp ? await pushLiveSync('upsert_episode', { episode: savedEp }) : { configured: false, synced: false };

    res.status(201).json({ success: true, id, liveSync });
  } catch (err) {
    console.error('Error creating episode:', err);
    res.status(500).json({ error: 'Failed to create episode' });
  }
});

router.put('/admin/episodes/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const id = req.params.id;
    const {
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
    } = req.body || {};

    const ep = queryOne<{ season_id: string; tv_show_id: string }>(db, 'SELECT season_id, tv_show_id FROM episodes WHERE id = ?', [id]);
    if (!ep) {
      res.status(404).json({ error: 'Episode not found' });
      return;
    }

    if (
      !isSafeMediaUrl(thumbnail_url) ||
      !isSafeExternalUrl(video_url) ||
      !isSafeExternalUrl(external_watch_link) ||
      !isSafeExternalUrl(download_link)
    ) {
      res.status(400).json({ error: 'One or more episode URLs are invalid or unsafe.' });
      return;
    }

    const epNum = Math.max(1, parseInt(episode_number, 10) || 1);
    const duplicate = queryOne(
      db,
      'SELECT id FROM episodes WHERE season_id = ? AND episode_number = ? AND id != ?',
      [ep.season_id, epNum, id]
    );
    if (duplicate) {
      res.status(400).json({ error: `Episode ${epNum} already exists in this season.` });
      return;
    }

    const now = new Date().toISOString();
    const sanitizedSources = parseVideoSources(video_sources);
    const sourceType = VALID_SOURCE_TYPES.has(video_source_type) ? video_source_type : 'embed';

    execute(
      db,
      `UPDATE episodes SET
        episode_number = ?, title = ?, description = ?, thumbnail_url = ?,
        release_date = ?, runtime_minutes = ?, video_source_type = ?, video_url = ?,
        external_watch_link = ?, download_link = ?, language = ?, quality = ?, video_sources = ?,
        display_order = ?, is_published = ?, updated_at = ?
      WHERE id = ?`,
      [
        epNum,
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
        id,
      ]
    );

    execute(db, 'UPDATE tv_shows SET updated_at = ? WHERE id = ?', [now, ep.tv_show_id]);

    const savedEp = queryOne(db, 'SELECT * FROM episodes WHERE id = ?', [id]);
    const liveSync = savedEp ? await pushLiveSync('upsert_episode', { episode: savedEp }) : { configured: false, synced: false };

    res.json({ success: true, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to update episode' });
  }
});

router.delete('/admin/episodes/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const id = req.params.id;
    const ep = queryOne<{ season_id: string; tv_show_id: string }>(db, 'SELECT season_id, tv_show_id FROM episodes WHERE id = ?', [id]);
    if (!ep) {
      res.status(404).json({ error: 'Episode not found' });
      return;
    }

    execute(db, 'DELETE FROM episodes WHERE id = ?', [id]);

    const now = new Date().toISOString();
    const seasonEpCount = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM episodes WHERE season_id = ?', [ep.season_id])?.c || 0;
    execute(db, 'UPDATE seasons SET episode_count = ?, updated_at = ? WHERE id = ?', [seasonEpCount, now, ep.season_id]);

    const showEpCount = queryOne<{ c: number }>(db, 'SELECT COUNT(*) as c FROM episodes WHERE tv_show_id = ?', [ep.tv_show_id])?.c || 0;
    execute(db, 'UPDATE tv_shows SET episodes_count = ?, updated_at = ? WHERE id = ?', [showEpCount, now, ep.tv_show_id]);

    const liveSync = await pushLiveSync('delete_episode', { id, season_id: ep.season_id, tv_show_id: ep.tv_show_id });
    res.json({ success: true, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to delete episode' });
  }
});

// -----------------------------------------------------------------------------
// GENRES CRUD
// -----------------------------------------------------------------------------

router.get('/admin/genres', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const genres = queryAll(
      db,
      `SELECT g.id, g.name, g.slug, g.description, COUNT(tsg.tv_show_id) as show_count
       FROM genres g
       LEFT JOIN tv_show_genres tsg ON g.id = tsg.genre_id
       GROUP BY g.id
       ORDER BY g.name ASC`
    );
    res.json(genres);
  } catch {
    res.status(500).json({ error: 'Failed to fetch genres' });
  }
});

router.post('/admin/genres', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const { name, slug, description } = req.body || {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Genre name is required' });
      return;
    }

    const genSlug = slug ? slugify(String(slug)) : slugify(name);
    if (!genSlug) {
      res.status(400).json({ error: 'Valid genre slug is required' });
      return;
    }

    const existing = queryOne(db, 'SELECT id FROM genres WHERE slug = ? OR name = ?', [genSlug, name.trim()]);
    if (existing) {
      res.status(400).json({ error: 'A genre with this name or slug already exists' });
      return;
    }

    const id = generateId('genre');
    execute(db, 'INSERT INTO genres (id, name, slug, description) VALUES (?, ?, ?, ?)', [
      id,
      name.trim(),
      genSlug,
      String(description || '').trim(),
    ]);

    const liveSync = await pushLiveSync('upsert_genre', {
      genre: { id, name: name.trim(), slug: genSlug, description: String(description || '').trim() },
    });

    res.status(201).json({ success: true, id, name: name.trim(), slug: genSlug, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to create genre' });
  }
});

router.put('/admin/genres/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const { id } = req.params;
    const { name, slug, description } = req.body || {};

    const existing = queryOne(db, 'SELECT id FROM genres WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Genre not found' });
      return;
    }

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Genre name is required' });
      return;
    }

    const genSlug = slug ? slugify(String(slug)) : slugify(name);
    const duplicate = queryOne(db, 'SELECT id FROM genres WHERE (slug = ? OR name = ?) AND id != ?', [
      genSlug,
      name.trim(),
      id,
    ]);
    if (duplicate) {
      res.status(400).json({ error: 'Another genre already uses this name or slug' });
      return;
    }

    execute(db, 'UPDATE genres SET name = ?, slug = ?, description = ? WHERE id = ?', [
      name.trim(),
      genSlug,
      String(description || '').trim(),
      id,
    ]);

    const liveSync = await pushLiveSync('upsert_genre', {
      genre: { id, name: name.trim(), slug: genSlug, description: String(description || '').trim() },
    });

    res.json({ success: true, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to update genre' });
  }
});

router.delete('/admin/genres/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    execute(db, 'DELETE FROM genres WHERE id = ?', [req.params.id]);
    const liveSync = await pushLiveSync('delete_genre', { id: req.params.id });
    res.json({ success: true, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to delete genre' });
  }
});

// -----------------------------------------------------------------------------
// SITE SETTINGS
// -----------------------------------------------------------------------------

router.get('/admin/settings', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const rows = queryAll<{ key: string; value: string }>(db, 'SELECT key, value FROM site_settings');
    const settings: Record<string, string> = {};
    for (const r of rows) {
      settings[r.key] = r.value;
    }
    res.json(settings);
  } catch {
    res.status(500).json({ error: 'Failed to load settings' });
  }
});

router.put('/admin/settings', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const updates = req.body || {};
    const now = new Date().toISOString();

    for (const [key, value] of Object.entries(updates)) {
      if (!/^[a-z0-9_]{1,64}$/i.test(key)) continue;
      if (key.includes('secret') || key.includes('password') || key.includes('token')) continue;
      const existing = queryOne(db, 'SELECT key FROM site_settings WHERE key = ?', [key]);
      if (existing) {
        execute(db, 'UPDATE site_settings SET value = ?, updated_at = ? WHERE key = ?', [String(value ?? ''), now, key]);
      } else {
        execute(db, 'INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)', [key, String(value ?? ''), now]);
      }
    }

    const liveSync = await pushLiveSync('upsert_settings', { settings: updates });
    res.json({ success: true, message: 'Settings saved successfully', liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// -----------------------------------------------------------------------------
// MEDIA LIBRARY & LOCAL UPLOAD STORAGE
// -----------------------------------------------------------------------------

router.get('/admin/media', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const assets = queryAll(db, 'SELECT * FROM media_assets ORDER BY created_at DESC');
    res.json({
      assets,
      r2Configured: false,
      storageMode: 'external-only',
      maxUploadMb: 5,
    });
  } catch {
    res.status(500).json({ error: 'Failed to load media library' });
  }
});

router.post('/admin/upload', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const contentType = req.headers['content-type'] || '';

    let fileBuffer: Buffer | null = null;
    let originalFilename = 'image';

    if (contentType.includes('multipart/form-data')) {
      const parsed = await readMultipartFile(req);
      if (!parsed) {
        res.status(400).json({ error: 'No image file found in multipart upload.' });
        return;
      }
      fileBuffer = parsed.buffer;
      originalFilename = parsed.filename;
    } else {
      const { url, filename, base64Data } = req.body || {};

      if (url && typeof url === 'string') {
        const trimmedUrl = normalizeMediaUrl(url);
        if (!isSafeExternalUrl(trimmedUrl)) {
          res.status(400).json({ error: 'Invalid external image URL. Only http:// and https:// URLs are allowed.' });
          return;
        }
        const id = generateId('media');
        const key = `ext_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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
        execute(
          db,
          'INSERT INTO media_assets (id, storage_key, url, filename, mime_type, size_bytes, storage_provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [asset.id, asset.storage_key, asset.url, asset.filename, asset.mime_type, asset.size_bytes, asset.storage_provider, asset.created_at]
        );
        const liveSync = await pushLiveSync('upsert_media', { asset });
        res.status(201).json({ success: true, asset, url: asset.url, storageKey: key, source: 'external', liveSync });
        return;
      }

      if (base64Data && typeof base64Data === 'string') {
        const match = base64Data.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/i);
        if (!match) {
          res.status(400).json({ error: 'Invalid image format. Allowed formats: JPEG, PNG, WebP.' });
          return;
        }
        fileBuffer = Buffer.from(match[2], 'base64');
        originalFilename = String(filename || 'upload');
      }
    }

    if (!fileBuffer) {
      res.status(400).json({ error: 'No valid image file or URL provided.' });
      return;
    }

    if (fileBuffer.length > MAX_UPLOAD_BYTES) {
      res.status(400).json({ error: 'File size exceeds maximum allowed upload size (5MB).' });
      return;
    }

    const detected = detectImageType(fileBuffer);
    if (!detected) {
      res.status(400).json({ error: 'Invalid image binary signature. Allowed formats: JPEG, PNG, WebP.' });
      return;
    }

    if (!fs.existsSync(UPLOAD_DIR)) {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    }

    const key = `img_${Date.now()}_${Math.random().toString(36).slice(2, 10)}.${detected.ext}`;
    const targetPath = path.resolve(UPLOAD_DIR, key);
    if (!targetPath.startsWith(UPLOAD_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid storage path' });
      return;
    }

    fs.writeFileSync(targetPath, fileBuffer);

    const id = generateId('media');
    const url = `/api/media/${key}`;
    const now = new Date().toISOString();
    const cleanFilename = path.basename(originalFilename).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100) || key;

    const asset = {
      id,
      storage_key: key,
      url,
      filename: cleanFilename,
      mime_type: detected.mime,
      size_bytes: fileBuffer.length,
      storage_provider: 'local',
      created_at: now,
    };

    execute(
      db,
      'INSERT INTO media_assets (id, storage_key, url, filename, mime_type, size_bytes, storage_provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [asset.id, asset.storage_key, asset.url, asset.filename, asset.mime_type, asset.size_bytes, asset.storage_provider, asset.created_at]
    );

    res.status(201).json({
      success: true,
      asset,
      url: asset.url,
      storageKey: key,
      source: 'local',
    });
  } catch (err: any) {
    console.error('Upload failed:', err);
    res.status(400).json({ error: err?.message || 'Upload failed' });
  }
});

router.delete('/admin/media/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const db = await getDatabase();
    const asset = queryOne<{ id: string; storage_key: string; url: string; storage_provider: string }>(
      db,
      'SELECT id, storage_key, url, storage_provider FROM media_assets WHERE id = ?',
      [req.params.id]
    );

    if (!asset) {
      res.status(404).json({ error: 'Media asset not found' });
      return;
    }

    // Check if asset is currently referenced anywhere
    const usedInShow = queryOne<{ title: string }>(
      db,
      'SELECT title FROM tv_shows WHERE poster_url = ? OR backdrop_url = ? LIMIT 1',
      [asset.url, asset.url]
    );
    if (usedInShow) {
      res.status(409).json({ error: `Cannot delete: image is currently used by series "${usedInShow.title}".` });
      return;
    }

    const usedInSeason = queryOne<{ title: string }>(
      db,
      'SELECT title FROM seasons WHERE poster_url = ? LIMIT 1',
      [asset.url]
    );
    if (usedInSeason) {
      res.status(409).json({ error: `Cannot delete: image is currently used by season "${usedInSeason.title}".` });
      return;
    }

    const usedInEpisode = queryOne<{ title: string }>(
      db,
      'SELECT title FROM episodes WHERE thumbnail_url = ? LIMIT 1',
      [asset.url]
    );
    if (usedInEpisode) {
      res.status(409).json({ error: `Cannot delete: image is currently used by episode "${usedInEpisode.title}".` });
      return;
    }

    if (asset.storage_provider === 'local' && /^[a-zA-Z0-9._-]+$/.test(asset.storage_key)) {
      const filePath = path.resolve(UPLOAD_DIR, asset.storage_key);
      if (filePath.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }

    execute(db, 'DELETE FROM media_assets WHERE id = ?', [asset.id]);
    const liveSync = await pushLiveSync('delete_media', { id: asset.id });
    res.json({ success: true, liveSync });
  } catch {
    res.status(500).json({ error: 'Failed to delete media asset' });
  }
});
