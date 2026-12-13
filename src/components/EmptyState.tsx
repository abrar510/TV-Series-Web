import React from 'react';
import { Film, Shield } from 'lucide-react';

interface EmptyStateProps {
  onGoToAdmin: () => void;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ onGoToAdmin }) => {
  return (
    <div className="max-w-2xl mx-auto my-16 px-6 py-12 rounded-2xl bg-neutral-900/60 border border-neutral-800 text-center">
      <div className="w-14 h-14 mx-auto rounded-full bg-rose-600/10 border border-rose-500/20 flex items-center justify-center text-rose-500 mb-4">
        <Film className="w-7 h-7" />
      </div>

      <h3 className="text-xl font-bold text-white mb-2">No Published TV Series Yet</h3>

      <p className="text-sm text-neutral-400 mb-6 max-w-md mx-auto leading-relaxed">
        The catalog database is connected and ready. Publish your first TV series, season, and episode through the Admin Dashboard.
      </p>

      <div className="flex flex-wrap items-center justify-center gap-3">
        <button
          onClick={onGoToAdmin}
          className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition-colors cursor-pointer shadow-md"
        >
          <Shield className="w-4 h-4" />
          <span>Open Admin Dashboard</span>
        </button>
      </div>
    </div>
  );
};
