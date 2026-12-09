import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Play, Pause, CheckCircle, XCircle, Maximize, Minimize, Zap, MonitorPlay, Expand, Shrink, AlertTriangle,
} from 'lucide-react';
import RTSPPlayer from '../components/RTSPPlayer';
import WebRTCPlayer from '../components/WebRTCPlayer';
import { apiFetch } from '../utils/api';

const isTauri = typeof window !== 'undefined' && window.__TAURI_INTERNALS__;

const tauriInvokePromise = isTauri
  ? import('@tauri-apps/api/core').then((m) => m.invoke)
  : Promise.resolve(null);

const CAMERAS_PER_PAGE = 9;
const PAUSED_KEY       = 'paused-cameras';

const getGridCols = (count) => {
  if (count <= 1) return 1;
  if (count <= 4) return 2;
  return 3;
};

const loadPaused = () => {
  try {
    return new Set(JSON.parse(localStorage.getItem(PAUSED_KEY) || '[]'));
  } catch {
    return new Set();
  }
};

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

const requestFs = (el) => el?.requestFullscreen?.().catch(() => {});
const exitFs = () => {
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
};

function CameraDisplay({ isAdmin = false }) {
  const [cameras, setCameras]                 = useState([]);
  const [loadError, setLoadError]             = useState('');
  const [tiles, setTiles]                     = useState({});
  const [paused, setPaused]                   = useState(loadPaused);
  const [currentTab, setCurrentTab]           = useState(0);
  const [ffmpegAvailable, setFfmpegAvailable] = useState(null);
  const [gridFullscreen, setGridFullscreen]   = useState(false);
  const [focusedId, setFocusedId]             = useState(null);
  const [mode, setMode]                       = useState(() => localStorage.getItem('stream-mode') || 'jsmpeg');

  const rootRef     = useRef(null);
  const tileRefs    = useRef({});
  const startingRef = useRef(new Set());
  const isWide      = useMediaQuery('(min-width: 768px)');

  const totalTabs   = Math.max(1, Math.ceil(cameras.length / CAMERAS_PER_PAGE));
  const pageCameras = cameras.slice(currentTab * CAMERAS_PER_PAGE, (currentTab + 1) * CAMERAS_PER_PAGE);

  useEffect(() => {
    localStorage.setItem('stream-mode', mode);
  }, [mode]);

  useEffect(() => {
    localStorage.setItem(PAUSED_KEY, JSON.stringify([...paused]));
  }, [paused]);

  useEffect(() => {
    fetchCameras();
    if (isAdmin || isTauri) checkFfmpeg();
  }, [isAdmin]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setFocusedId(null);
        setGridFullscreen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setFocusedId(null);
        setGridFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const fetchCameras = async () => {
    try {
      const res  = await apiFetch('/api/cameras');
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
      setCameras(Array.isArray(data) ? data : []);
      setLoadError('');
    } catch (err) {
      setLoadError(`Could not load cameras: ${err.message}`);
    }
  };

  const checkFfmpeg = async () => {
    try {
      const invoke = await tauriInvokePromise;
      if (invoke) {
        setFfmpegAvailable(await invoke('check_ffmpeg'));
      } else {
        const res  = await apiFetch('/api/check-ffmpeg');
        const data = await res.json();
        setFfmpegAvailable(!!data.available);
      }
    } catch {
      setFfmpegAvailable(false);
    }
  };

  const setTile = (id, value) => setTiles((prev) => ({ ...prev, [id]: value }));

  const startStream = useCallback(async (camera) => {
    if (startingRef.current.has(camera.id)) return;
    startingRef.current.add(camera.id);
    setTile(camera.id, { starting: true });
    try {
      const invoke = await tauriInvokePromise;
      let response;
      if (invoke) {
        if (!camera.rtspUrl) throw new Error('Only an admin can start cameras in the desktop app');
        response = await invoke('start_stream', { rtspUrl: camera.rtspUrl, wsPort: camera.wsPort });
        if (!response?.success && /already in use/.test(response?.message || '')) {
          response = { success: true, ws_url: `ws://127.0.0.1:${camera.wsPort}` };
        }
      } else {
        const res = await apiFetch('/api/start-stream', {
          method: 'POST',
          body: JSON.stringify({ wsPort: camera.wsPort }),
        });
        response = await res.json().catch(() => ({}));
        if (!res.ok && !response.message) response.message = `HTTP ${res.status}`;
      }
      if (!response?.success) throw new Error(response?.message || 'The stream did not start');

      const wsPath      = response.ws_url;
      const isPath      = !wsPath.startsWith('ws');
      const wsUrl       = isPath
        ? `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${wsPath}`
        : wsPath;
      const token       = localStorage.getItem('auth-token');
      const wsProtocols = isPath && token ? [token] : undefined;
      setTile(camera.id, { wsUrl, wsProtocols });
    } catch (err) {
      setTile(camera.id, { error: err.message || String(err) });
    } finally {
      startingRef.current.delete(camera.id);
    }
  }, []);

  useEffect(() => {
    if (mode !== 'jsmpeg') return;
    for (const camera of pageCameras) {
      const tile = tiles[camera.id];
      if (!paused.has(camera.id) && !tile) startStream(camera);
    }
  }, [mode, cameras, currentTab, paused, tiles, startStream]);

  const pauseCamera = async (camera) => {
    setPaused((prev) => new Set(prev).add(camera.id));
    setTiles(({ [camera.id]: _, ...rest }) => rest);
    const invoke = await tauriInvokePromise;
    if (invoke) {
      try { await invoke('stop_stream', { wsPort: camera.wsPort }); } catch {}
    }
  };

  const playCamera = (camera) => {
    setPaused((prev) => {
      const next = new Set(prev);
      next.delete(camera.id);
      return next;
    });
    setTiles(({ [camera.id]: _, ...rest }) => rest);
  };

  const pauseAllOnPage = () => pageCameras.filter((c) => !paused.has(c.id)).forEach(pauseCamera);
  const playAllOnPage  = () => pageCameras.filter((c) => paused.has(c.id)).forEach(playCamera);

  const toggleFocus = (id) => {
    if (focusedId === id) {
      setFocusedId(null);
      exitFs();
      return;
    }
    setFocusedId(id);
    requestFs(tileRefs.current[id]);
  };

  const enterGridFullscreen = () => {
    setGridFullscreen(true);
    requestFs(rootRef.current);
  };

  const leaveGridFullscreen = () => {
    setGridFullscreen(false);
    exitFs();
  };

  const anyPlaying = pageCameras.some((c) => !paused.has(c.id));
  const cols       = isWide ? getGridCols(pageCameras.length) : 1;

  return (
    <div ref={rootRef} className="flex-1 flex flex-col bg-gray-50 min-h-0">
      {!gridFullscreen && (
        <div className="bg-white border-b border-gray-200 px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="text-lg sm:text-2xl font-bold text-gray-900 truncate">Cameras</h1>
              <p className="hidden sm:block text-sm text-gray-500 mt-0.5">Double-click a camera to enlarge it</p>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-1 border border-gray-200">
                <button
                  onClick={() => setMode('jsmpeg')}
                  title="Standard: works on every network"
                  className={`flex items-center gap-1 px-2 py-1.5 rounded-md text-xs font-medium transition-all ${
                    mode === 'jsmpeg' ? 'bg-white text-gray-900 shadow-sm border border-gray-200' : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  <MonitorPlay className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Standard</span>
                </button>
                <button
                  onClick={() => setMode('webrtc')}
                  title="Low latency: sharper and faster, needs a direct connection"
                  className={`flex items-center gap-1 px-2 py-1.5 rounded-md text-xs font-medium transition-all ${
                    mode === 'webrtc' ? 'bg-white text-gray-900 shadow-sm border border-gray-200' : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Low latency</span>
                </button>
              </div>

              {(isAdmin || isTauri) && mode === 'jsmpeg' && ffmpegAvailable !== null && (
                <div
                  title={ffmpegAvailable ? 'Video converter ready' : 'Video converter (FFmpeg) not found on the server'}
                  className={`flex items-center gap-1 px-2 py-1.5 rounded-lg border text-xs font-medium ${
                    ffmpegAvailable ? 'bg-green-50 border-green-200 text-green-700' : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  {ffmpegAvailable ? <CheckCircle className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                  <span className="hidden lg:inline">{ffmpegAvailable ? 'FFmpeg ready' : 'FFmpeg missing'}</span>
                </div>
              )}

              {cameras.length > 0 && (
                <button
                  onClick={anyPlaying ? pauseAllOnPage : playAllOnPage}
                  title={anyPlaying ? 'Pause all on this page' : 'Play all on this page'}
                  className="p-1.5 bg-gray-700 text-white rounded-lg hover:bg-gray-800 transition-colors"
                >
                  {anyPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
              )}

              <button
                onClick={enterGridFullscreen}
                title="Fullscreen"
                className="p-1.5 bg-gray-700 text-white rounded-lg hover:bg-gray-800 transition-colors"
              >
                <Maximize className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {totalTabs > 1 && (
            <div className="flex gap-2 mt-3 overflow-x-auto">
              {Array.from({ length: totalTabs }, (_, i) => (
                <button
                  key={i}
                  onClick={() => setCurrentTab(i)}
                  className={`px-4 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap transition-all ${
                    currentTab === i ? 'bg-blue-500 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-100 border border-gray-200'
                  }`}
                >
                  Page {i + 1}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {gridFullscreen && (
        <button
          onClick={leaveGridFullscreen}
          className="absolute top-4 right-4 z-40 flex items-center gap-2 px-4 py-2 bg-gray-900/80 backdrop-blur-sm text-white rounded-lg hover:bg-gray-900 transition-colors font-medium shadow-lg"
        >
          <Minimize className="w-4 h-4" />
          <span>Exit fullscreen</span>
        </button>
      )}

      <div className={`flex-1 flex flex-col min-h-0 ${isWide ? 'overflow-hidden' : 'overflow-y-auto'} ${gridFullscreen ? 'p-0 bg-black' : 'p-3 md:p-6'}`}>
        {loadError ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <AlertTriangle className="w-6 h-6 text-red-500 mx-auto mb-2" />
              <p className="text-sm text-red-600 font-medium">{loadError}</p>
              <button onClick={fetchCameras} className="mt-2 text-sm text-blue-600 hover:underline">Try again</button>
            </div>
          </div>
        ) : cameras.length === 0 ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <p className="text-gray-400 text-sm font-medium">No cameras configured</p>
              <p className="text-gray-400 text-xs mt-1">An admin can add cameras in Settings</p>
            </div>
          </div>
        ) : (
          <div
            className={`grid ${isWide ? 'flex-1 min-h-0 overflow-hidden' : ''} ${gridFullscreen ? 'gap-0' : 'gap-3'}`}
            style={{
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              gridAutoRows:        isWide ? '1fr' : 'auto',
            }}
          >
            {pageCameras.map((camera) => {
              const tile      = tiles[camera.id] || {};
              const isPaused  = paused.has(camera.id);
              const isFocused = focusedId === camera.id;
              return (
                <div
                  key={camera.id}
                  ref={(el) => { tileRefs.current[camera.id] = el; }}
                  className={`bg-white border border-gray-200 overflow-hidden shadow-sm flex flex-col min-h-0 min-w-0 ${
                    isFocused ? 'fixed inset-0 z-50 rounded-none' : 'rounded-xl'
                  }`}
                >
                  <div className="flex items-center gap-1 px-2 py-1 border-b border-gray-200 flex-shrink-0 min-w-0">
                    <h3 className="font-medium text-gray-900 text-xs truncate flex-1 min-w-0">{camera.name}</h3>
                    {tile.error && (
                      <span title={tile.error} className="flex-shrink-0">
                        <AlertTriangle className="w-3.5 h-3.5 text-red-500" />
                      </span>
                    )}
                    <div className="flex items-center gap-0.5 flex-shrink-0">
                      {isPaused ? (
                        <button onClick={() => playCamera(camera)} className="p-1 text-green-600 hover:bg-green-50 rounded transition-colors" title="Play">
                          <Play className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button onClick={() => pauseCamera(camera)} className="p-1 text-gray-600 hover:bg-gray-100 rounded transition-colors" title="Pause (only on this screen)">
                          <Pause className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        onClick={() => toggleFocus(camera.id)}
                        className="p-1 text-gray-600 hover:bg-gray-100 rounded transition-colors"
                        title={isFocused ? 'Back to grid' : 'Enlarge'}
                      >
                        {isFocused ? <Shrink className="w-3.5 h-3.5" /> : <Expand className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                  <div
                    className={`bg-gray-900 relative overflow-hidden ${isWide || isFocused ? 'flex-1 min-h-0' : 'aspect-video'}`}
                    onDoubleClick={() => toggleFocus(camera.id)}
                  >
                    {!isPaused && mode === 'webrtc' && (
                      <WebRTCPlayer streamName={`cam_${camera.id}`} active />
                    )}
                    {!isPaused && mode === 'jsmpeg' && tile.wsUrl && (
                      <RTSPPlayer
                        wsUrl={tile.wsUrl}
                        protocols={tile.wsProtocols}
                        width={1920}
                        height={1080}
                        showStats={isAdmin}
                      />
                    )}
                    {!isPaused && mode === 'jsmpeg' && tile.error && (
                      <div className="absolute inset-0 flex items-center justify-center p-3">
                        <div className="text-center">
                          <AlertTriangle className="w-6 h-6 text-red-400 mx-auto mb-1.5" />
                          <p className="text-sm font-medium text-white">Cannot start this camera</p>
                          <p className="text-xs text-gray-300 mt-0.5 line-clamp-2">{tile.error}</p>
                          <button
                            onClick={() => playCamera(camera)}
                            className="mt-2 px-2.5 py-1 text-xs font-medium text-white bg-white/15 hover:bg-white/25 rounded-md transition-colors"
                          >
                            Try again
                          </button>
                        </div>
                      </div>
                    )}
                    {isPaused && (
                      <button onClick={() => playCamera(camera)} className="absolute inset-0 flex items-center justify-center group">
                        <div className="text-center px-3">
                          <Play className="w-6 h-6 text-gray-500 group-hover:text-white mx-auto mb-1 transition-colors" />
                          <p className="text-gray-400 text-xs font-medium">Paused</p>
                        </div>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default CameraDisplay;
