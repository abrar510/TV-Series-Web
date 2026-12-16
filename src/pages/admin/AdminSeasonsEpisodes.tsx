import React, { useState, useEffect } from 'react';
import { TvShow, Season, Episode, VideoSource, MediaAsset } from '../../types';
import { adminApi } from '../../services/api';
import { SmartImage } from '../../components/SmartImage';
import { normalizeImageUrl } from '../../utils/mediaUrl';
import {
  FolderTree,
  PlusCircle,
  PlaySquare,
  Edit2,
  Trash2,
  AlertCircle,
  Film,
  Upload,
  ChevronUp,
  ChevronDown,
  Plus,
  X,
  Image as ImageIcon,
} from 'lucide-react';

export const AdminSeasonsEpisodes: React.FC = () => {
  const [shows, setShows] = useState<TvShow[]>([]);
  const [selectedShowId, setSelectedShowId] = useState<string>('');
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [selectedSeasonId, setSelectedSeasonId] = useState<string>('');
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [r2Configured, setR2Configured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  // Season Modal / Form
  const [showSeasonModal, setShowSeasonModal] = useState(false);
  const [editingSeason, setEditingSeason] = useState<Season | null>(null);
  const [seasonForm, setSeasonForm] = useState({
    season_number: 1,
    title: '',
    overview: '',
    all_episodes_count: '',
    all_episodes_resolution: '',
    all_episodes_language: '',
    all_episodes_watch_url: '',
    all_episodes_external_url: '',
    download_link: '',
    release_date: '',
    is_published: true,
  });

  // Episode Modal / Form
  const [showEpisodeModal, setShowEpisodeModal] = useState(false);
  const [showThumbPicker, setShowThumbPicker] = useState(false);
  const [thumbPreviewError, setThumbPreviewError] = useState(false);
  const [editingEpisode, setEditingEpisode] = useState<Episode | null>(null);
  const [uploadingThumb, setUploadingThumb] = useState(false);
  const [episodeForm, setEpisodeForm] = useState({
    episode_number: 1,
    title: '',
    description: '',
    thumbnail_url: '',
    release_date: '',
    runtime_minutes: 45,
    language: 'English',
    quality: '1080p',
    video_source_type: 'embed' as 'embed' | 'youtube' | 'hls' | 'direct',
    video_url: '',
    external_watch_link: '',
    download_link: '',
    video_sources: [] as VideoSource[],
    is_published: true,
  });

  // Delete Confirmation Modal
  const [deleteConfirm, setDeleteConfirm] = useState<{
    type: 'season' | 'episode';
    id: string;
    label: string;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Load shows & media library on start
  useEffect(() => {
    Promise.all([
      adminApi.getShows({ limit: 100 }),
      adminApi.getMedia().catch(() => ({ assets: [], r2Configured: false })),
    ])
      .then(([showsRes, mediaRes]) => {
        setShows(showsRes.shows);
        if (showsRes.shows.length > 0) {
          setSelectedShowId(showsRes.shows[0].id);
        }
        setMediaAssets(mediaRes.assets || []);
        setR2Configured(Boolean(mediaRes.r2Configured));
      })
      .catch((err) => setPageError(err?.message || 'Failed to load TV series'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    setThumbPreviewError(false);
  }, [episodeForm.thumbnail_url]);

  // When selectedShowId changes, load seasons
  useEffect(() => {
    if (!selectedShowId) {
      setSeasons([]);
      setSelectedSeasonId('');
      return;
    }

    adminApi
      .getSeasonsForShow(selectedShowId)
      .then((data) => {
        setSeasons(data);
        if (data.length > 0) {
          setSelectedSeasonId((prev) =>
            data.some((s) => s.id === prev) ? prev : data[0].id
          );
        } else {
          setSelectedSeasonId('');
          setEpisodes([]);
        }
      })
      .catch((err) => setPageError(err?.message || 'Failed to load seasons'));
  }, [selectedShowId]);

  // When selectedSeasonId changes, load episodes
  useEffect(() => {
    if (!selectedSeasonId) {
      setEpisodes([]);
      return;
    }

    adminApi
      .getEpisodesForSeason(selectedSeasonId)
      .then(setEpisodes)
      .catch((err) => setPageError(err?.message || 'Failed to load episodes'));
  }, [selectedSeasonId]);

  const refreshCounts = async () => {
    if (!selectedShowId) return;
    const [seasonsData, showsData] = await Promise.all([
      adminApi.getSeasonsForShow(selectedShowId),
      adminApi.getShows({ limit: 100 }),
    ]);
    setSeasons(seasonsData);
    setShows(showsData.shows);
  };

  // --- Season Actions ---
  const handleOpenAddSeason = () => {
    setEditingSeason(null);
    const nextNum = seasons.length > 0 ? Math.max(...seasons.map((s) => s.season_number)) + 1 : 1;
    setSeasonForm({
      season_number: nextNum,
      title: `Season ${nextNum}`,
      overview: '',
      all_episodes_count: '',
      all_episodes_resolution: '',
      all_episodes_language: '',
      all_episodes_watch_url: '',
      all_episodes_external_url: '',
      download_link: '',
      release_date: '',
      is_published: true,
    });
    setModalError(null);
    setShowSeasonModal(true);
  };

  const handleOpenEditSeason = (s: Season) => {
    setEditingSeason(s);
    setSeasonForm({
      season_number: s.season_number,
      title: s.title,
      overview: s.overview || '',
      all_episodes_count: s.all_episodes_count || '',
      all_episodes_resolution: s.all_episodes_resolution || '',
      all_episodes_language: s.all_episodes_language || '',
      all_episodes_watch_url: s.all_episodes_watch_url || '',
      all_episodes_external_url: s.all_episodes_external_url || '',
      download_link: s.download_link || '',
      release_date: s.release_date || '',
      is_published: Boolean(s.is_published),
    });
    setModalError(null);
    setShowSeasonModal(true);
  };

  const handleSaveSeason = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedShowId) return;
    setSaving(true);
    setModalError(null);

    try {
      let res: { liveSync?: { configured: boolean; synced: boolean; error?: string } };
      if (editingSeason) {
        res = await adminApi.updateSeason(editingSeason.id, {
          ...seasonForm,
          tv_show_id: selectedShowId,
        });
      } else {
        const created = await adminApi.createSeason({
          ...seasonForm,
          tv_show_id: selectedShowId,
        });
        res = created;
        if (created.id) {
          setSelectedSeasonId(created.id);
        }
      }

      if (res.liveSync?.configured && !res.liveSync.synced) {
        setPageError(`Saved locally, but live sync failed: ${res.liveSync.error || 'Unknown error'}`);
      } else {
        setPageError(null);
      }
      await refreshCounts();
      setShowSeasonModal(false);
    } catch (err: any) {
      setModalError(err?.message || 'Failed to save season');
    } finally {
      setSaving(false);
    }
  };

  // --- Episode Actions ---
  const handleOpenAddEpisode = () => {
    setEditingEpisode(null);
    const nextNum = episodes.length > 0 ? Math.max(...episodes.map((e) => e.episode_number)) + 1 : 1;
    setEpisodeForm({
      episode_number: nextNum,
      title: `Episode ${nextNum}`,
      description: '',
      thumbnail_url: '',
      release_date: '',
      runtime_minutes: 45,
      language: 'English',
      quality: '1080p',
      video_source_type: 'embed',
      video_url: '',
      external_watch_link: '',
      download_link: '',
      video_sources: [],
      is_published: true,
    });
    setModalError(null);
    setShowEpisodeModal(true);
  };

  const handleOpenEditEpisode = (ep: Episode) => {
    setEditingEpisode(ep);
    setEpisodeForm({
      episode_number: ep.episode_number,
      title: ep.title,
      description: ep.description || '',
      thumbnail_url: ep.thumbnail_url || '',
      release_date: ep.release_date || '',
      runtime_minutes: ep.runtime_minutes || 45,
      language: ep.language || 'English',
      quality: ep.quality || '1080p',
      video_source_type: ep.video_source_type || 'embed',
      video_url: ep.video_url || '',
      external_watch_link: ep.external_watch_link || '',
      download_link: ep.download_link || '',
      video_sources: Array.isArray(ep.video_sources) ? ep.video_sources : [],
      is_published: Boolean(ep.is_published),
    });
    setModalError(null);
    setShowEpisodeModal(true);
  };

  const handleThumbUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setModalError(null);
    if (file.size > 5 * 1024 * 1024) {
      setModalError('Thumbnail file exceeds 5MB limit.');
      return;
    }

    setUploadingThumb(true);
    try {
      const res = await adminApi.uploadFile(file);
      setEpisodeForm((prev) => ({ ...prev, thumbnail_url: res.url }));
      setMediaAssets((prev) => [res.asset, ...prev]);
    } catch (err: any) {
      setModalError(err?.message || 'Thumbnail upload failed. Paste an HTTPS image URL instead.');
    } finally {
      setUploadingThumb(false);
    }
  };

  const handleAddSource = () => {
    setEpisodeForm((prev) => ({
      ...prev,
      video_sources: [
        ...prev.video_sources,
        {
          label: `Server ${prev.video_sources.length + 2}`,
          type: 'embed',
          url: '',
        },
      ],
    }));
  };

  const handleUpdateSource = (index: number, patch: Partial<VideoSource>) => {
    setEpisodeForm((prev) => ({
      ...prev,
      video_sources: prev.video_sources.map((src, idx) =>
        idx === index ? { ...src, ...patch } : src
      ),
    }));
  };

  const handleRemoveSource = (index: number) => {
    setEpisodeForm((prev) => ({
      ...prev,
      video_sources: prev.video_sources.filter((_, idx) => idx !== index),
    }));
  };

  const handleSaveEpisode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSeasonId) return;
    setSaving(true);
    setModalError(null);

    const cleanedSources = episodeForm.video_sources.filter((s) => s.url.trim().length > 0);
    const payload = {
      ...episodeForm,
      thumbnail_url: normalizeImageUrl(episodeForm.thumbnail_url) || episodeForm.thumbnail_url.trim(),
      video_url: episodeForm.video_url.trim(),
      external_watch_link: episodeForm.external_watch_link.trim(),
      download_link: episodeForm.download_link.trim(),
      video_sources: cleanedSources,
      season_id: selectedSeasonId,
    };

    try {
      const res = editingEpisode
        ? await adminApi.updateEpisode(editingEpisode.id, payload)
        : await adminApi.createEpisode(payload);

      if (res.liveSync?.configured && !res.liveSync.synced) {
        setPageError(`Saved locally, but live sync failed: ${res.liveSync.error || 'Unknown error'}`);
      } else {
        setPageError(null);
      }

      const [updatedEps] = await Promise.all([
        adminApi.getEpisodesForSeason(selectedSeasonId),
        refreshCounts(),
      ]);
      setEpisodes(updatedEps);
      setShowEpisodeModal(false);
    } catch (err: any) {
      setModalError(err?.message || 'Failed to save episode');
    } finally {
      setSaving(false);
    }
  };

  const handleMoveEpisode = async (index: number, direction: 'up' | 'down') => {
    if (!selectedSeasonId || reordering) return;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= episodes.length) return;

    const nextEpisodes = [...episodes];
    const [moved] = nextEpisodes.splice(index, 1);
    nextEpisodes.splice(targetIndex, 0, moved);
    setEpisodes(nextEpisodes);
    setReordering(true);
    setPageError(null);

    try {
      const res = await adminApi.reorderEpisodes(
        selectedSeasonId,
        nextEpisodes.map((ep) => ep.id)
      );
      if (res.liveSync?.configured && !res.liveSync.synced) {
        setPageError(`Reordered locally, but live sync failed: ${res.liveSync.error || 'Unknown error'}`);
      }
      const refreshed = await adminApi.getEpisodesForSeason(selectedSeasonId);
      setEpisodes(refreshed);
    } catch (err: any) {
      setPageError(err?.message || 'Failed to reorder episodes');
      const reverted = await adminApi.getEpisodesForSeason(selectedSeasonId);
      setEpisodes(reverted);
    } finally {
      setReordering(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteConfirm) return;
    setSaving(true);
    setPageError(null);

    try {
      if (deleteConfirm.type === 'season') {
        const res = await adminApi.deleteSeason(deleteConfirm.id);
        if (res.liveSync?.configured && !res.liveSync.synced) {
          setPageError(`Deleted locally, but live sync failed: ${res.liveSync.error || 'Unknown error'}`);
        }
        const updatedSeasons = await adminApi.getSeasonsForShow(selectedShowId);
        setSeasons(updatedSeasons);
        if (selectedSeasonId === deleteConfirm.id) {
          setSelectedSeasonId(updatedSeasons.length > 0 ? updatedSeasons[0].id : '');
        }
        await refreshCounts();
      } else {
        const res = await adminApi.deleteEpisode(deleteConfirm.id);
        if (res.liveSync?.configured && !res.liveSync.synced) {
          setPageError(`Deleted locally, but live sync failed: ${res.liveSync.error || 'Unknown error'}`);
        }
        const [updatedEps] = await Promise.all([
          adminApi.getEpisodesForSeason(selectedSeasonId),
          refreshCounts(),
        ]);
        setEpisodes(updatedEps);
      }
      setDeleteConfirm(null);
    } catch (err: any) {
      setPageError(err?.message || `Failed to delete ${deleteConfirm.type}`);
      setDeleteConfirm(null);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[50vh] flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-rose-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const currentShow = shows.find((s) => s.id === selectedShowId);
  const currentSeason = seasons.find((s) => s.id === selectedSeasonId);

  return (
    <div className="space-y-6">
      {/* Title */}
      <div>
        <h1 className="text-2xl font-black text-white tracking-tight">Seasons &amp; Episodes</h1>
        <p className="text-xs text-neutral-400 mt-1">
          Manage season release dates, HTTPS episode thumbnail URLs, external video &amp; download links, quality tags, and playback order.
        </p>
      </div>

      {pageError && (
        <div className="p-3.5 rounded-lg bg-rose-950/60 border border-rose-800 text-xs text-rose-200 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <div>{pageError}</div>
        </div>
      )}

      {/* Select TV Show Bar */}
      <div className="p-4 rounded-xl bg-neutral-900/60 border border-neutral-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Film className="w-5 h-5 text-rose-500 shrink-0" />
          <div>
            <label className="text-xs text-neutral-400 block font-medium">Select TV Series:</label>
            <select
              value={selectedShowId}
              onChange={(e) => setSelectedShowId(e.target.value)}
              className="bg-neutral-950 border border-neutral-800 text-white font-semibold text-sm rounded-lg px-3 py-1.5 focus:outline-none focus:border-rose-500 cursor-pointer mt-0.5"
            >
              {shows.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({s.release_year})
                </option>
              ))}
            </select>
          </div>
        </div>

        {currentShow && (
          <div className="flex items-center gap-4 text-xs text-neutral-400 font-mono">
            <span>{seasons.length} Seasons</span>
            <span>·</span>
            <span>{currentShow.episodes_count} Total Episodes</span>
          </div>
        )}
      </div>

      {shows.length === 0 ? (
        <div className="p-12 text-center rounded-xl bg-neutral-900/30 border border-neutral-800 text-xs text-neutral-400">
          No TV series exist yet. Please create a TV series first.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column: Seasons List */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <FolderTree className="w-4 h-4 text-rose-500" />
                <span>Seasons</span>
              </h3>
              <button
                type="button"
                onClick={handleOpenAddSeason}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-neutral-200 border border-neutral-800 text-xs font-semibold transition-colors cursor-pointer"
              >
                <PlusCircle className="w-3.5 h-3.5 text-rose-500" />
                <span>Add Season</span>
              </button>
            </div>

            <div className="space-y-2">
              {seasons.map((s) => {
                const isSelected = selectedSeasonId === s.id;
                return (
                  <div
                    key={s.id}
                    onClick={() => setSelectedSeasonId(s.id)}
                    className={`p-3.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between ${
                      isSelected
                        ? 'bg-neutral-900 border-rose-600/80 shadow-sm'
                        : 'bg-neutral-900/40 hover:bg-neutral-900/80 border-neutral-800'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-bold text-white flex items-center gap-2">
                        <span>{s.title}</span>
                        {!s.is_published && (
                          <span className="text-[10px] text-amber-400 font-mono font-normal">
                            (Draft)
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-neutral-400 font-mono mt-0.5">
                        {s.episode_count} episodes
                        {s.release_date ? ` · ${s.release_date}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => handleOpenEditSeason(s)}
                        className="p-1 text-neutral-400 hover:text-white cursor-pointer"
                        title="Edit season"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteConfirm({
                            type: 'season',
                            id: s.id,
                            label: s.title,
                          })
                        }
                        className="p-1 text-neutral-400 hover:text-rose-400 cursor-pointer"
                        title="Delete season"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {seasons.length === 0 && (
                <div className="p-8 text-center text-xs text-neutral-500 bg-neutral-900/20 rounded-xl border border-neutral-800">
                  No seasons configured. Click <strong>Add Season</strong> above.
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Episodes in Selected Season */}
          <div className="lg:col-span-2 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <PlaySquare className="w-4 h-4 text-rose-500" />
                <span>Episodes {currentSeason ? `for ${currentSeason.title}` : ''}</span>
              </h3>

              {selectedSeasonId && (
                <div className="flex items-center gap-2">
                  {currentSeason && (
                    <button
                      type="button"
                      onClick={() => handleOpenEditSeason(currentSeason)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-neutral-200 border border-neutral-800 text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <Edit2 className="w-3.5 h-3.5 text-rose-500" />
                      <span>All Episodes Links</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleOpenAddEpisode}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition-colors cursor-pointer shadow-sm"
                  >
                    <PlusCircle className="w-3.5 h-3.5" />
                    <span>Add Episode</span>
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              {episodes.map((ep, idx) => {
                const extraCount = Array.isArray(ep.video_sources) ? ep.video_sources.length : 0;
                return (
                  <div
                    key={ep.id}
                    className="p-3.5 rounded-xl bg-neutral-900/40 border border-neutral-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 hover:bg-neutral-900/70 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {ep.thumbnail_url ? (
                        <SmartImage
                          src={ep.thumbnail_url}
                          alt={ep.title}
                          className="w-14 h-9 rounded object-cover border border-neutral-800 shrink-0"
                          fallback={
                            <span className="w-8 text-center font-mono font-bold text-xs text-neutral-500 shrink-0">
                              E{String(ep.episode_number).padStart(2, '0')}
                            </span>
                          }
                        />
                      ) : (
                        <span className="w-8 text-center font-mono font-bold text-xs text-neutral-500 shrink-0">
                          E{String(ep.episode_number).padStart(2, '0')}
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white flex items-center gap-2">
                          <span className="text-neutral-500 font-mono">
                            E{String(ep.episode_number).padStart(2, '0')}
                          </span>
                          <span className="truncate">{ep.title}</span>
                          {!ep.is_published && (
                            <span className="text-[10px] text-amber-400 font-mono font-normal">
                              (Draft)
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-neutral-400 font-mono mt-0.5 truncate">
                          {ep.runtime_minutes}m · {ep.quality || '1080p'} · {ep.language || 'English'}
                          {ep.video_url
                            ? ` · ${1 + extraCount} stream${extraCount > 0 ? 's' : ''}`
                            : extraCount > 0
                            ? ` · ${extraCount} stream${extraCount > 1 ? 's' : ''}`
                            : ' · No stream'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 self-end sm:self-auto shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0 || reordering}
                        onClick={() => handleMoveEpisode(idx, 'up')}
                        className="p-1.5 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded transition-colors cursor-pointer disabled:opacity-30"
                        title="Move up"
                      >
                        <ChevronUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === episodes.length - 1 || reordering}
                        onClick={() => handleMoveEpisode(idx, 'down')}
                        className="p-1.5 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded transition-colors cursor-pointer disabled:opacity-30"
                        title="Move down"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenEditEpisode(ep)}
                        className="p-1.5 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded transition-colors cursor-pointer"
                        title="Edit episode"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteConfirm({
                            type: 'episode',
                            id: ep.id,
                            label: `E${ep.episode_number}: ${ep.title}`,
                          })
                        }
                        className="p-1.5 text-neutral-400 hover:text-rose-400 hover:bg-neutral-800 rounded transition-colors cursor-pointer"
                        title="Delete episode"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {selectedSeasonId && episodes.length === 0 && (
                <div className="p-8 text-center text-xs text-neutral-500 bg-neutral-900/20 rounded-xl border border-neutral-800">
                  No episodes in this season yet. Click <strong>Add Episode</strong> to add streaming links and synopsis.
                </div>
              )}

              {!selectedSeasonId && (
                <div className="p-8 text-center text-xs text-neutral-500 bg-neutral-900/20 rounded-xl border border-neutral-800">
                  Please select or create a season first.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Season Modal */}
      {showSeasonModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-2xl p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-base font-bold text-white">
              {editingSeason ? 'Edit Season' : 'Create New Season'}
            </h3>

            {modalError && (
              <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800 text-xs text-rose-200">
                {modalError}
              </div>
            )}

            <form onSubmit={handleSaveSeason} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Season Number
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={seasonForm.season_number}
                    onChange={(e) =>
                      setSeasonForm({
                        ...seasonForm,
                        season_number: parseInt(e.target.value, 10) || 1,
                      })
                    }
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Release Date
                  </label>
                  <input
                    type="date"
                    value={seasonForm.release_date}
                    onChange={(e) =>
                      setSeasonForm({ ...seasonForm, release_date: e.target.value })
                    }
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-300 mb-1">
                  Season Title
                </label>
                <input
                  type="text"
                  required
                  value={seasonForm.title}
                  onChange={(e) => setSeasonForm({ ...seasonForm, title: e.target.value })}
                  placeholder="e.g. Season 1"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-300 mb-1">
                  Season Overview
                </label>
                <textarea
                  rows={3}
                  value={seasonForm.overview}
                  onChange={(e) => setSeasonForm({ ...seasonForm, overview: e.target.value })}
                  placeholder="Arc summary or storyline overview..."
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
                />
              </div>

              <div className="p-3.5 rounded-xl bg-neutral-950/70 border border-neutral-800 space-y-3">
                <span className="block text-xs font-semibold text-neutral-200">
                  All Episodes Row Settings (Optional)
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-neutral-300 mb-1">
                      Episode Count
                    </label>
                    <input
                      type="text"
                      value={seasonForm.all_episodes_count}
                      onChange={(e) =>
                        setSeasonForm({ ...seasonForm, all_episodes_count: e.target.value })
                      }
                      placeholder="e.g. 5 Episodes"
                      className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-neutral-300 mb-1">
                      Resolution
                    </label>
                    <input
                      type="text"
                      value={seasonForm.all_episodes_resolution}
                      onChange={(e) =>
                        setSeasonForm({ ...seasonForm, all_episodes_resolution: e.target.value })
                      }
                      placeholder="e.g. 1080p, 720p"
                      className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500 font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-neutral-300 mb-1">
                      Language
                    </label>
                    <input
                      type="text"
                      value={seasonForm.all_episodes_language}
                      onChange={(e) =>
                        setSeasonForm({ ...seasonForm, all_episodes_language: e.target.value })
                      }
                      placeholder="e.g. Hindi, Dual Audio"
                      className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    All Episodes Watch URL
                  </label>
                  <input
                    type="url"
                    value={seasonForm.all_episodes_watch_url}
                    onChange={(e) =>
                      setSeasonForm({ ...seasonForm, all_episodes_watch_url: e.target.value })
                    }
                    placeholder="https://... (playlist, embed, or full collection watch URL)"
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    All Episodes External Stream URL
                  </label>
                  <input
                    type="url"
                    value={seasonForm.all_episodes_external_url}
                    onChange={(e) =>
                      setSeasonForm({ ...seasonForm, all_episodes_external_url: e.target.value })
                    }
                    placeholder="https://... (external streaming collection link)"
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    All Episodes Download URL
                  </label>
                  <input
                    type="url"
                    value={seasonForm.download_link}
                    onChange={(e) =>
                      setSeasonForm({ ...seasonForm, download_link: e.target.value })
                    }
                    placeholder="https://... (ZIP / Drive folder / full collection download link)"
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={seasonForm.is_published}
                  onChange={(e) =>
                    setSeasonForm({ ...seasonForm, is_published: e.target.checked })
                  }
                  className="w-4 h-4 accent-rose-600 rounded"
                />
                <span>Published (Visible to public)</span>
              </label>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSeasonModal(false)}
                  className="px-4 py-2 text-xs text-neutral-400 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Season'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Episode Modal */}
      {showEpisodeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-2xl bg-neutral-900 border border-neutral-800 rounded-2xl p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-base font-bold text-white">
              {editingEpisode ? 'Edit Episode' : 'Add New Episode'}
            </h3>

            {modalError && (
              <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800 text-xs text-rose-200">
                {modalError}
              </div>
            )}

            <form onSubmit={handleSaveEpisode} className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Episode #
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={episodeForm.episode_number}
                    onChange={(e) =>
                      setEpisodeForm({
                        ...episodeForm,
                        episode_number: parseInt(e.target.value, 10) || 1,
                      })
                    }
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Runtime (min)
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={episodeForm.runtime_minutes}
                    onChange={(e) =>
                      setEpisodeForm({
                        ...episodeForm,
                        runtime_minutes: parseInt(e.target.value, 10) || 45,
                      })
                    }
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Quality
                  </label>
                  <select
                    value={episodeForm.quality}
                    onChange={(e) =>
                      setEpisodeForm({ ...episodeForm, quality: e.target.value })
                    }
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 cursor-pointer"
                  >
                    <option value="2160p 4K">2160p 4K</option>
                    <option value="1080p">1080p</option>
                    <option value="720p">720p</option>
                    <option value="480p">480p</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Language
                  </label>
                  <input
                    type="text"
                    value={episodeForm.language}
                    onChange={(e) =>
                      setEpisodeForm({ ...episodeForm, language: e.target.value })
                    }
                    placeholder="English"
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Episode Title
                  </label>
                  <input
                    type="text"
                    required
                    value={episodeForm.title}
                    onChange={(e) =>
                      setEpisodeForm({ ...episodeForm, title: e.target.value })
                    }
                    placeholder="e.g. Pilot"
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Release Date
                  </label>
                  <input
                    type="date"
                    value={episodeForm.release_date}
                    onChange={(e) =>
                      setEpisodeForm({ ...episodeForm, release_date: e.target.value })
                    }
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-300 mb-1">
                  Episode Synopsis
                </label>
                <textarea
                  rows={2}
                  value={episodeForm.description}
                  onChange={(e) =>
                    setEpisodeForm({ ...episodeForm, description: e.target.value })
                  }
                  placeholder="Plot summary for this specific episode..."
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
                />
              </div>

              {/* Episode Thumbnail URL & Preview */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-neutral-300">
                  Episode Thumbnail URL (HTTPS, 16:9)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={episodeForm.thumbnail_url}
                    onChange={(e) =>
                      setEpisodeForm({ ...episodeForm, thumbnail_url: e.target.value })
                    }
                    placeholder="https://image.tmdb.org/t/p/w500/..."
                    className="flex-1 bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                  {mediaAssets.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowThumbPicker((prev) => !prev)}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer shrink-0"
                    >
                      <ImageIcon className="w-3.5 h-3.5" />
                      <span>Library</span>
                    </button>
                  )}
                  {r2Configured && (
                    <label className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer transition-colors shrink-0">
                      <Upload className="w-3.5 h-3.5" />
                      <span>{uploadingThumb ? 'Uploading...' : 'Upload to R2'}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        disabled={uploadingThumb}
                        onChange={handleThumbUpload}
                        className="hidden"
                      />
                    </label>
                  )}
                </div>

                {showThumbPicker && mediaAssets.length > 0 && (
                  <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800 grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-40 overflow-y-auto">
                    {mediaAssets.map((asset) => (
                      <button
                        type="button"
                        key={asset.id}
                        onClick={() => {
                          setEpisodeForm((prev) => ({ ...prev, thumbnail_url: asset.url }));
                          setShowThumbPicker(false);
                        }}
                        className="rounded overflow-hidden border border-neutral-800 hover:border-rose-500 cursor-pointer aspect-video bg-neutral-900"
                      >
                        <SmartImage
                          src={asset.url}
                          alt={asset.filename}
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                )}

                {episodeForm.thumbnail_url.trim() && (
                  <div className="flex items-center gap-3 pt-1">
                    <div className="w-32 aspect-video rounded-lg overflow-hidden border border-neutral-800 bg-neutral-950 shrink-0 flex items-center justify-center">
                      <SmartImage
                        src={episodeForm.thumbnail_url}
                        alt="Episode thumbnail preview"
                        eager
                        onStatusChange={(s) => setThumbPreviewError(s === 'error')}
                        className="w-full h-full object-cover"
                        fallback={
                          <span className="text-[10px] text-rose-400 text-center px-1">
                            Invalid image
                          </span>
                        }
                      />
                    </div>
                    <span className="text-[11px] text-neutral-400">
                      {thumbPreviewError
                        ? 'Could not load thumbnail preview. Check the HTTPS URL.'
                        : 'Episode thumbnail preview ready.'}
                    </span>
                  </div>
                )}
              </div>

              {/* Primary Video Source */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Primary Source Type
                  </label>
                  <select
                    value={episodeForm.video_source_type}
                    onChange={(e) =>
                      setEpisodeForm({
                        ...episodeForm,
                        video_source_type: e.target.value as 'embed' | 'youtube' | 'hls' | 'direct',
                      })
                    }
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 cursor-pointer"
                  >
                    <option value="embed">Embed (iframe)</option>
                    <option value="youtube">YouTube</option>
                    <option value="hls">HLS Stream (.m3u8)</option>
                    <option value="direct">Direct MP4 / WebM</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Primary Video Stream / Embed URL
                  </label>
                  <input
                    type="text"
                    value={episodeForm.video_url}
                    onChange={(e) =>
                      setEpisodeForm({ ...episodeForm, video_url: e.target.value })
                    }
                    placeholder="https://www.youtube.com/watch?v=... or external stream URL"
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
                  />
                </div>
              </div>

              {/* Multi-Source Mirrors */}
              <div className="p-3.5 rounded-xl bg-neutral-950/70 border border-neutral-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-neutral-200">
                    Additional Stream Mirrors (Optional)
                  </span>
                  <button
                    type="button"
                    onClick={handleAddSource}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[11px] font-semibold cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Source</span>
                  </button>
                </div>

                {episodeForm.video_sources.length === 0 ? (
                  <p className="text-[11px] text-neutral-500">
                    Add alternate servers or mirrors so viewers can switch playback sources.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {episodeForm.video_sources.map((src, index) => (
                      <div key={index} className="grid grid-cols-12 gap-2 items-center">
                        <input
                          type="text"
                          value={src.label}
                          onChange={(e) => handleUpdateSource(index, { label: e.target.value })}
                          placeholder="Label"
                          className="col-span-3 bg-neutral-900 border border-neutral-800 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-rose-500"
                        />
                        <select
                          value={src.type}
                          onChange={(e) =>
                            handleUpdateSource(index, {
                              type: e.target.value as VideoSource['type'],
                            })
                          }
                          className="col-span-3 bg-neutral-900 border border-neutral-800 rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-rose-500 cursor-pointer"
                        >
                          <option value="embed">Embed</option>
                          <option value="youtube">YouTube</option>
                          <option value="hls">HLS</option>
                          <option value="direct">Direct</option>
                        </select>
                        <input
                          type="url"
                          value={src.url}
                          onChange={(e) => handleUpdateSource(index, { url: e.target.value })}
                          placeholder="https://..."
                          className="col-span-5 bg-neutral-900 border border-neutral-800 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-rose-500 font-mono"
                        />
                        <button
                          type="button"
                          onClick={() => handleRemoveSource(index)}
                          className="col-span-1 flex justify-center text-neutral-400 hover:text-rose-400 cursor-pointer"
                          title="Remove mirror"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    External Watch URL (Optional)
                  </label>
                  <input
                    type="url"
                    value={episodeForm.external_watch_link}
                    onChange={(e) =>
                      setEpisodeForm({ ...episodeForm, external_watch_link: e.target.value })
                    }
                    placeholder="https://..."
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-300 mb-1">
                    Download URL (Optional)
                  </label>
                  <input
                    type="url"
                    value={episodeForm.download_link}
                    onChange={(e) =>
                      setEpisodeForm({ ...episodeForm, download_link: e.target.value })
                    }
                    placeholder="https://..."
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer pt-2">
                <input
                  type="checkbox"
                  checked={episodeForm.is_published}
                  onChange={(e) =>
                    setEpisodeForm({ ...episodeForm, is_published: e.target.checked })
                  }
                  className="w-4 h-4 accent-rose-600 rounded"
                />
                <span>Published (Visible to public)</span>
              </label>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-neutral-800">
                <button
                  type="button"
                  onClick={() => setShowEpisodeModal(false)}
                  className="px-4 py-2 text-xs text-neutral-400 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Episode'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-2xl p-6 shadow-2xl space-y-4">
            <h3 className="text-base font-bold text-white">
              Delete {deleteConfirm.type === 'season' ? 'Season' : 'Episode'}?
            </h3>
            <p className="text-xs text-neutral-400 leading-relaxed">
              {deleteConfirm.type === 'season'
                ? `This will permanently delete "${deleteConfirm.label}" and all of its episodes.`
                : `This will permanently delete "${deleteConfirm.label}".`}
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirm(null)}
                className="px-4 py-2 text-xs text-neutral-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={saving}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Deleting...' : 'Delete Forever'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
