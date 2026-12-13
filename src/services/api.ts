import {
  TvShow,
  Genre,
  Season,
  Episode,
  RecentEpisode,
  DashboardStats,
  SiteSettings,
  AdminUser,
  MediaAsset,
} from '../types';

export interface LiveSyncResult {
  configured: boolean;
  synced: boolean;
  error?: string;
}

export interface LiveSyncStatus {
  mode: 'bridge' | 'direct-d1';
  configured: boolean;
  liveSiteUrl?: string | null;
  syncEndpointReady?: boolean;
}

let memoryCsrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  memoryCsrfToken = token;
}

export function getCsrfToken(): string | null {
  return memoryCsrfToken;
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  const method = (options.method || 'GET').toUpperCase();

  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && memoryCsrfToken) {
    headers.set('X-CSRF-Token', memoryCsrfToken);
  }

  const res = await fetch(endpoint, {
    ...options,
    headers,
    credentials: 'include',
  });

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const text = await res.text();
    if (!res.ok) {
      throw new Error(text || `Server error (${res.status})`);
    }
    throw new Error('Unexpected non-JSON response from API.');
  }

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }

  return data as T;
}

// -----------------------------------------------------------------------------
// Public API Calls
// -----------------------------------------------------------------------------

export const publicApi = {
  getShows: (
    params: {
      page?: number;
      limit?: number;
      search?: string;
      genre?: string;
      status?: string;
      year?: number;
      sort?: string;
      featured?: boolean;
      trending?: boolean;
    } = {}
  ) => {
    const sp = new URLSearchParams();
    if (params.page) sp.set('page', String(params.page));
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.search) sp.set('search', params.search);
    if (params.genre) sp.set('genre', params.genre);
    if (params.status) sp.set('status', params.status);
    if (params.year) sp.set('year', String(params.year));
    if (params.sort) sp.set('sort', params.sort);
    if (params.featured) sp.set('featured', 'true');
    if (params.trending) sp.set('trending', 'true');

    return request<{
      shows: TvShow[];
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    }>(`/api/shows?${sp.toString()}`);
  },

  getShowBySlug: (slug: string) => {
    return request<TvShow>(`/api/shows/${encodeURIComponent(slug)}`);
  },

  getShowSeasons: (slug: string) => {
    return request<Season[]>(`/api/shows/${encodeURIComponent(slug)}/seasons`);
  },

  getShowEpisodes: (slug: string, seasonNumber?: number) => {
    const q = seasonNumber ? `?season=${seasonNumber}` : '';
    return request<Episode[]>(`/api/shows/${encodeURIComponent(slug)}/episodes${q}`);
  },

  getRecentEpisodes: (limit = 8) => {
    return request<RecentEpisode[]>(`/api/episodes/recent?limit=${limit}`);
  },

  getGenres: () => {
    return request<Genre[]>('/api/genres');
  },

  search: (query: string) => {
    return request<TvShow[]>(`/api/search?q=${encodeURIComponent(query)}`);
  },

  getPublicSettings: () => {
    return request<SiteSettings>('/api/settings/public');
  },
};

// -----------------------------------------------------------------------------
// Admin API Calls
// -----------------------------------------------------------------------------

