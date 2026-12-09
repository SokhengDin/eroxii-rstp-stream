import { useEffect, useState } from 'react';
import { Trash2, Loader2 } from 'lucide-react';

export default function ConfirmButton({ onConfirm, title = 'Remove' }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);

  const click = async () => {
    if (!armed) {
      setArmed(true);
      return;
    }
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };

  return (
    <button
      type="button"
      onClick={click}
      disabled={busy}
      title={title}
      className={`flex items-center gap-1.5 rounded transition-colors flex-shrink-0 disabled:opacity-50 ${
        armed
          ? 'px-2.5 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700'
          : 'p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50'
      }`}
    >
      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
      {armed && !busy && <span>Confirm</span>}
    </button>
  );
}
