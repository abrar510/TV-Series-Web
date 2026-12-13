import React, { useState, useEffect } from 'react';
import { Genre, MediaAsset } from '../../types';
import { adminApi } from '../../services/api';
import { TrailerModal, extractYouTubeVideoId } from '../../components/TrailerModal';
import { SmartImage } from '../../components/SmartImage';
import { normalizeImageUrl } from '../../utils/mediaUrl';
import {
  Save,
  ArrowLeft,
  Upload,
  Check,
  AlertCircle,
  Eye,
  Trash2,
  X,
  Star,
  Image as ImageIcon,
  BookmarkPlus,
  Play,
} from 'lucide-react';

interface AdminShowEditorProps {
  showId?: string | null;
  onBack: () => void;
  onSaved: (
    id: string,
    slug: string,
    notice?: { type: 'success' | 'warning'; text: string }
  ) => void;
  onViewLive?: (slug: string) => void;
}

const CONTENT_RATINGS = ['TV-MA', 'TV-14', 'TV-PG', 'TV-G', 'TV-Y7', 'TV-Y', 'NR'];

export const AdminShowEditor: React.FC<AdminShowEditorProps> = ({
  showId,
  onBack,
  onSaved,
  onViewLive,
}) => {
  const isEditing = Boolean(showId);

  const [genresList, setGenresList] = useState<Genre[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [r2Configured, setR2Configured] = useState(false);
  const [loading, setLoading] = useState(isEditing);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [uploadingTarget, setUploadingTarget] = useState<'poster' | 'backdrop' | null>(null);
  const [libraryPickerTarget, setLibraryPickerTarget] = useState<'poster' | 'backdrop' | null>(null);
  const [savingLibraryTarget, setSavingLibraryTarget] = useState<'poster' | 'backdrop' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showTrailerTestModal, setShowTrailerTestModal] = useState(false);

  // Image preview error states
  const [posterPreviewError, setPosterPreviewError] = useState(false);
  const [backdropPreviewError, setBackdropPreviewError] = useState(false);

  // Form Fields
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [originalTitle, setOriginalTitle] = useState('');
  const [overview, setOverview] = useState('');
  const [fullDescription, setFullDescription] = useState('');
  const [releaseYear, setReleaseYear] = useState(new Date().getFullYear());
  const [endYear, setEndYear] = useState<string>('');
  const [status, setStatus] = useState<'Ongoing' | 'Completed' | 'Upcoming'>('Ongoing');
  const [contentRating, setContentRating] = useState('TV-14');
  const [selectedGenreIds, setSelectedGenreIds] = useState<string[]>([]);
  const [country, setCountry] = useState('United States');
  const [language, setLanguage] = useState('English');
  const [imdbRating, setImdbRating] = useState('8.0');
  const [castMembers, setCastMembers] = useState('');
  const [director, setDirector] = useState('');
  const [creator, setCreator] = useState('');
  const [posterUrl, setPosterUrl] = useState('');
  const [backdropUrl, setBackdropUrl] = useState('');
  const [youtubeTrailerId, setYoutubeTrailerId] = useState('');
  const [seoTitle, setSeoTitle] = useState('');
  const [seoMetaDescription, setSeoMetaDescription] = useState('');
  const [keywords, setKeywords] = useState('');
  const [isFeatured, setIsFeatured] = useState(false);
  const [isTrending, setIsTrending] = useState(false);
  const [isPublished, setIsPublished] = useState(true);

  const handleTitleChange = (newTitle: string) => {
    setTitle(newTitle);
    const prevAutoSlug = title
      .toLowerCase()
      .replace(/[^\w\s-]/g, '')
      .replace(/[\s_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!isEditing && (!slug || slug === prevAutoSlug)) {
      const generated = newTitle
        .toLowerCase()
        .replace(/[^\w\s-]/g, '')
        .replace(/[\s_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      setSlug(generated);
    }
  };

  useEffect(() => {
    adminApi.getGenres().then(setGenresList).catch(console.error);
    adminApi
      .getMedia()
      .then((res) => {
        setMediaAssets(res.assets || []);
        setR2Configured(Boolean(res.r2Configured));
      })
      .catch(console.error);

    if (isEditing && showId) {
      setLoading(true);
      adminApi
        .getShowById(showId)
        .then((s) => {
          setTitle(s.title);
          setSlug(s.slug);
          setOriginalTitle(s.original_title || '');
          setOverview(s.overview || '');
          setFullDescription(s.full_description || '');
          setReleaseYear(s.release_year);
          setEndYear(s.end_year ? String(s.end_year) : '');
          setStatus(s.status || 'Ongoing');
          setContentRating(s.content_rating || 'TV-14');
          setCountry(s.country || 'United States');
          setLanguage(s.language || 'English');
          setImdbRating(String(s.imdb_rating ?? 0));
          setCastMembers(s.cast_members || '');
          setDirector(s.director || '');
          setCreator(s.creator || '');
          setPosterUrl(s.poster_url || '');
          setBackdropUrl(s.backdrop_url || '');
          setYoutubeTrailerId(s.youtube_trailer_id || '');
          setSeoTitle(s.seo_title || '');
          setSeoMetaDescription(s.seo_meta_description || '');
          setKeywords(s.keywords || '');
          setIsFeatured(Boolean(s.is_featured));
          setIsTrending(Boolean(s.is_trending));
          setIsPublished(Boolean(s.is_published));
          if (s.genres) {
            setSelectedGenreIds(s.genres.map((g) => g.id));
          }
        })
        .catch((err) => setError(err?.message || 'Failed to load show'))
        .finally(() => setLoading(false));
    }
  }, [showId, isEditing]);

  useEffect(() => {
    setPosterPreviewError(false);
  }, [posterUrl]);

  useEffect(() => {
    setBackdropPreviewError(false);
  }, [backdropUrl]);

  const toggleGenre = (genreId: string) => {
    if (selectedGenreIds.includes(genreId)) {
      setSelectedGenreIds(selectedGenreIds.filter((id) => id !== genreId));
    } else {
      setSelectedGenreIds([...selectedGenreIds, genreId]);
    }
  };

  const handleR2Upload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'poster' | 'backdrop'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError(null);
    if (file.size > 5 * 1024 * 1024) {
      setError('File exceeds the 5MB limit. Please select a smaller image.');
      return;
    }

    setUploadingTarget(target);
    try {
      const res = await adminApi.uploadFile(file);
      if (target === 'poster') {
        setPosterUrl(res.url);
      } else {
        setBackdropUrl(res.url);
      }
      setMediaAssets((prev) => [res.asset, ...prev]);
    } catch (err: any) {
      setError(err?.message || 'Upload failed. Paste an external HTTPS image URL instead.');
    } finally {
      setUploadingTarget(null);
    }
  };

  const handleSaveUrlToLibrary = async (target: 'poster' | 'backdrop') => {
    const url = (target === 'poster' ? posterUrl : backdropUrl).trim();
    if (!url) return;
    setError(null);
    setSuccessMsg(null);
    setSavingLibraryTarget(target);
    try {
      const label = `${title.trim() || 'series'}-${target}`;
      const res = await adminApi.registerExternalImage(url, label);
      setMediaAssets((prev) => [res.asset, ...prev]);
      setSuccessMsg(`Saved ${target} URL to Media Library.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to save URL to Media Library');
    } finally {
      setSavingLibraryTarget(null);
    }
  };

  const handleSubmit = async (publishState: boolean) => {
    setError(null);
    setSuccessMsg(null);

    if (!title.trim()) {
      setError('Series title is required.');
      return;
    }

    setSaving(true);
    setIsPublished(publishState);

    const payload = {
      title: title.trim(),
      slug: slug.trim(),
      original_title: originalTitle.trim() || title.trim(),
      overview: overview.trim(),
      full_description: (fullDescription || overview).trim(),
      release_year: releaseYear,
      end_year: endYear ? parseInt(endYear, 10) : null,
      status,
      content_rating: contentRating,
      country: country.trim(),
      language: language.trim(),
      imdb_rating: parseFloat(imdbRating) || 0.0,
      cast_members: castMembers.trim(),
      director: director.trim(),
      creator: creator.trim(),
      poster_url: normalizeImageUrl(posterUrl) || posterUrl.trim(),
      backdrop_url: normalizeImageUrl(backdropUrl) || backdropUrl.trim(),
      youtube_trailer_id: youtubeTrailerId.trim(),
      seo_title: (seoTitle || title).trim(),
      seo_meta_description: (seoMetaDescription || overview).trim(),
      keywords: keywords.trim(),
      is_featured: isFeatured ? 1 : 0,
      is_trending: isTrending ? 1 : 0,
      is_published: publishState ? 1 : 0,
      genre_ids: selectedGenreIds,
    };

    try {
      const formatSaveNotice = (
        baseMsg: string,
        liveSync?: { configured: boolean; synced: boolean; error?: string }
      ): { type: 'success' | 'warning'; text: string } => {
        if (liveSync?.configured && !liveSync.synced) {
          return {
            type: 'warning',
            text: `${baseMsg} However, live sync to Cloudflare failed: ${liveSync.error || 'Unknown error'}.`,
          };
        }
        if (liveSync?.configured && liveSync.synced) {
          return {
            type: 'success',
            text: `${baseMsg} Live website updated immediately.`,
          };
        }
        return { type: 'success', text: baseMsg };
      };

      if (isEditing && showId) {
        const res = await adminApi.updateShow(showId, payload);
        const baseMsg = publishState ? 'Series updated and published.' : 'Series saved as draft.';
        const notice = formatSaveNotice(baseMsg, res.liveSync);
        setSuccessMsg(notice.text);
        onSaved(showId, res.slug, notice);
      } else {
        const res = await adminApi.createShow(payload);
        const baseMsg = publishState ? 'New series published.' : 'New series saved as draft.';
        const notice = formatSaveNotice(baseMsg, res.liveSync);
        setSuccessMsg(notice.text);
        onSaved(res.id, res.slug, notice);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to save series');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteShow = async () => {
    if (!showId) return;
    setDeleting(true);
    setError(null);
    try {
      await adminApi.deleteShow(showId);
      setShowDeleteConfirm(false);
      onBack();
    } catch (err: any) {
      setError(err?.message || 'Failed to delete series');
      setShowDeleteConfirm(false);
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[50vh] flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-rose-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const selectedGenres = genresList.filter((g) => selectedGenreIds.includes(g.id));
  const trailerPreviewVideoId = extractYouTubeVideoId(youtubeTrailerId).replace(/[^a-zA-Z0-9_-]/g, '');

  return (
    <div className="max-w-5xl mx-auto space-y-8 pb-16">
      {/* Top Bar Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 text-xs text-neutral-400 hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to All TV Series</span>
        </button>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowPreviewModal(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 text-xs font-semibold rounded-lg border border-neutral-800 transition-colors cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Preview</span>
          </button>

          {isEditing && showId && (
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-neutral-900 hover:bg-rose-950/60 text-rose-400 text-xs font-semibold rounded-lg border border-neutral-800 hover:border-rose-800 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => handleSubmit(false)}
            disabled={saving}
            className="px-4 py-2 bg-neutral-900 hover:bg-neutral-800 text-neutral-200 text-xs font-semibold rounded-lg border border-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
          >
            Save as Draft
          </button>

          <button
            type="button"
            onClick={() => handleSubmit(true)}
            disabled={saving}
            className="flex items-center gap-1.5 px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer shadow-md disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Saving...' : isEditing ? 'Update & Publish' : 'Publish Series'}</span>
          </button>
        </div>
      </div>

      {/* Header */}
      <div>
        <h1 className="text-2xl font-black text-white tracking-tight">
          {isEditing ? `Edit Series: ${title || 'TV Series'}` : 'Add New TV Series'}
        </h1>
        <p className="text-xs text-neutral-400 mt-1">
          Configure series details, HTTPS poster &amp; backdrop image URLs, YouTube trailer URL, genres, and publication status.
        </p>
      </div>

      {/* Error & Success Messages */}
      {error && (
        <div className="p-3.5 rounded-lg bg-rose-950/60 border border-rose-800 text-xs text-rose-200 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <div>{error}</div>
        </div>
      )}

      {successMsg && (
        <div className="p-3.5 rounded-lg bg-emerald-950/60 border border-emerald-800 text-xs text-emerald-200 flex items-start gap-2.5">
          <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <div>{successMsg}</div>
        </div>
      )}

      {/* Form Sections */}
      <div className="space-y-6">
        {/* Section 1: Basic Information */}
        <div className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-bold uppercase tracking-wider text-neutral-200">
            1. Core Series Information
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">
                Series Title <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
                placeholder="e.g. Breaking Bad"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">
                URL Slug <span className="text-rose-500">*</span>
              </label>
              <div className="flex items-center">
                <span className="text-xs text-neutral-500 bg-neutral-950 border border-r-0 border-neutral-800 rounded-l-lg px-2.5 py-2">
                  /tv-show/
                </span>
                <input
                  type="text"
                  required
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="breaking-bad"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-r-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Original Title</label>
              <input
                type="text"
                value={originalTitle}
                onChange={(e) => setOriginalTitle(e.target.value)}
                placeholder="Original title if different"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Series Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as 'Ongoing' | 'Completed' | 'Upcoming')}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 cursor-pointer"
              >
                <option value="Ongoing">Ongoing</option>
                <option value="Completed">Completed</option>
                <option value="Upcoming">Upcoming</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Content Rating</label>
              <select
                value={contentRating}
                onChange={(e) => setContentRating(e.target.value)}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 cursor-pointer"
              >
                {CONTENT_RATINGS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-300 mb-1">
              Short Overview (Logline)
            </label>
            <textarea
              rows={2}
              value={overview}
              onChange={(e) => setOverview(e.target.value)}
              placeholder="Concise 1-2 sentence hook displayed on card previews..."
              className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-300 mb-1">Full Description</label>
            <textarea
              rows={4}
              value={fullDescription}
              onChange={(e) => setFullDescription(e.target.value)}
              placeholder="Comprehensive series storyline and synopsis displayed on show page..."
              className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
            />
          </div>
        </div>

        {/* Section 2: Posters, Backdrops & Trailer */}
        <div className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-5 space-y-5">
          <div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-neutral-200">
              2. Posters, Backdrops &amp; YouTube Trailer
            </h2>
            <p className="text-[11px] text-neutral-400 mt-1">
              Paste direct HTTPS image URLs below. Live previews render immediately and all URLs are stored directly in Cloudflare D1.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Poster Image URL */}
            <div className="space-y-2.5">
              <label className="block text-xs font-medium text-neutral-300">
                Poster Image URL (3:4 vertical portrait)
              </label>
              <input
                type="url"
                value={posterUrl}
                onChange={(e) => setPosterUrl(e.target.value)}
                placeholder="https://image.tmdb.org/t/p/w500/..."
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500 font-mono"
              />
              <div className="flex flex-wrap items-center gap-2">
                {mediaAssets.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setLibraryPickerTarget('poster')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[11px] font-medium cursor-pointer transition-colors"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>Pick from Library</span>
                  </button>
                )}
                {posterUrl.trim().startsWith('http') && (
                  <button
                    type="button"
                    disabled={savingLibraryTarget === 'poster'}
                    onClick={() => handleSaveUrlToLibrary('poster')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[11px] font-medium cursor-pointer transition-colors disabled:opacity-50"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" />
                    <span>{savingLibraryTarget === 'poster' ? 'Saving...' : 'Save to Library'}</span>
                  </button>
                )}
                {r2Configured && (
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[11px] font-medium cursor-pointer transition-colors">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{uploadingTarget === 'poster' ? 'Uploading...' : 'Upload to R2'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={uploadingTarget !== null}
                      onChange={(e) => handleR2Upload(e, 'poster')}
                      className="hidden"
                    />
                  </label>
                )}
                {posterUrl && (
                  <button
                    type="button"
                    onClick={() => setPosterUrl('')}
                    className="text-[11px] text-neutral-500 hover:text-rose-400 cursor-pointer ml-auto"
                  >
                    Clear
                  </button>
                )}
              </div>

              {posterUrl.trim() ? (
                <div className="flex items-start gap-3 pt-1">
                  <div className="w-24 aspect-[3/4] rounded-lg overflow-hidden border border-neutral-800 bg-neutral-950 shrink-0 flex items-center justify-center">
                    <SmartImage
                      src={posterUrl}
                      alt="Poster preview"
                      eager
                      onStatusChange={(s) => setPosterPreviewError(s === 'error')}
                      className="w-full h-full object-cover"
                      fallback={
                        <span className="text-[10px] text-rose-400 text-center px-2">
                          Failed to load
                        </span>
                      }
                    />
                  </div>
                  <div className="text-[11px] text-neutral-400 pt-1">
                    {posterPreviewError ? (
                      <span className="text-rose-400">
                        Could not load image preview. Verify the HTTPS URL points directly to an image.
                      </span>
                    ) : (
                      <span>Live poster preview ready for publishing.</span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="w-24 aspect-[3/4] rounded-lg border border-dashed border-neutral-800 bg-neutral-950/60 flex items-center justify-center text-[10px] text-neutral-600">
                  No Poster
                </div>
              )}
            </div>

            {/* Backdrop Image URL */}
            <div className="space-y-2.5">
              <label className="block text-xs font-medium text-neutral-300">
                Backdrop Image URL (16:9 wide banner)
              </label>
              <input
                type="url"
                value={backdropUrl}
                onChange={(e) => setBackdropUrl(e.target.value)}
                placeholder="https://image.tmdb.org/t/p/original/..."
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500 font-mono"
              />
              <div className="flex flex-wrap items-center gap-2">
                {mediaAssets.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setLibraryPickerTarget('backdrop')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[11px] font-medium cursor-pointer transition-colors"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>Pick from Library</span>
                  </button>
                )}
                {backdropUrl.trim().startsWith('http') && (
                  <button
                    type="button"
                    disabled={savingLibraryTarget === 'backdrop'}
                    onClick={() => handleSaveUrlToLibrary('backdrop')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[11px] font-medium cursor-pointer transition-colors disabled:opacity-50"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" />
                    <span>{savingLibraryTarget === 'backdrop' ? 'Saving...' : 'Save to Library'}</span>
                  </button>
                )}
                {r2Configured && (
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[11px] font-medium cursor-pointer transition-colors">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{uploadingTarget === 'backdrop' ? 'Uploading...' : 'Upload to R2'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={uploadingTarget !== null}
                      onChange={(e) => handleR2Upload(e, 'backdrop')}
                      className="hidden"
                    />
                  </label>
                )}
                {backdropUrl && (
                  <button
                    type="button"
                    onClick={() => setBackdropUrl('')}
                    className="text-[11px] text-neutral-500 hover:text-rose-400 cursor-pointer ml-auto"
                  >
                    Clear
                  </button>
                )}
              </div>

              {backdropUrl.trim() ? (
                <div className="space-y-1.5 pt-1">
                  <div className="w-44 aspect-video rounded-lg overflow-hidden border border-neutral-800 bg-neutral-950 flex items-center justify-center">
                    <SmartImage
                      src={backdropUrl}
                      alt="Backdrop preview"
                      eager
                      onStatusChange={(s) => setBackdropPreviewError(s === 'error')}
                      className="w-full h-full object-cover"
                      fallback={
                        <span className="text-[10px] text-rose-400 text-center px-2">
                          Failed to load
                        </span>
                      }
                    />
                  </div>
                  {backdropPreviewError && (
                    <p className="text-[11px] text-rose-400">
                      Could not load backdrop preview. Verify the HTTPS URL points directly to an image.
                    </p>
                  )}
                </div>
              ) : (
                <div className="w-44 aspect-video rounded-lg border border-dashed border-neutral-800 bg-neutral-950/60 flex items-center justify-center text-[10px] text-neutral-600">
                  No Backdrop
                </div>
              )}
            </div>
          </div>

          {/* YouTube Trailer URL */}
          <div className="pt-2 border-t border-neutral-800/80 space-y-2.5">
            <label className="block text-xs font-medium text-neutral-300">
              Official Trailer (YouTube URL or Video ID)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={youtubeTrailerId}
                onChange={(e) => setYoutubeTrailerId(e.target.value)}
                placeholder="https://www.youtube.com/watch?v=HhesaQXLuRY or https://youtu.be/HhesaQXLuRY"
                className="flex-1 bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
              />
              {trailerPreviewVideoId && (
                <button
                  type="button"
                  onClick={() => setShowTrailerTestModal(true)}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-semibold cursor-pointer shrink-0"
                >
                  <Play className="w-3.5 h-3.5 fill-current text-rose-500" />
                  <span>Preview Trailer</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Section 3: Genres & Production Details */}
        <div className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-bold uppercase tracking-wider text-neutral-200">
            3. Genres &amp; Production Details
          </h2>

          <div>
            <label className="block text-xs font-medium text-neutral-300 mb-2">
              Select Genres (Multi-select)
            </label>
            <div className="flex flex-wrap gap-2">
              {genresList.map((g) => {
                const isSelected = selectedGenreIds.includes(g.id);
                return (
                  <button
                    type="button"
                    key={g.id}
                    onClick={() => toggleGenre(g.id)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-rose-600 text-white shadow-sm'
                        : 'bg-neutral-950 text-neutral-400 hover:text-white border border-neutral-800'
                    }`}
                  >
                    {isSelected && '✓ '}
                    {g.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Release Year</label>
              <input
                type="number"
                value={releaseYear}
                onChange={(e) => setReleaseYear(parseInt(e.target.value, 10) || 2024)}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">End Year</label>
              <input
                type="number"
                value={endYear}
                onChange={(e) => setEndYear(e.target.value)}
                placeholder="Ongoing"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">IMDb Rating</label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="10"
                value={imdbRating}
                onChange={(e) => setImdbRating(e.target.value)}
                placeholder="e.g. 8.8"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Language</label>
              <input
                type="text"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                placeholder="English"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Country</label>
              <input
                type="text"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="United States"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Creator</label>
              <input
                type="text"
                value={creator}
                onChange={(e) => setCreator(e.target.value)}
                placeholder="Creator names"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Director</label>
              <input
                type="text"
                value={director}
                onChange={(e) => setDirector(e.target.value)}
                placeholder="Director names"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Cast Members</label>
              <input
                type="text"
                value={castMembers}
                onChange={(e) => setCastMembers(e.target.value)}
                placeholder="Comma-separated cast"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
              />
            </div>
          </div>
        </div>

        {/* Section 4: SEO Metadata */}
        <div className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-bold uppercase tracking-wider text-neutral-200">
            4. SEO &amp; Social Meta Tags
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Custom SEO Title</label>
              <input
                type="text"
                value={seoTitle}
                onChange={(e) => setSeoTitle(e.target.value)}
                placeholder="Defaults to series title"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-300 mb-1">Search Keywords</label>
              <input
                type="text"
                value={keywords}
                onChange={(e) => setKeywords(e.target.value)}
                placeholder="drama, thriller, crime, detective"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-300 mb-1">SEO Meta Description</label>
            <textarea
              rows={2}
              value={seoMetaDescription}
              onChange={(e) => setSeoMetaDescription(e.target.value)}
              placeholder="Recommended 120-160 characters for search snippets..."
              className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
            />
          </div>
        </div>

        {/* Section 5: Publication Flags */}
        <div className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-bold uppercase tracking-wider text-neutral-200">
            5. Placement &amp; Visibility Toggles
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="flex items-center gap-3 p-3 bg-neutral-950 rounded-lg border border-neutral-800 cursor-pointer hover:border-neutral-700">
              <input
                type="checkbox"
                checked={isPublished}
                onChange={(e) => setIsPublished(e.target.checked)}
                className="w-4 h-4 accent-rose-600 rounded"
              />
              <div>
                <span className="text-xs font-semibold text-white block">Published</span>
                <span className="text-[11px] text-neutral-500">Live on public catalog</span>
              </div>
            </label>

            <label className="flex items-center gap-3 p-3 bg-neutral-950 rounded-lg border border-neutral-800 cursor-pointer hover:border-neutral-700">
              <input
                type="checkbox"
                checked={isFeatured}
                onChange={(e) => setIsFeatured(e.target.checked)}
                className="w-4 h-4 accent-rose-600 rounded"
              />
              <div>
                <span className="text-xs font-semibold text-white block">Featured Hero Banner</span>
                <span className="text-[11px] text-neutral-500">Show on homepage banner</span>
              </div>
            </label>

            <label className="flex items-center gap-3 p-3 bg-neutral-950 rounded-lg border border-neutral-800 cursor-pointer hover:border-neutral-700">
              <input
                type="checkbox"
                checked={isTrending}
                onChange={(e) => setIsTrending(e.target.checked)}
                className="w-4 h-4 accent-rose-600 rounded"
              />
              <div>
                <span className="text-xs font-semibold text-white block">Trending Spotlight</span>
                <span className="text-[11px] text-neutral-500">Feature in trending carousel</span>
              </div>
            </label>
          </div>
        </div>
      </div>

      {/* Bottom Action Footer */}
      <div className="flex items-center justify-end gap-3 pt-4 border-t border-neutral-900">
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 text-xs font-semibold rounded-lg border border-neutral-800 cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => handleSubmit(isPublished)}
          disabled={saving}
          className="flex items-center gap-2 px-5 py-2.5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer shadow-md disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          <span>
            {saving
              ? 'Saving...'
              : isEditing
              ? 'Save Series Changes'
              : isPublished
              ? 'Create & Publish Series'
              : 'Create Draft Series'}
          </span>
        </button>
      </div>

      {/* Media Library Picker Modal */}
      {libraryPickerTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-2xl bg-neutral-900 border border-neutral-800 rounded-2xl p-6 shadow-2xl space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">
                Select {libraryPickerTarget === 'poster' ? 'Poster' : 'Backdrop'} from Media Library
              </h3>
              <button
                type="button"
                onClick={() => setLibraryPickerTarget(null)}
                className="p-1 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {mediaAssets.map((asset) => (
                <button
                  type="button"
                  key={asset.id}
                  onClick={() => {
                    if (libraryPickerTarget === 'poster') {
                      setPosterUrl(asset.url);
                    } else {
                      setBackdropUrl(asset.url);
                    }
                    setLibraryPickerTarget(null);
                  }}
                  className="rounded-xl bg-neutral-950 border border-neutral-800 hover:border-rose-500 overflow-hidden text-left cursor-pointer transition-colors"
                >
                  <div className="aspect-video bg-neutral-900 overflow-hidden">
                    <SmartImage
                      src={asset.url}
                      alt={asset.filename}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="p-2 text-[11px] text-neutral-300 truncate">{asset.filename}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Series Preview Modal */}
      {showPreviewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-2xl bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-neutral-800">
              <div className="text-xs font-bold uppercase tracking-wider text-neutral-300">
                Catalog Preview · {isPublished ? 'Published' : 'Draft'}
              </div>
              <button
                type="button"
                onClick={() => setShowPreviewModal(false)}
                className="p-1 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="relative h-48 bg-neutral-950">
              <SmartImage
                src={backdropUrl}
                fallbackSrc={posterUrl}
                alt={title}
                eager
                className="w-full h-full object-cover opacity-60"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-neutral-900 via-neutral-900/60 to-transparent" />
            </div>

            <div className="p-6 -mt-20 relative flex flex-col sm:flex-row gap-5">
              {(posterUrl || backdropUrl) && (
                <div className="w-28 aspect-[3/4] rounded-lg overflow-hidden border border-neutral-700 bg-neutral-950 shrink-0 shadow-lg">
                  <SmartImage
                    src={posterUrl}
                    fallbackSrc={backdropUrl}
                    alt={title}
                    eager
                    className="w-full h-full object-cover"
                  />
                </div>
              )}

              <div className="space-y-2.5 flex-1">
                <h3 className="text-xl font-black text-white">{title || 'Untitled Series'}</h3>
                <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-300 font-mono">
                  <span className="inline-flex items-center gap-1 text-amber-400 font-semibold">
                    <Star className="w-3.5 h-3.5 fill-amber-400" />
                    {parseFloat(imdbRating || '0').toFixed(1)}
                  </span>
                  <span>·</span>
                  <span>{releaseYear}</span>
                  <span>·</span>
                  <span>{contentRating}</span>
                  <span>·</span>
                  <span>{status}</span>
                  <span>·</span>
                  <span>{language}</span>
                </div>
                {selectedGenres.length > 0 && (
                  <p className="text-xs text-neutral-400">
                    {selectedGenres.map((g) => g.name).join(' · ')}
                  </p>
                )}
                <p className="text-xs text-neutral-300 leading-relaxed">
                  {overview || fullDescription || 'No synopsis added yet.'}
                </p>
              </div>
            </div>

            <div className="px-6 py-4 bg-neutral-950/60 border-t border-neutral-800 flex items-center justify-between">
              <span className="text-[11px] text-neutral-500 font-mono">/tv-show/{slug || '...'}</span>
              <div className="flex items-center gap-2">
                {isEditing && isPublished && slug && onViewLive && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowPreviewModal(false);
                      onViewLive(slug);
                    }}
                    className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg cursor-pointer"
                  >
                    Open Live Page
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(false)}
                  className="px-3.5 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-semibold rounded-lg cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Trailer Preview Modal */}
      {showTrailerTestModal && trailerPreviewVideoId && (
        <TrailerModal
          youtubeId={youtubeTrailerId}
          onClose={() => setShowTrailerTestModal(false)}
        />
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-2xl p-6 shadow-2xl space-y-4">
            <h3 className="text-base font-bold text-white">Delete TV Series?</h3>
            <p className="text-xs text-neutral-400 leading-relaxed">
              This will permanently delete <strong className="text-white">{title}</strong> and all associated
              seasons and episodes from the database. This action cannot be undone.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="px-4 py-2 text-xs text-neutral-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteShow}
                disabled={deleting}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg cursor-pointer disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete Forever'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
