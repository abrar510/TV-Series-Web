/**
 * Shared utilities for normalizing and resolving external poster, backdrop,
 * and episode thumbnail URLs across public and admin views.
 */

function extractGoogleDriveFileId(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();

    if (host === 'drive.google.com' || host === 'docs.google.com') {
      const fileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
      if (fileMatch) return fileMatch[1];

      const dMatch = parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
      if (dMatch) return dMatch[1];

      const idParam = parsed.searchParams.get('id');
      if (idParam && /^[a-zA-Z0-9_-]{10,}$/.test(idParam)) return idParam;
    }

    if (host === 'lh3.googleusercontent.com') {
      const lhMatch = parsed.pathname.match(/^\/d\/([a-zA-Z0-9_-]+)/);
      if (lhMatch) return lhMatch[1];
    }
  } catch {
    return null;
  }
  return null;
}

export function normalizeImageUrl(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if (!trimmed) return '';

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:') || lower.startsWith('data:text/html')) {
    return '';
  }

  // Relative local/API assets or legacy data:image URIs
  if (
    trimmed.startsWith('/api/media/') ||
    trimmed.startsWith('/assets/') ||
    trimmed.startsWith('/src/assets/') ||
    lower.startsWith('data:image/')
  ) {
    return trimmed.includes('..') ? '' : trimmed;
  }

  // Protocol-relative URLs -> HTTPS
  if (trimmed.startsWith('//')) {
    trimmed = `https:${trimmed}`;
  }

  // Bare domain URLs without scheme (e.g. image.tmdb.org/t/p/w500/...)
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/|$)/.test(trimmed)) {
      trimmed = `https://${trimmed}`;
    } else {
      return '';
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }

    const host = parsed.hostname.toLowerCase();

    // Google Drive share links -> direct Googleusercontent image URL
    const driveId = extractGoogleDriveFileId(parsed.toString());
    if (driveId) {
      return `https://lh3.googleusercontent.com/d/${driveId}`;
    }

    // Dropbox share links -> direct raw image stream
    if (host === 'www.dropbox.com' || host === 'dropbox.com') {
      parsed.searchParams.delete('dl');
      parsed.searchParams.set('raw', '1');
      return parsed.toString();
    }

    // GitHub blob view links -> raw.githubusercontent.com
    if (host === 'github.com') {
      const ghMatch = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
      if (ghMatch) {
        return `https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/${ghMatch[3]}`;
      }
    }

    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Generates an ordered list of deduplicated image URL candidates, expanding
 * Google Drive IDs with a reliable thumbnail fallback and appending secondary fallbacks.
 */
export function getImageCandidates(
  primary?: string | null,
  fallback?: string | null
): string[] {
  const candidates: string[] = [];

  const pushExpanded = (raw?: string | null) => {
    if (!raw) return;
    const normalized = normalizeImageUrl(raw);
    if (!normalized) return;
    candidates.push(normalized);

    const driveId = extractGoogleDriveFileId(normalized) || extractGoogleDriveFileId(raw.trim());
    if (driveId) {
      candidates.push(`https://lh3.googleusercontent.com/d/${driveId}`);
      candidates.push(`https://drive.google.com/thumbnail?id=${driveId}&sz=w1200`);
    }
  };

  pushExpanded(primary);
  pushExpanded(fallback);

  return Array.from(new Set(candidates.filter(Boolean)));
}
