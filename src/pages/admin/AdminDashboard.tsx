import React, { useState, useEffect } from 'react';
import { DashboardStats } from '../../types';
import { adminApi, LiveSyncStatus } from '../../services/api';
import {
  Film,
  CheckCircle2,
  FileEdit,
  FolderTree,
  PlaySquare,
  PlusCircle,
  ArrowRight,
  Clock,
  AlertCircle,
  RefreshCw,
  Globe,
} from 'lucide-react';

interface AdminDashboardProps {
  onSelectTab: (tab: string) => void;
  onEditShow: (id: string) => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ onSelectTab, onEditShow }) => {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [syncStatus, setSyncStatus] = useState<LiveSyncStatus | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStats = async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, syncData] = await Promise.all([
        adminApi.getStats(),
        adminApi.getSyncStatus().catch(() => null),
      ]);
      setStats(data);
      setSyncStatus(syncData);
    } catch (err: any) {
      setError(err?.message || 'Failed to load dashboard statistics from database.');
    } finally {
      setLoading(false);
    }
  };

  const handleSyncAll = async () => {
    setSyncingAll(true);
    setSyncNotice(null);
    try {
      const res = await adminApi.syncAllToLive();
      setSyncNotice({
        type: 'success',
        text: `Synced ${res.syncedShows} shows, ${res.syncedSeasons} seasons, and ${res.syncedEpisodes} episodes to ${res.liveSiteUrl}.`,
      });
    } catch (err: any) {
      setSyncNotice({
        type: 'error',
        text: err?.message || 'Failed to sync catalog to live Cloudflare site.',
      });
    } finally {
      setSyncingAll(false);
    }
  };

  useEffect(() => {
    loadStats();
  }, []);

  if (loading) {
    return (
      <div className="min-h-[50vh] flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-rose-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const statCards = [
    { label: 'Total TV Shows', value: stats?.totalShows || 0, icon: Film, color: 'text-rose-500' },
    { label: 'Published Shows', value: stats?.publishedShows || 0, icon: CheckCircle2, color: 'text-emerald-500' },
    { label: 'Draft Shows', value: stats?.draftShows || 0, icon: FileEdit, color: 'text-amber-500' },
    { label: 'Total Seasons', value: stats?.totalSeasons || 0, icon: FolderTree, color: 'text-sky-500' },
    { label: 'Total Episodes', value: stats?.totalEpisodes || 0, icon: PlaySquare, color: 'text-indigo-500' },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-white tracking-tight">Admin Overview</h1>
          <p className="text-xs text-neutral-400 mt-1">
            Live catalog statistics from your database.
          </p>
        </div>

        <button
          onClick={() => onSelectTab('add-show')}
          className="flex items-center gap-2 px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer shadow-md self-start sm:self-auto"
        >
          <PlusCircle className="w-4 h-4" />
          <span>Add New Series</span>
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-950/60 border border-rose-800 text-xs text-rose-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            onClick={loadStats}
            className="px-3 py-1 rounded bg-rose-900/60 hover:bg-rose-800 text-white text-xs cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5 sm:gap-4">
        {statCards.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="p-4 rounded-xl bg-neutral-900/60 border border-neutral-800 flex flex-col justify-between"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-neutral-400">{stat.label}</span>
                <Icon className={`w-4 h-4 ${stat.color}`} />
              </div>
              <div className="mt-3 text-2xl font-black font-mono text-white tabular-nums">
                {stat.value}
              </div>
            </div>
          );
        })}
      </div>

      <div className="rounded-xl bg-neutral-900/40 border border-neutral-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-neutral-400" />
            <h3 className="text-sm font-bold text-white">Recently Updated Series</h3>
          </div>
          <button
            onClick={() => onSelectTab('shows')}
            className="text-xs font-semibold text-rose-500 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
          >
            <span>View All</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {stats?.recentlyUpdated && stats.recentlyUpdated.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-neutral-950/80 text-neutral-400 border-b border-neutral-800 font-medium">
                <tr>
                  <th className="px-5 py-3">Series Title</th>
                  <th className="px-5 py-3">Slug</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">IMDb</th>
                  <th className="px-5 py-3">Last Modified</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-800/60 text-neutral-300">
                {stats.recentlyUpdated.map((show) => (
                  <tr key={show.id} className="hover:bg-neutral-900/50 transition-colors">
                    <td className="px-5 py-3 font-semibold text-white truncate max-w-xs">{show.title}</td>
                    <td className="px-5 py-3 font-mono text-neutral-400">{show.slug}</td>
                    <td className="px-5 py-3">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${
                          show.is_published
                            ? 'bg-emerald-950/60 text-emerald-400 border border-emerald-800/60'
                            : 'bg-neutral-800 text-neutral-400'
                        }`}
                      >
                        {show.is_published ? 'Published' : 'Draft'}
                      </span>
                    </td>
                    <td className="px-5 py-3 font-mono text-amber-400">★ {show.imdb_rating.toFixed(1)}</td>
                    <td className="px-5 py-3 text-neutral-500 font-mono">
                      {new Date(show.updated_at).toLocaleDateString()}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <button
                        onClick={() => onEditShow(show.id)}
                        className="text-xs font-semibold text-rose-400 hover:text-rose-300 transition-colors cursor-pointer"
                      >
                        Edit →
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-8 text-center text-xs text-neutral-500">
            No TV series recorded in database yet. Click <strong>Add New Series</strong> to create your first title.
          </div>
        )}
      </div>

      {syncStatus?.mode === 'bridge' ? (
        <div className="p-5 rounded-xl bg-neutral-900/40 border border-neutral-800 text-xs text-neutral-300 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Globe
                className={`w-4 h-4 shrink-0 ${
                  syncStatus.configured ? 'text-emerald-400' : 'text-amber-400'
                }`}
              />
              <div>
                <h4 className="font-semibold text-white">
                  Live Cloudflare Auto-Sync{' '}
                  <span
                    className={`ml-1.5 inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                      syncStatus.configured
                        ? 'bg-emerald-950/70 text-emerald-400 border border-emerald-800/70'
                        : 'bg-amber-950/70 text-amber-300 border border-amber-800/70'
                    }`}
                  >
                    {syncStatus.configured ? 'Active' : 'Setup Required'}
                  </span>
                </h4>
                {syncStatus.configured && syncStatus.liveSiteUrl ? (
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    Every create, edit, and delete automatically pushes live to{' '}
                    <span className="font-mono text-neutral-200">{syncStatus.liveSiteUrl}</span>.
                  </p>
                ) : (
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    This preview saves to local SQLite. Configure <code className="font-mono text-neutral-200">LIVE_SITE_URL</code> and{' '}
                    <code className="font-mono text-neutral-200">LIVE_SYNC_SECRET</code> (min 16 chars) in both Cloudflare Worker Secrets and AI Studio environment variables to mirror posts instantly to your live Cloudflare site.
                  </p>
                )}
              </div>
            </div>

            {syncStatus.configured && (
              <button
                type="button"
                onClick={handleSyncAll}
                disabled={syncingAll}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 shrink-0 self-start sm:self-auto"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
                <span>{syncingAll ? 'Syncing All...' : 'Sync All Local Data to Live Site'}</span>
              </button>
            )}
          </div>

          {syncNotice && (
            <div
              className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
                syncNotice.type === 'success'
                  ? 'bg-emerald-950/50 border-emerald-800 text-emerald-200'
                  : 'bg-rose-950/50 border-rose-800 text-rose-200'
              }`}
            >
              {syncNotice.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <span>{syncNotice.text}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="p-5 rounded-xl bg-neutral-900/30 border border-neutral-800 text-xs text-neutral-400 space-y-2">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-emerald-400 shrink-0" />
            <h4 className="font-semibold text-neutral-200">Cloudflare D1 Live Connection Active</h4>
          </div>
          <p className="leading-relaxed">
            All series, seasons, episodes, genres, media records, and site settings save directly to your Cloudflare D1 binding{' '}
            <code className="text-neutral-200 font-mono">DB</code> (<code className="text-neutral-300 font-mono">tv-series-db</code>).
            {syncStatus?.syncEndpointReady
              ? ' Remote Live Sync webhook receiver is enabled.'
              : ' To push posts automatically from AI Studio preview, set LIVE_SYNC_SECRET in Worker Secrets.'}
          </p>
        </div>
      )}
    </div>
  );
};