export const adminApi = {
  getSetupStatus: () => {
    return request<{ needsSetup: boolean; adminCount: number; setupSecretConfigured: boolean }>(
      '/api/admin/setup-status'
    );
  },

  setupInitialAdmin: (data: {
    setupSecret: string;
    email: string;
    password: string;
    display_name: string;
  }) => {
    return request<{ success: boolean; csrfToken: string; user: AdminUser }>('/api/admin/setup', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  login: (credentials: { email: string; password: string }) => {
    return request<{ success: boolean; csrfToken: string; user: AdminUser }>('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    });
  },

  logout: () => {
    return request<{ success: boolean }>('/api/admin/logout', { method: 'POST' });
  },

  getMe: () => {
    return request<{ user: AdminUser; csrfToken: string }>('/api/admin/me');
  },

  changePassword: (data: { currentPassword: string; newPassword: string }) => {
    return request<{ success: boolean; message: string }>('/api/admin/change-password', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getStats: () => {
    return request<DashboardStats>('/api/admin/stats');
  },

  getShows: (
    params: { page?: number; limit?: number; search?: string; status?: string; publication?: string } = {}
  ) => {
    const sp = new URLSearchParams();
    if (params.page) sp.set('page', String(params.page));
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.search) sp.set('search', params.search);
    if (params.status) sp.set('status', params.status);
    if (params.publication) sp.set('publication', params.publication);

    return request<{
      shows: TvShow[];
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    }>(`/api/admin/shows?${sp.toString()}`);
  },

  getShowById: (id: string) => {
    return request<TvShow>(`/api/admin/shows/${encodeURIComponent(id)}`);
  },

  createShow: (showData: any) => {
    return request<{ success: boolean; id: string; slug: string; liveSync?: LiveSyncResult }>('/api/admin/shows', {
      method: 'POST',
      body: JSON.stringify(showData),
    });
  },

  updateShow: (id: string, showData: any) => {
    return request<{ success: boolean; id: string; slug: string; liveSync?: LiveSyncResult }>(
      `/api/admin/shows/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(showData),
      }
    );
  },

  deleteShow: (id: string) => {
    return request<{ success: boolean; liveSync?: LiveSyncResult }>(`/api/admin/shows/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Seasons
  getSeasonsForShow: (showId: string) => {
    return request<Season[]>(`/api/admin/shows/${encodeURIComponent(showId)}/seasons`);
  },

  createSeason: (seasonData: any) => {
    return request<{ success: boolean; id: string; liveSync?: LiveSyncResult }>('/api/admin/seasons', {
      method: 'POST',
      body: JSON.stringify(seasonData),
    });
  },

  updateSeason: (id: string, seasonData: any) => {
    return request<{ success: boolean; liveSync?: LiveSyncResult }>(`/api/admin/seasons/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(seasonData),
    });
  },

  deleteSeason: (id: string) => {
    return request<{ success: boolean; liveSync?: LiveSyncResult }>(`/api/admin/seasons/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Episodes
  getEpisodesForSeason: (seasonId: string) => {
    return request<Episode[]>(`/api/admin/seasons/${encodeURIComponent(seasonId)}/episodes`);
  },

  reorderEpisodes: (seasonId: string, orderedIds: string[]) => {
    return request<{ success: boolean; liveSync?: LiveSyncResult }>(
      `/api/admin/seasons/${encodeURIComponent(seasonId)}/episodes/reorder`,
      {
        method: 'PUT',
        body: JSON.stringify({ orderedIds }),
      }
    );
  },

  createEpisode: (episodeData: any) => {
    return request<{ success: boolean; id: string; liveSync?: LiveSyncResult }>('/api/admin/episodes', {
      method: 'POST',
      body: JSON.stringify(episodeData),
    });
  },

  updateEpisode: (id: string, episodeData: any) => {
    return request<{ success: boolean; liveSync?: LiveSyncResult }>(`/api/admin/episodes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(episodeData),
    });
  },

  deleteEpisode: (id: string) => {
    return request<{ success: boolean; liveSync?: LiveSyncResult }>(`/api/admin/episodes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Genres
  getGenres: () => {
    return request<Genre[]>('/api/admin/genres');
  },

  createGenre: (data: { name: string; slug?: string; description?: string }) => {
    return request<{ success: boolean; id: string; name: string; slug: string; liveSync?: LiveSyncResult }>('/api/admin/genres', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  updateGenre: (id: string, data: { name: string; slug?: string; description?: string }) => {
    return request<{ success: boolean; liveSync?: LiveSyncResult }>(`/api/admin/genres/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  deleteGenre: (id: string) => {
    return request<{ success: boolean; liveSync?: LiveSyncResult }>(`/api/admin/genres/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Settings
  getSettings: () => {
    return request<SiteSettings>('/api/admin/settings');
  },

  updateSettings: (settings: Partial<SiteSettings>) => {
    return request<{ success: boolean; message: string; liveSync?: LiveSyncResult }>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  },

  // Media Library & Uploads
  getMedia: () => {
    return request<{
      assets: MediaAsset[];
      r2Configured: boolean;
      storageMode: string;
      maxUploadMb: number;
    }>('/api/admin/media');
  },

  uploadFile: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return request<{ success: boolean; asset: MediaAsset; url: string; storageKey: string; source: string; liveSync?: LiveSyncResult }>(
      '/api/admin/upload',
      {
        method: 'POST',
        body: formData,
      }
    );
  },

  registerExternalImage: (url: string, filename?: string) => {
    return request<{ success: boolean; asset: MediaAsset; url: string; storageKey: string; source: string; liveSync?: LiveSyncResult }>(
      '/api/admin/upload',
      {
        method: 'POST',
        body: JSON.stringify({ url, filename }),
      }
    );
  },

  deleteMedia: (id: string) => {
    return request<{ success: boolean; liveSync?: LiveSyncResult }>(`/api/admin/media/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Live Website Sync
  getSyncStatus: () => {
    return request<LiveSyncStatus>('/api/admin/sync-status');
  },

  syncAllToLive: () => {
    return request<{
      success: boolean;
      syncedShows: number;
      syncedSeasons: number;
      syncedEpisodes: number;
      liveSiteUrl: string;
    }>('/api/admin/sync-all', { method: 'POST' });
  },
};
