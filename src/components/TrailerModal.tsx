import React from 'react';
import { X } from 'lucide-react';

interface TrailerModalProps {
  youtubeId: string;
  onClose: () => void;
}

export function extractYouTubeVideoId(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const u = new URL(trimmed);
      if (u.hostname.includes('youtu.be')) {
        return u.pathname.replace(/^\/+/, '').split('/')[0] || '';
      }
      if (u.searchParams.get('v')) {
        return u.searchParams.get('v') || '';
      }
      const pathMatch = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/?#]+)/);
      if (pathMatch) return pathMatch[1];
    }
  } catch {
    // Fall back to raw ID parsing
  }
  if (trimmed.includes('v=')) {
    return trimmed.split('v=')[1].split('&')[0];
  }
  if (trimmed.includes('youtu.be/')) {
    return trimmed.split('youtu.be/')[1].split('?')[0];
  }
  return trimmed;
}

export const TrailerModal: React.FC<TrailerModalProps> = ({ youtubeId, onClose }) => {
  const cleanId = extractYouTubeVideoId(youtubeId).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanId) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/90 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-4xl bg-neutral-950 border border-neutral-800 rounded-2xl overflow-hidden shadow-2xl">
        {/* Top Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-neutral-800 bg-neutral-900/50">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
            Official Trailer
          </span>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Video Player Frame */}
        <div className="relative aspect-video w-full bg-black">
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${cleanId}?autoplay=1&rel=0`}
            title="TV Show Trailer"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="w-full h-full border-0"
          />
        </div>
      </div>
    </div>
  );
};
