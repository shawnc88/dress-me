import { useCallback, useEffect, useRef } from 'react';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export type PreviewProblem = 'denied' | 'missing' | 'busy';

/** True only once the thing was really seen or heard. */
export interface PreviewChecks {
  camera: boolean;
  mic: boolean;
  connection: 'checking' | 'ok' | 'slow';
}

interface DevicePreviewProps {
  facing: 'user' | 'environment';
  onReady: () => void;
  onProblem: (problem: PreviewProblem) => void;
  onChecks: (change: Partial<PreviewChecks>) => void;
}

/**
 * The camera before going live. Nothing here leaves the phone. Renders only the
 * <video>, so it can be handed straight to <Stage media>. To try again after a
 * problem, mount it again with a new key.
 */
export function DevicePreview({ facing, onReady, onProblem, onChecks }: DevicePreviewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cb = useRef({ onReady, onProblem, onChecks });
  cb.current = { onReady, onProblem, onChecks };

  // ── Mic: real input level. iOS WKWebView starts an AudioContext suspended
  // outside a gesture, so resume on create AND on any tap (a16d867). ──
  const listen = useCallback((stream: MediaStream): (() => void) => {
    if (stream.getAudioTracks().length === 0) return () => {};
    let ctx: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    const resume = () => { ctx?.resume().catch(() => {}); };
    const stop = () => {
      clearInterval(timer);
      document.removeEventListener('touchend', resume);
      document.removeEventListener('click', resume);
      ctx?.close().catch(() => {});
      ctx = null;
    };
    try {
      ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      resume();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      timer = setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128) / 128);
        if (peak > 0.02) { cb.current.onChecks({ mic: true }); stop(); } // heard once is enough
      }, 100);
      document.addEventListener('touchend', resume);
      document.addEventListener('click', resume);
    } catch {
      cb.current.onChecks({ mic: true }); // cannot measure here: don't hold it against the mic
    }
    return stop;
  }, []);

  useEffect(() => {
    let gone = false;
    let stopListening = () => {};
    (async () => {
      try {
        // Stop the previous camera and give the phone a moment to let go of it.
        streamRef.current?.getTracks().forEach((t) => t.stop());
        await new Promise((r) => setTimeout(r, 250));
        if (gone) return;
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: true,
        });
        if (gone) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
        const camera = stream.getVideoTracks()[0];
        cb.current.onChecks({ camera: !!camera && camera.readyState === 'live' });
        stopListening = listen(stream);
        cb.current.onReady();
      } catch (err: any) {
        if (gone) return;
        console.error('[BeWithMe] Camera preview failed:', err);
        const name = err?.name;
        cb.current.onProblem(
          name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'denied'
            : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'busy');
      }
    })();
    return () => {
      gone = true;
      stopListening();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [facing, listen]);

  // ── Connection: a timed round trip to the server ──
  useEffect(() => {
    let gone = false;
    const started = Date.now();
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    const say = (connection: PreviewChecks['connection']) => { if (!gone) cb.current.onChecks({ connection }); };
    fetch(`${API_URL}/health`, { signal: ctl.signal })
      .then((r) => say(r.ok && Date.now() - started < 2500 ? 'ok' : 'slow'))
      .catch(() => say('slow'))
      .finally(() => clearTimeout(t));
    return () => { gone = true; ctl.abort(); clearTimeout(t); };
  }, []);

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted
      aria-label="Your camera"
      style={{ transform: facing === 'user' ? 'scaleX(-1)' : 'none' }}
    />
  );
}
