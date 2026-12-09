import { useEffect, useRef, useState, useCallback } from 'react';
import StreamOverlay, { LiveBadge } from './StreamOverlay';

export default function WebRTCPlayer({ streamName, active, onStop }) {
  const videoRef = useRef(null);
  const pcRef = useRef(null);
  const [status, setStatus] = useState('idle');
  const [attempt, setAttempt] = useState(0);
  const [lostAt, setLostAt] = useState(null);

  const stop = useCallback(() => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setStatus('idle');
    onStop?.();
  }, [onStop]);

  useEffect(() => {
    if (!active || !streamName) return;

    let cancelled = false;
    let retryTimer = null;

    const scheduleRetry = (ms) => {
      if (cancelled || retryTimer) return;
      retryTimer = setTimeout(() => setAttempt((a) => a + 1), ms);
    };
    const cancelRetry = () => {
      clearTimeout(retryTimer);
      retryTimer = null;
    };

    async function connect() {
      setStatus('connecting');
      try {
        await fetch(
          `/api/go2rtc/api/streams?name=${encodeURIComponent(streamName)}`,
          {
            method: 'PUT',
            headers: { 'x-session-token': localStorage.getItem('auth-token') || '' },
          }
        );

        if (cancelled) return;

        const pc = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
          bundlePolicy: 'max-bundle',
        });
        pcRef.current = pc;

        pc.ontrack = (e) => {
          if (cancelled) return;
          if (videoRef.current) videoRef.current.srcObject = e.streams[0];
        };

        pc.oniceconnectionstatechange = () => {
          if (cancelled) return;
          const s = pc.iceConnectionState;
          if (s === 'connected' || s === 'completed') {
            cancelRetry();
            setStatus('connected');
          } else if (s === 'failed') {
            setStatus('disconnected');
            scheduleRetry(3000);
          } else if (s === 'disconnected') {
            setStatus('disconnected');
            scheduleRetry(10000);
          }
        };

        // Force H264 — matches camera codec, no re-encoding in go2rtc
        const videoTrx = pc.addTransceiver('video', { direction: 'recvonly' });
        const caps = RTCRtpReceiver.getCapabilities?.('video');
        if (caps) {
          const h264 = caps.codecs.filter(c => c.mimeType === 'video/H264');
          if (h264.length) videoTrx.setCodecPreferences(h264);
        }

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        if (cancelled) return;

        // Send offer immediately — go2rtc provides ICE candidates in its answer
        const res = await fetch(
          `/api/go2rtc/api/webrtc?src=${encodeURIComponent(streamName)}`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/sdp',
              'x-session-token': localStorage.getItem('auth-token') || '',
            },
            body: pc.localDescription.sdp,
          }
        );

        if (!res.ok) {
          const err = await res.text();
          throw new Error(`go2rtc ${res.status}: ${err}`);
        }

        const answer = await res.text();
        if (cancelled) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: answer });
      } catch (err) {
        if (!cancelled) {
          console.error('WebRTC:', err);
          setStatus('error');
          scheduleRetry(5000);
        }
      }
    }

    connect();

    return () => {
      cancelled = true;
      cancelRetry();
      if (pcRef.current) {
        pcRef.current.close();
        pcRef.current = null;
      }
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [active, streamName, attempt]);

  useEffect(() => {
    if (status === 'disconnected' || status === 'error') {
      setLostAt((t) => t || Date.now());
    } else if (status === 'connected') {
      setLostAt(null);
    }
  }, [status]);

  if (!active) return null;

  const overlayState = {
    connected:    'live',
    connecting:   lostAt ? 'reconnecting' : 'connecting',
    disconnected: 'reconnecting',
    error:        'reconnecting',
    idle:         'connecting',
  }[status] ?? 'connecting';

  return (
    <div className="absolute inset-0">
      {status === 'connected' && <LiveBadge live label="LIVE" />}
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className="absolute inset-0 w-full h-full object-contain"
      />
      <StreamOverlay state={overlayState} since={lostAt} />
    </div>
  );
}
