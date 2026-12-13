import React, { useState, useEffect } from 'react';
import { TvShow, Genre, RecentEpisode } from '../types';
import { publicApi } from '../services/api';
import { HeroBanner } from '../components/HeroBanner';
import { ShowCarousel } from '../components/ShowCarousel';
import { TrailerModal } from '../components/TrailerModal';
import { EmptyState } from '../components/EmptyState';
import { AlertCircle, Film, Play, Clock } from 'lucide-react';

interface HomePageProps {
  onNavigate: (path: string) => void;
}

export const HomePage: React.FC<HomePageProps> = ({ onNavigate }) => {
  const [featuredShow, setFeaturedShow] = useState<TvShow | null>(null);
  const [trendingShows, setTrendingShows] = useState<TvShow[]>([]);
  const [latestShows, setLatestShows] = useState<TvShow[]>([]);
  const [popularShows, setPopularShows] = useState<TvShow[]>([]);
  const [recentEpisodes, setRecentEpisodes] = useState<RecentEpisode[]>([]);
  const [genres, setGenres] = useState<Genre[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTrailerId, setActiveTrailerId] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [featRes, trendRes, lateRes, popRes, recentEpRes, genreRes] = await Promise.all([
        publicApi.getShows({ featured: true, limit: 1 }),
        publicApi.getShows({ trending: true, limit: 12 }),
        publicApi.getShows({ sort: 'newest', limit: 12 }),
        publicApi.getShows({ sort: 'rating', limit: 12 }),
        publicApi.getRecentEpisodes(8).catch(() => []),
        publicApi.getGenres().catch(() => []),
      ]);

      const latest = lateRes?.shows || [];
      const featured = featRes?.shows?.[0] || latest[0] || null;

      setFeaturedShow(featured);
      setTrendingShows(trendRes?.shows?.length ? trendRes.shows : latest);
      setLatestShows(latest);
      setPopularShows(popRes?.shows || []);
      setRecentEpisodes(Array.isArray(recentEpRes) ? recentEpRes : []);
      setGenres(Array.isArray(genreRes) ? genreRes : []);
    } catch (err: any) {
      setError(err?.message || 'Unable to load TV series catalog from database.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  if (loading) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center space-y-4">
        <div className="w-8 h-8 border-2 border-rose-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs text-neutral-400">Loading catalog from database...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-xl mx-auto my-20 p-8 rounded-2xl bg-neutral-900/70 border border-neutral-800 text-center space-y-4">
        <AlertCircle className="w-10 h-10 text-rose-500 mx-auto" />
        <h2 className="text-lg font-bold text-white">Catalog Unavailable</h2>
        <p className="text-xs text-neutral-400 leading-relaxed">{error}</p>
        <button
          onClick={loadData}
          className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
        >
          Retry Connection
        </button>
      </div>
    );
  }

  const hasAnyShows = Boolean(featuredShow || latestShows.length > 0 || trendingShows.length > 0 || popularShows.length > 0);

  if (!hasAnyShows) {
    return <EmptyState onGoToAdmin={() => onNavigate('/admin/login')} />;
  }

  return (
    <div className="space-y-6 sm:space-y-10 pb-16">
      {featuredShow && (
        <HeroBanner
          show={featuredShow}
          onSelect={(slug) => onNavigate(`/tv-show/${slug}`)}
          onPlayTrailer={(id) => setActiveTrailerId(id)}
        />
      )}

      {/* Quick Genre Filter Bar */}
      {genres.length > 0 && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-2">
            <span className="text-xs font-semibold text-neutral-500 uppercase tracking-wider mr-2 shrink-0">
              Genres
            </span>
            {genres.map((g) => (
              <button
                key={g.id}
                onClick={() => onNavigate(`/shows?genre=${g.slug}`)}
                className="px-3.5 py-1.5 rounded-md text-xs font-medium text-neutral-300 bg-neutral-900 hover:bg-neutral-800 hover:text-white border border-neutral-800 transition-colors whitespace-nowrap cursor-pointer shrink-0"
              >
                {g.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {trendingShows.length > 0 && (
        <ShowCarousel
          title="Trending TV Shows"
          subtitle="Most watched and featured television series"
          shows={trendingShows}
          onSelectShow={(slug) => onNavigate(`/tv-show/${slug}`)}
          onViewAll={() => onNavigate('/shows?trending=true')}
        />
      )}

      {latestShows.length > 0 && (
        <ShowCarousel
          title="Latest TV Series"
          subtitle="Recently added series and ongoing releases"
          shows={latestShows}
          onSelectShow={(slug) => onNavigate(`/tv-show/${slug}`)}
          onViewAll={() => onNavigate('/shows?sort=newest')}
        />
      )}

      {/* Recently Updated Episodes */}
      {recentEpisodes.length > 0 && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 space-y-5">
          <div className="flex items-end justify-between">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
                Recently Updated Episodes
              </h2>
              <p className="text-xs sm:text-sm text-neutral-400 mt-0.5">
                Freshly published episodes across catalog series
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {recentEpisodes.map((ep) => {
              const thumb = ep.thumbnail_url || ep.show_backdrop_url || ep.show_poster_url;
              return (
                <button
                  key={ep.id}
                  onClick={() => onNavigate(`/tv-show/${ep.show_slug}`)}
                  className="group text-left rounded-xl bg-neutral-900/50 hover:bg-neutral-900 border border-neutral-800/80 hover:border-neutral-700 overflow-hidden transition-all cursor-pointer"
                >
                  <div className="relative aspect-video w-full bg-neutral-950 overflow-hidden">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={`${ep.show_title} - ${ep.title}`}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-neutral-700">
                        <Film className="w-7 h-7" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                    <div className="absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between text-[11px] font-mono text-white">
                      <span className="font-semibold text-rose-400">
                        S{String(ep.season_number).padStart(2, '0')}E{String(ep.episode_number).padStart(2, '0')}
                      </span>
                      <span className="flex items-center gap-1 text-neutral-300">
                        <Clock className="w-3 h-3" />
                        {ep.runtime_minutes}m
                      </span>
                    </div>
                    <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                      <div className="w-9 h-9 rounded-full bg-rose-600 text-white flex items-center justify-center shadow-lg">
                        <Play className="w-4 h-4 ml-0.5 fill-current" />
                      </div>
                    </div>
                  </div>
                  <div className="p-3 space-y-0.5">
                    <div className="text-xs font-bold text-white group-hover:text-rose-400 transition-colors truncate">
                      {ep.show_title}
                    </div>
                    <div className="text-[11px] text-neutral-400 truncate">
                      {ep.title}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {popularShows.length > 0 && (
        <ShowCarousel
          title="Popular Series"
          subtitle="Top-rated television series ranked by IMDb scores"
          shows={popularShows}
          onSelectShow={(slug) => onNavigate(`/tv-show/${slug}`)}
          onViewAll={() => onNavigate('/shows?sort=rating')}
        />
      )}

      {activeTrailerId && (
        <TrailerModal
          youtubeId={activeTrailerId}
          onClose={() => setActiveTrailerId(null)}
        />
      )}
    </div>
  );
};
