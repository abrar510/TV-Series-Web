import React, { useState, useEffect } from 'react';
import { Genre } from '../../types';
import { adminApi } from '../../services/api';
import { PlusCircle, Trash2, Check, AlertCircle, Edit2, X } from 'lucide-react';

export const AdminGenres: React.FC = () => {
  const [genres, setGenres] = useState<Genre[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editingGenre, setEditingGenre] = useState<Genre | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Genre | null>(null);

  const loadGenres = async () => {
    try {
      const data = await adminApi.getGenres();
      setGenres(data);
    } catch (err: any) {
      setError(err?.message || 'Failed to fetch genres');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadGenres();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      if (editingGenre) {
        const res = await adminApi.updateGenre(editingGenre.id, {
          name: name.trim(),
          description: description.trim(),
        });
        if (res.liveSync?.configured && !res.liveSync.synced) {
          setError(`Genre updated locally, but live sync failed: ${res.liveSync.error || 'Unknown error'}`);
        } else {
          setSuccess(
            res.liveSync?.configured && res.liveSync.synced
              ? 'Genre updated and synced live.'
              : 'Genre updated successfully'
          );
        }
        setEditingGenre(null);
      } else {
        const res = await adminApi.createGenre({ name: name.trim(), description: description.trim() });
        if (res.liveSync?.configured && !res.liveSync.synced) {
          setError(`Genre created locally, but live sync failed: ${res.liveSync.error || 'Unknown error'}`);
        } else {
          setSuccess(
            res.liveSync?.configured && res.liveSync.synced
              ? 'Genre created and synced live.'
              : 'Genre created successfully'
          );
        }
      }
      setName('');
      setDescription('');
      await loadGenres();
    } catch (err: any) {
      setError(err.message || 'Failed to save genre');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (g: Genre) => {
    setEditingGenre(g);
    setName(g.name);
    setDescription(g.description || '');
    setError(null);
    setSuccess(null);
  };

  const cancelEdit = () => {
    setEditingGenre(null);
    setName('');
    setDescription('');
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setError(null);
    setSuccess(null);
    try {
      const res = await adminApi.deleteGenre(deleteTarget.id);
      const deletedName = deleteTarget.name;
      setDeleteTarget(null);
      if (res.liveSync?.configured && !res.liveSync.synced) {
        setError(`Deleted genre "${deletedName}" locally, but live sync failed: ${res.liveSync.error || 'Unknown error'}`);
      } else {
        setSuccess(`Deleted genre "${deletedName}"${res.liveSync?.synced ? ' and synced live' : ''}`);
      }
      await loadGenres();
    } catch (err: any) {
      setError(`Error deleting genre: ${err.message}`);
      setDeleteTarget(null);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[40vh] flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-rose-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-black text-white tracking-tight">Categories &amp; Genres</h1>
        <p className="text-xs text-neutral-400 mt-1">
          Manage categorization tags and thematic taxonomy for all catalog TV shows.
        </p>
      </div>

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

      <form onSubmit={handleSubmit} className="p-5 rounded-xl bg-neutral-900/60 border border-neutral-800 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-300">
            {editingGenre ? `Edit Genre: ${editingGenre.name}` : 'Add New Genre'}
          </h3>
          {editingGenre && (
            <button
              type="button"
              onClick={cancelEdit}
              className="flex items-center gap-1 text-xs text-neutral-400 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Cancel Edit</span>
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-neutral-400 mb-1">Genre Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Cyberpunk"
              className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-neutral-400 mb-1">Description</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="High tech and dystopian noir"
              className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="flex items-center gap-1.5 px-4 py-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold rounded-lg shadow-sm cursor-pointer"
          >
            <PlusCircle className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : editingGenre ? 'Update Genre' : 'Add Genre'}</span>
          </button>
        </div>
      </form>

      <div className="rounded-xl bg-neutral-900/40 border border-neutral-800 overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="bg-neutral-950 text-neutral-400 border-b border-neutral-800">
            <tr>
              <th className="px-4 py-3">Genre Name</th>
              <th className="px-4 py-3">Slug</th>
              <th className="px-4 py-3">Description</th>
              <th className="px-4 py-3">Linked Series</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-800/60 text-neutral-300">
            {genres.map((g) => (
              <tr key={g.id} className="hover:bg-neutral-900/50">
                <td className="px-4 py-3 font-semibold text-white">{g.name}</td>
                <td className="px-4 py-3 font-mono text-neutral-400">{g.slug}</td>
                <td className="px-4 py-3 text-neutral-400 max-w-xs truncate">{g.description || '—'}</td>
                <td className="px-4 py-3 font-mono text-neutral-400">{g.show_count || 0}</td>
                <td className="px-4 py-3 text-right space-x-1">
                  <button
                    onClick={() => startEdit(g)}
                    className="p-1.5 text-neutral-400 hover:text-white transition-colors cursor-pointer"
                    title="Edit genre"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setDeleteTarget(g)}
                    className="p-1.5 text-neutral-500 hover:text-rose-400 transition-colors cursor-pointer"
                    title="Delete genre"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-sm bg-neutral-900 border border-neutral-800 rounded-2xl p-6 space-y-4 text-center">
            <h3 className="text-base font-bold text-white">Delete Genre "{deleteTarget.name}"?</h3>
            <p className="text-xs text-neutral-400">
              Series linked to this genre will remain intact, but the tag association will be removed.
            </p>
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs text-neutral-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
