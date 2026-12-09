import { Loader2, VideoOff, AlertTriangle, Radio, RotateCw } from 'lucide-react';

const formatTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function LiveBadge({ live, label }) {
  return (
    <div className="absolute top-1.5 left-1.5 z-10 flex items-center gap-1 bg-black/60 backdrop-blur-sm px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wide text-white">
      <Radio className={`w-3 h-3 ${live ? 'text-red-500' : 'text-gray-400'}`} />
      <span>{label}</span>
    </div>
  );
}

export default function StreamOverlay({ state, since, message, onRetry }) {
  if (state === 'live') return null;

  const views = {
    connecting:   { icon: Loader2,       spin: true,  title: 'Connecting…',  detail: null },
    reconnecting: { icon: Loader2,       spin: true,  title: 'Reconnecting…', detail: since ? `Lost at ${formatTime(since)}` : null },
    nosignal:     { icon: VideoOff,      spin: false, title: 'No signal',     detail: since ? `Since ${formatTime(since)}` : null },
    error:        { icon: AlertTriangle, spin: false, title: 'Cannot play',   detail: message || null },
  };
  const view = views[state] || views.connecting;
  const Icon = view.icon;

  return (
    <div className="absolute inset-0 z-[5] flex items-center justify-center bg-gray-900/70 pointer-events-none">
      <div className="text-center px-3">
        <Icon className={`w-6 h-6 mx-auto mb-1.5 ${state === 'error' ? 'text-red-400' : 'text-gray-300'} ${view.spin ? 'animate-spin' : ''}`} />
        <p className="text-sm font-medium text-white">{view.title}</p>
        {view.detail && <p className="text-xs text-gray-300 mt-0.5 line-clamp-2">{view.detail}</p>}
        {onRetry && state === 'error' && (
          <button
            onClick={onRetry}
            className="pointer-events-auto mt-2 inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-white/15 hover:bg-white/25 rounded-md transition-colors"
          >
            <RotateCw className="w-3 h-3" />
            Retry
          </button>
        )}
      </div>
    </div>
  );
}
