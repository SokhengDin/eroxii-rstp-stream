import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

export default function HoldButton({ onConfirm, holdMs = 1000, disabled, busy, icon: Icon, label, tone = 'green' }) {
  const [progress, setProgress] = useState(0);
  const frameRef = useRef(null);
  const startRef = useRef(0);

  const tones = {
    green: { base: 'bg-green-600 hover:bg-green-700', fill: 'bg-green-800' },
    red:   { base: 'bg-red-600 hover:bg-red-700',     fill: 'bg-red-800' },
  }[tone];

  const cancel = () => {
    cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    setProgress(0);
  };

  const start = (e) => {
    if (disabled || busy || frameRef.current) return;
    if (e.type === 'keydown' && (e.repeat || (e.key !== ' ' && e.key !== 'Enter'))) return;
    if (e.type === 'keydown') e.preventDefault();
    startRef.current = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - startRef.current) / holdMs);
      setProgress(p);
      if (p >= 1) {
        frameRef.current = null;
        setProgress(0);
        onConfirm();
        return;
      }
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
  };

  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  return (
    <button
      type="button"
      disabled={disabled || busy}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onKeyDown={start}
      onKeyUp={cancel}
      onBlur={cancel}
      onContextMenu={(e) => e.preventDefault()}
      className={`relative overflow-hidden select-none touch-none flex items-center justify-center gap-2 px-4 py-3 rounded-lg text-white font-medium shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${tones.base}`}
    >
      <span className={`absolute inset-y-0 left-0 ${tones.fill}`} style={{ width: `${progress * 100}%` }} />
      <span className="relative flex items-center gap-2">
        {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Icon className="w-5 h-5" />}
        <span>{progress > 0 ? 'Keep holding…' : label}</span>
      </span>
    </button>
  );
}
