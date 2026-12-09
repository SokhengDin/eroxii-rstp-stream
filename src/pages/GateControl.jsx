import { useEffect, useState, useCallback } from 'react';
import { Unlock, Lock, Terminal, Trash2, AlertCircle, CheckCircle2, Info, HelpCircle, Hand } from 'lucide-react';
import HoldButton from '../components/HoldButton';
import { apiFetch } from '../utils/api';

const GATES = [
  { id: 'barrel1', name: 'Barrel 1' },
  { id: 'barrel2', name: 'Barrel 2' },
];

const REFRESH_MS = 10_000;

const timeOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const verb   = (control) => (control === 'open' ? 'Open' : 'Close');

function GateCard({ gate, last, busy, onCommand }) {
  const reported = last?.ok && typeof last.state === 'boolean' ? (last.state ? 'open' : 'closed') : null;

  const badge = {
    open:    { icon: Unlock,     text: 'Reported open',   cls: 'bg-green-100 text-green-700' },
    closed:  { icon: Lock,       text: 'Reported closed', cls: 'bg-red-100 text-red-700' },
    unknown: { icon: HelpCircle, text: 'State unknown',  cls: 'bg-gray-100 text-gray-600' },
  }[reported ?? 'unknown'];
  const BadgeIcon = badge.icon;

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 md:p-5 shadow-sm flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-gray-900">{gate.name}</h3>
          <p className="text-xs text-gray-500 mt-1">
            {last
              ? <>Last command: <span className="font-medium text-gray-700">{verb(last.control)}</span> at {timeOf(last.at)} by {last.by}{!last.ok && <span className="text-red-600"> (failed)</span>}</>
              : 'No command sent since the server started'}
          </p>
        </div>
        <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium flex-shrink-0 ${badge.cls}`}>
          <BadgeIcon className="w-3.5 h-3.5" />
          <span>{badge.text}</span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <HoldButton
          icon={Unlock}
          label="Hold to open"
          tone="green"
          busy={busy === 'open'}
          disabled={!!busy}
          onConfirm={() => onCommand(gate.id, 'open')}
        />
        <HoldButton
          icon={Lock}
          label="Hold to close"
          tone="red"
          busy={busy === 'close'}
          disabled={!!busy}
          onConfirm={() => onCommand(gate.id, 'close')}
        />
      </div>
    </div>
  );
}

function GateControl() {
  const [lastCommands, setLastCommands] = useState({});
  const [busy, setBusy]                 = useState({});
  const [log, setLog]                   = useState([]);

  const addLog = (message, type = 'info') => {
    setLog((prev) => [...prev, { at: Date.now(), message, type }].slice(-500));
  };

  const refresh = useCallback(async () => {
    try {
      const res = await apiFetch('/api/gate');
      if (res.ok) setLastCommands(await res.json());
    } catch {}
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const sendCommand = async (gateId, control) => {
    const name = GATES.find((g) => g.id === gateId)?.name || gateId;
    setBusy((prev) => ({ ...prev, [gateId]: control }));
    addLog(`Sending ${control} to ${name}…`);

    try {
      const res  = await apiFetch(`/api/gate/${encodeURIComponent(gateId)}?control=${control}`, {
        signal: AbortSignal.timeout(6000),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        addLog(`${name}: ${data.message || `HTTP ${res.status}`}`, 'error');
      } else if (typeof data.state === 'boolean') {
        addLog(`${name}: ${control} done, gate reports ${data.state ? 'open' : 'closed'}`, 'success');
      } else {
        addLog(`${name}: ${control} sent, but the gate did not report its state`);
      }
    } catch (err) {
      addLog(
        err.name === 'TimeoutError'
          ? `${name}: no answer from the server. Check the connection and try again.`
          : `${name}: connection error (${err.message})`,
        'error'
      );
    } finally {
      setBusy((prev) => ({ ...prev, [gateId]: null }));
      refresh();
    }
  };

  const logIcon = {
    success: <CheckCircle2 className="w-4 h-4 text-green-400 flex-shrink-0 mt-0.5" />,
    error:   <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />,
    info:    <Info className="w-4 h-4 text-blue-400 flex-shrink-0 mt-0.5" />,
  };

  return (
    <div className="flex-1 flex flex-col bg-gray-50 min-h-0">
      <div className="bg-white border-b border-gray-200 px-4 md:px-8 py-4 md:py-6">
        <h1 className="text-lg md:text-2xl font-bold text-gray-900">Gate Control</h1>
        <p className="text-sm text-gray-500 mt-1 flex items-center gap-1.5">
          <Hand className="w-4 h-4 flex-shrink-0" />
          Press and hold a button to move a barrier
        </p>
      </div>

      <div className="flex-1 flex flex-col min-h-0 overflow-y-auto p-3 md:p-6 gap-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 flex-shrink-0">
          {GATES.map((gate) => (
            <GateCard
              key={gate.id}
              gate={gate}
              last={lastCommands[gate.id]}
              busy={busy[gate.id]}
              onCommand={sendCommand}
            />
          ))}
        </div>

        <div className="flex-1 min-h-[220px] bg-white rounded-xl border border-gray-200 overflow-hidden shadow-sm flex flex-col">
          <div className="flex items-center justify-between px-4 md:px-5 py-3 border-b border-gray-200 flex-shrink-0">
            <div className="flex items-center gap-2">
              <Terminal className="w-5 h-5 text-gray-600" />
              <h2 className="text-base font-semibold text-gray-900">Activity on this screen</h2>
            </div>
            <button
              onClick={() => setLog([])}
              className="flex items-center gap-2 px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-50 rounded-lg transition-colors"
            >
              <Trash2 className="w-4 h-4" />
              <span>Clear</span>
            </button>
          </div>

          <div className="flex-1 bg-gray-900 p-4 md:p-5 font-mono text-sm overflow-y-auto min-h-0">
            {log.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-gray-500 text-center">
                <Terminal className="w-10 h-10 mb-3 opacity-50" />
                <p className="text-sm">No commands sent from this screen yet</p>
              </div>
            ) : (
              <div className="space-y-2">
                {log.map((entry, index) => (
                  <div key={index} className="flex gap-3">
                    <span className="text-gray-500 text-xs whitespace-nowrap flex-shrink-0 mt-0.5">{timeOf(entry.at)}</span>
                    <div className="flex items-start gap-2 flex-1 min-w-0">
                      {logIcon[entry.type]}
                      <span className={entry.type === 'success' ? 'text-green-400' : entry.type === 'error' ? 'text-red-400' : 'text-gray-300'}>
                        {entry.message}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default GateControl;
