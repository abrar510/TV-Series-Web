import React, { useState, useEffect } from 'react';
import { adminApi } from '../../services/api';
import { MediaAsset } from '../../types';
import { SmartImage } from '../../components/SmartImage';
import { normalizeImageUrl } from '../../utils/mediaUrl';
import {
  Upload,
  Copy,
  Check,
  Cloud,
  AlertCircle,
  Link2,
  Trash2,
  Database,
} from 'lucide-react';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return 'HTTPS URL';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const AdminMedia: React.FC = () => {
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [r2Configured, setR2Configured] = useState<boolean>(false);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [registeringUrl, setRegisteringUrl] = useState(false);
  const [externalUrl, setExternalUrl] = useState('');
  const [externalFilename, setExternalFilename] = useState('');
  const [previewError, setPreviewError] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<MediaAsset | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadMedia = async () => {
    try {
      const res = await adminApi.getMedia();
      setAssets(res.assets || []);
      setR2Configured(Boolean(res.r2Configured));
    } catch (err: any) {
      setError(err?.message || 'Failed to load media library');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMedia();
  }, []);

  useEffect(() => {
    setPreviewError(false);
  }, [externalUrl]);

  const handleR2Upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError(null);
    setSuccess(null);

    if (file.size > 5 * 1024 * 1024) {
      setError('File exceeds 5MB size limit.');
      return;
    }

    setUploading(true);
    try {
      const res = await adminApi.uploadFile(file);
      setSuccess(`Uploaded "${res.asset.filename}" to Cloudflare R2.`);
      await loadMedia();
    } catch (err: any) {
      setError(err?.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleRegisterUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!externalUrl.trim()) {
      setError('Please enter a valid https:// or http:// image URL.');
      return;
    }

    setRegisteringUrl(true);
    try {
      const normalized = normalizeImageUrl(externalUrl) || externalUrl.trim();
      const res = await adminApi.registerExternalImage(
        normalized,
        externalFilename.trim() || undefined
      );
      setExternalUrl('');
      setExternalFilename('');
      setSuccess(`Saved "${res.asset.filename}" to your D1 Media Library.`);
      await loadMedia();
    } catch (err: any) {
      setError(err?.message || 'Failed to register image URL');
    } finally {
      setRegisteringUrl(false);
    }
  };

  const handleCopy = (id: string, url: string) => {
    const fullUrl = url.startsWith('/') ? `${window.location.origin}${url}` : url;
    navigator.clipboard.writeText(fullUrl);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleDeleteAsset = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    setError(null);
    setSuccess(null);

    try {
      await adminApi.deleteMedia(confirmDelete.id);
      setConfirmDelete(null);
      setSuccess('Media URL removed from library.');
      await loadMedia();
    } catch (err: any) {
      setError(err?.message || 'Failed to delete media asset');
      setConfirmDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="max-w-5xl space-y-8 pb-12">
      <div>
        <h1 className="text-2xl font-black text-white tracking-tight">Media Library</h1>
        <p className="text-xs text-neutral-400 mt-1">
          Save and preview HTTPS poster, backdrop, and episode thumbnail URLs directly in Cloudflare D1.
        </p>
      </div>

      {/* Storage Status Info */}
      {r2Configured ? (
        <div className="p-4 rounded-xl bg-emerald-950/40 border border-emerald-800/70 flex items-start gap-3 text-xs text-emerald-200">
          <Cloud className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <div>
            <strong className="text-emerald-100">External URLs &amp; Cloudflare R2 Active:</strong> You can save external HTTPS image URLs or upload files directly to your bound <code className="font-mono">MEDIA_BUCKET</code> R2 bucket.
          </div>
        </div>
      ) : (
        <div className="p-4 rounded-xl bg-neutral-900/70 border border-neutral-800 flex items-start gap-3 text-xs text-neutral-300">
          <Database className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <div>
            <strong className="text-white">D1 External Image URL Mode:</strong> Cloudflare R2 is not required. Paste HTTPS image URLs below (or directly inside Series and Episode forms) to preview and store them in Cloudflare D1.
          </div>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-lg bg-rose-950/60 border border-rose-800 text-xs text-rose-200 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <div>{error}</div>
        </div>
      )}

      {success && (
        <div className="p-3.5 rounded-lg bg-emerald-950/60 border border-emerald-800 text-xs text-emerald-200 flex items-start gap-2.5">
          <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <div>{success}</div>
        </div>
      )}

      {/* External URL Registration + Preview */}
      <div className={`grid grid-cols-1 ${r2Configured ? 'md:grid-cols-2' : ''} gap-6`}>
        <form
          onSubmit={handleRegisterUrl}
          className="p-6 rounded-2xl bg-neutral-900/60 border border-neutral-800 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Link2 className="w-4 h-4 text-rose-500" />
            <span>Add External Image URL</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-400 mb-1">
                Image URL (HTTPS)
              </label>
              <input
                type="text"
                inputMode="url"
                required
                value={externalUrl}
                onChange={(e) => setExternalUrl(e.target.value)}
                placeholder="https://image.tmdb.org/t/p/original/..."
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-400 mb-1">
                Label / Reference Name (Optional)
              </label>
              <input
                type="text"
                value={externalFilename}
                onChange={(e) => setExternalFilename(e.target.value)}
                placeholder="e.g. series-poster.jpg"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500"
              />
            </div>
          </div>

          {externalUrl.trim() && (
            <div className="flex items-center gap-4 pt-1">
              <div className="w-32 aspect-video rounded-lg overflow-hidden border border-neutral-800 bg-neutral-950 shrink-0 flex items-center justify-center">
                <SmartImage
                  src={externalUrl}
                  alt="URL preview"
                  eager
                  onStatusChange={(s) => setPreviewError(s === 'error')}
                  className="w-full h-full object-cover"
                  fallback={
                    <span className="text-[10px] text-rose-400 text-center px-2">
                      Failed to load
                    </span>
                  }
                />
              </div>
              <span className="text-[11px] text-neutral-400">
                {previewError
                  ? 'Preview failed. Ensure the URL points directly to an image.'
                  : 'Image preview loaded. Click Save below to store in D1.'}
              </span>
            </div>
          )}

          <button
            type="submit"
            disabled={registeringUrl}
            className="px-5 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer transition-colors disabled:opacity-50"
          >
            {registeringUrl ? 'Saving...' : 'Save Image URL to Library'}
          </button>
        </form>

        {/* Direct File Upload (Shown only when R2 MEDIA_BUCKET is bound) */}
        {r2Configured && (
          <div className="p-6 rounded-2xl bg-neutral-900/60 border-2 border-dashed border-neutral-800 flex flex-col items-center justify-center text-center space-y-3">
            <div className="w-12 h-12 rounded-full bg-rose-600/10 text-rose-500 border border-rose-500/20 flex items-center justify-center">
              <Upload className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-white">Upload to Cloudflare R2</h3>
              <p className="text-xs text-neutral-400 max-w-xs">
                JPEG, PNG, or WebP up to 5MB. Validated server-side by binary signature.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors shadow-md bg-rose-600 hover:bg-rose-500 text-white cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>{uploading ? 'Uploading...' : 'Choose Image File'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={uploading}
                onChange={handleR2Upload}
                className="hidden"
              />
            </label>
          </div>
        )}
      </div>

      {/* Media Gallery */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-wider text-neutral-200">
            Saved Image URLs ({assets.length})
          </h2>
        </div>

        {loading ? (
          <div className="py-12 flex justify-center">
            <div className="w-7 h-7 border-2 border-rose-600 border-t-transparent rounded-full animate-spin" />
          </div>
        ) : assets.length === 0 ? (
          <div className="p-10 text-center rounded-xl bg-neutral-900/30 border border-neutral-800 text-xs text-neutral-500">
            No saved media URLs yet. Add an HTTPS image URL above or paste poster/backdrop URLs directly inside the series editor.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {assets.map((asset) => (
              <div
                key={asset.id}
                className="rounded-xl bg-neutral-900/60 border border-neutral-800 overflow-hidden flex flex-col"
              >
                <div className="aspect-video bg-neutral-950 overflow-hidden">
                  <SmartImage
                    src={asset.url}
                    alt={asset.filename}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-3.5 space-y-2.5 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="text-xs font-semibold text-white truncate">
                      {asset.filename}
                    </div>
                    <div className="text-[11px] text-neutral-500 font-mono mt-0.5">
                      {asset.storage_provider.toUpperCase()} · {formatBytes(asset.size_bytes)}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleCopy(asset.id, asset.url)}
                      className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[11px] font-medium cursor-pointer"
                    >
                      {copiedId === asset.id ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedId === asset.id ? 'Copied' : 'Copy URL'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setConfirmDelete(asset)}
                      className="p-1.5 rounded bg-neutral-800 hover:bg-rose-950/70 text-neutral-400 hover:text-rose-400 cursor-pointer"
                      title="Delete asset"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-2xl p-6 shadow-2xl space-y-4">
            <h3 className="text-base font-bold text-white">Delete Media URL?</h3>
            <p className="text-xs text-neutral-400 leading-relaxed">
              Delete <strong className="text-white">{confirmDelete.filename}</strong>? URLs currently linked to a series, season, or episode cannot be deleted until unlinked.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2 text-xs text-neutral-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteAsset}
                disabled={deleting}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg cursor-pointer disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
