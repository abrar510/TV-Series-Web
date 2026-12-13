import React, { useState, useEffect } from 'react';
import { DashboardStats } from '../../types';
import { adminApi } from '../../services/api';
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
} from 'lucide-react';

interface AdminDashboardProps {
  onSelectTab: (tab: string) => void;
  onEditShow: (id: string) => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ onSelectTab, onEditShow }) => {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStats = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await adminApi.getStats();
      setStats(data);
    } catch (err: any) {
      setError(err?.message || 'Failed to load dashboard statistics from database.');
    } finally {
      setLoading(false);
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

      <div className="p-5 rounded-xl bg-neutral-900/30 border border-neutral-800 text-xs text-neutral-400 space-y-2">
        <h4 className="font-semibold text-neutral-200">Cloudflare D1 Database Configuration</h4>
        <p className="leading-relaxed">
          All series, seasons, episodes, genres, media records, and site settings persist to your Cloudflare D1 binding{' '}
          <code className="text-neutral-200 font-mono">DB</code> (<code className="text-neutral-300 font-mono">tv-series-db</code>). Apply pending migrations with{' '}
          <code className="text-rose-400 font-mono">npx wrangler d1 migrations apply tv-series-db --remote</code>.
        </p>
      </div>
    </div>
  );
};
