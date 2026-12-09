import { useEffect, useRef, useState } from 'react';
import StreamOverlay, { LiveBadge } from './StreamOverlay';

const NO_SIGNAL_AFTER_S = 10;

export default function RTSPPlayer({ wsUrl, protocols, width = 640, height = 480, showStats = false }) {
  const canvasRef     = useRef(null);
  const playerRef     = useRef(null);
  const frameCountRef = useRef(0);
  const [state, setState]           = useState('connecting');
  const [since, setSince]           = useState(null);
  const [error, setError]           = useState(null);
  const [frameCount, setFrameCount] = useState(0);
  const [fps, setFps]               = useState(0);
  const [attempt, setAttempt]       = useState(0);

  useEffect(() => {
    if (!wsUrl || !canvasRef.current) return;

    let cancelled     = false;
    let initTimer     = null;
    let lastFrames    = 0;
    let quietSeconds  = 0;
    let everLive      = false;

    frameCountRef.current = 0;
    setFrameCount(0);
    setFps(0);
    setError(null);
    setSince(null);
    setState('connecting');

    const enter = (next) => {
      setState((prev) => {
        if (prev !== next && (next === 'nosignal' || next === 'reconnecting')) setSince(Date.now());
        if (next === 'live') setSince(null);
        return next;
      });
    };

    const monitor = setInterval(() => {
      const frames = frameCountRef.current;
      const delta  = frames - lastFrames;
      lastFrames   = frames;
      setFps(delta);
      setFrameCount(frames);

      const player = playerRef.current;
      if (!player) return;
      const socketOpen = player.source?.socket?.readyState === 1;

      if (delta > 0) {
        quietSeconds = 0;
        everLive     = true;
        enter('live');
      } else if (!socketOpen) {
        enter(everLive ? 'reconnecting' : 'connecting');
      } else if (++quietSeconds >= NO_SIGNAL_AFTER_S) {
        enter('nosignal');
      }
    }, 1000);

    const initPlayer = () => {
      if (cancelled) return;
      if (typeof window.JSMpeg === 'undefined') {
        initTimer = setTimeout(initPlayer, 100);
        return;
      }
      try {
        playerRef.current = new window.JSMpeg.Player(wsUrl, {
          canvas:             canvasRef.current,
          protocols,
          autoplay:           true,
          audio:              false,
          video:              true,
          loop:               false,
          pauseWhenHidden:    false,
          disableGl:          false,
          disableWebAssembly: false,
          videoBufferSize:    512 * 1024,
          maxAudioLag:        0.25,
          onVideoDecode:      () => { frameCountRef.current++; },
        });
      } catch (err) {
        setError(err.message || 'Failed to create player');
        setState('error');
      }
    };

    initTimer = setTimeout(initPlayer, 300);

    return () => {
      cancelled = true;
      clearTimeout(initTimer);
      clearInterval(monitor);
      if (playerRef.current) {
        try { playerRef.current.destroy(); } catch {}
        playerRef.current = null;
      }
    };
  }, [wsUrl, attempt]);

  return (
    <div className="absolute inset-0">
      {state === 'live' && <LiveBadge live label="LIVE" />}
      {showStats && state === 'live' && (
        <div className="absolute top-1.5 right-1.5 z-10 flex items-center gap-2 bg-black/60 backdrop-blur-sm px-1.5 py-0.5 rounded text-[10px] text-white tabular-nums">
          <span>{fps} fps</span>
          <span>{frameCount.toLocaleString()} frames</span>
        </div>
      )}
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        className="absolute inset-0 w-full h-full object-contain"
      />
      <StreamOverlay state={state} since={since} message={error} onRetry={() => setAttempt((a) => a + 1)} />
    </div>
  );
}
