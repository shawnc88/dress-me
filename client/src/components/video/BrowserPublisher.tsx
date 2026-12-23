import { ReactNode, useCallback, useState, useEffect, useRef } from 'react';
import {
  LiveKitRoom,
  RoomAudioRenderer,
  useAudioPlayback,
  useLocalParticipant,
  useConnectionState,
  useRoomContext,
} from '@livekit/components-react';
import {
  Track,
  ConnectionState as LKConnectionState,
  DisconnectReason,
  RoomEvent,
  createLocalAudioTrack,
  createLocalTracks,
  createLocalVideoTrack,
  type LocalTrack,
} from 'livekit-client';
import '@livekit/components-styles';
import { cameraTrouble, dropWatch, tellServer, tries, type CameraWord, type Drop } from '@/lib/cameraDrop';
import { micSilence } from '@/lib/micSilence';
import { OnCameraTiles, personFrom, useOthersOnCamera } from '@/components/suite/OnCamera';

// ─── Types ───────────────────────────────────────────────────────

interface BrowserPublisherProps {
  token: string;
  wsUrl: string;
  /** The host ended the show, or the connection closed before it got going. */
  onDisconnect: () => void;
  /** A new pass to the same show, for a host whose connection was lost. */
  freshToken: () => Promise<string>;
  /** What the camera is doing, and whether the host has been told of a drop. Rejects when the server did not hear. */
  onCamera: (word: CameraWord, told: boolean) => Promise<unknown>;
  onTracksReady: () => void;
  onError?: (message: string) => void;
  /** Which camera to start with: the one picked while setting up. */
  facing?: 'user' | 'environment';
  /** Draws the screen. This component only runs the camera and the connection. */
  children: (publisher: Publisher) => ReactNode;
}

/** Everything the host's screen needs from the broadcast. */
export interface Publisher {
  /** The camera picture, or words when there is none. Hand it to <Stage media>. */
  picture: ReactNode;
  /** The words only, when the camera is off or not up yet. */
  pictureNote: string | null;
  connection: 'connected' | 'connecting' | 'reconnecting' | 'disconnected';
  /** Seconds since the connection dropped; 0 while connected. */
  lostSeconds: number;
  /** Something is wrong with the camera, mic or connection, in plain words. */
  warning: string;
  dismissWarning: () => void;
  micReady: boolean;
  micOff: boolean;
  toggleMic: () => void;
  cameraReady: boolean;
  cameraOff: boolean;
  toggleCamera: () => void;
  flipCamera: () => void;
  flipping: boolean;
  /** The picture stopped by itself, or null. A camera turned off on purpose is not a drop. */
  drop: Drop | null;
  /** Bring back the connection, the mic and the camera. */
  fixCamera: () => void;
  end: () => void;
  ending: boolean;
  /** People on camera with the host, in the order they came. */
  guests: { id: string; name: string }[];
}

const MIC = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const PICTURE = { width: 720, height: 1280, frameRate: 24 };

/** Louder than this counts as someone talking. */
const HEARD = 0.02;

// ─── useAudioMeter hook ──────────────────────────────────────────

function useAudioMeter(localParticipant: any, isConnected: boolean, audioPublished: boolean, micOff: boolean) {
  const micOffRef = useRef(micOff); micOffRef.current = micOff;
  /** On air with the mic on, and nothing at all has come from it for a while. */
  const [silent, setSilent] = useState(false);
  // The level is read ten times a second: it lives in a ref, and only the
  // crossing from silent to heard redraws the screen.
  const levelRef = useRef(0);
  const [heard, setHeard] = useState(false);
  const setLevel = (v: number) => { levelRef.current = v; setHeard(v > HEARD); };
  const ctxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const dataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (!isConnected || !audioPublished) {
      setLevel(0);
      return;
    }

    // iOS WKWebView: an AudioContext created outside a user gesture starts
    // (and can silently stay) 'suspended' — the analyser then reads flat
    // zeros forever. That's what made "we're not picking up your mic" fire
    // and stick for creators whose mic was actually live. resume() on
    // create, on statechange, and on any tap until it runs.
    const resumeCtx = () => {
      const ctx = ctxRef.current;
      if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
    };
    document.addEventListener('touchend', resumeCtx, true);
    document.addEventListener('click', resumeCtx, true);

    const trySetupAnalyser = () => {
      if (startedRef.current) return;
      const micPub = localParticipant.getTrackPublication(Track.Source.Microphone);
      const mediaTrack = micPub?.track?.mediaStreamTrack;
      if (!mediaTrack || mediaTrack.readyState !== 'live') return;
      startedRef.current = true;
      try {
        const ctx = new AudioContext();
        ctxRef.current = ctx;
        ctx.onstatechange = resumeCtx;
        resumeCtx();
        const source = ctx.createMediaStreamSource(new MediaStream([mediaTrack]));
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        sourceRef.current = source;
        analyserRef.current = analyser;
        dataRef.current = new Uint8Array(analyser.frequencyBinCount);
      } catch (err) {
        console.error('[BeWithMe] AudioMeter: failed to create analyser', err);
      }
    };

    // One 100ms loop does everything: (re)try analyser setup, read the
    // analyser RMS, and blend in LiveKit's WebRTC-native audioLevel — so
    // the meter stays truthful even where WebAudio never wakes up.
    const isSilent = micSilence();
    const fine = new Float32Array(256);
    const meterTimer = setInterval(() => {
      trySetupAnalyser();
      let rms = 0;
      const analyser = analyserRef.current;
      const data = dataRef.current;
      if (analyser && data && ctxRef.current?.state === 'running') {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const normalized = (data[i] - 128) / 128;
          sum += normalized * normalized;
        }
        rms = Math.sqrt(sum / data.length);
      }
      // Measured on the track that is really going out, and only while it can be.
      const out = localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack;
      const measured = analyser && ctxRef.current?.state === 'running' && !micOffRef.current && !document.hidden
        && sourceRef.current?.mediaStream.getAudioTracks()[0] === out;
      let exact = null as number | null;
      if (measured) {
        analyser.getFloatTimeDomainData(fine);
        exact = Math.sqrt(fine.reduce((a, x) => a + x * x, 0) / fine.length);
      }
      setSilent(isSilent(exact, Date.now()));
      const lkLevel = typeof localParticipant?.audioLevel === 'number' ? localParticipant.audioLevel : 0;
      setLevel(Math.max(rms, lkLevel));
    }, 100);

    return () => {
      setSilent(false);
      clearInterval(meterTimer);
      document.removeEventListener('touchend', resumeCtx, true);
      document.removeEventListener('click', resumeCtx, true);
      try {
        sourceRef.current?.disconnect();
        analyserRef.current?.disconnect();
        ctxRef.current?.close();
      } catch {}
      ctxRef.current = null;
      sourceRef.current = null;
      analyserRef.current = null;
      dataRef.current = null;
      startedRef.current = false;
    };
  }, [isConnected, audioPublished, localParticipant]);

  return { levelRef, heard, silent };
}

// ─── PublisherControls: camera, mic and connection for the host's screen ──

function PublisherControls({
  onEnd,
  onTracksPublished,
  onStarted,
  freshToken,
  onCamera,
  wsUrl,
  facing,
  connectionError,
  children,
}: {
  onEnd: () => void;
  onTracksPublished: () => void;
  onStarted: () => void;
  freshToken: () => Promise<string>;
  onCamera: (word: CameraWord, told: boolean) => Promise<unknown>;
  wsUrl: string;
  facing: 'user' | 'environment';
  connectionError: string;
  children: (publisher: Publisher) => ReactNode;
}) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const connectionState = useConnectionState();
  const isConnected = connectionState === LKConnectionState.Connected;
  const videoRef = useRef<HTMLVideoElement>(null);
  const guests = useOthersOnCamera();
  const { canPlayAudio, startAudio } = useAudioPlayback();
  // Some browsers keep other people's sound off until a tap: any tap will do.
  useEffect(() => {
    if (canPlayAudio) return;
    const start = () => { startAudio().catch(() => {}); };
    document.addEventListener('click', start, true);
    return () => document.removeEventListener('click', start, true);
  }, [canPlayAudio, startAudio]);

  const [videoMuted, setVideoMuted] = useState(false);
  const [audioMuted, setAudioMuted] = useState(false);
  const [micWarning, setMicWarning] = useState('');
  const [audioPublished, setAudioPublished] = useState(false);
  const [videoPublished, setVideoPublished] = useState(false);
  const [ending, setEnding] = useState(false);
  const [cameraMode, setCameraMode] = useState<'user' | 'environment'>(facing);
  const [switching, setSwitching] = useState(false);

  const publishedRef = useRef(false);
  const tracksNotifiedRef = useRef(false);

  const { levelRef: audioLevelRef, heard, silent } = useAudioMeter(localParticipant, isConnected, audioPublished, audioMuted);
  const [silentSeen, setSilentSeen] = useState(false); // closed by the host, until the mic comes back
  useEffect(() => { if (!silent) setSilentSeen(false); }, [silent]);

  // The warning clears itself the moment the meter hears anything — it must
  // never sit on screen while the creator is audibly talking.
  useEffect(() => {
    if (micWarning && heard) setMicWarning('');
  }, [heard, micWarning]);

  // How long the room has been away from Connected. After 8s the
  // host's screen offers to end the show — a creator must
  // NEVER be trapped watching a spinner with no way out.
  const [connLostSecs, setConnLostSecs] = useState(0);
  useEffect(() => {
    if (isConnected) { setConnLostSecs(0); return; }
    const started = Date.now();
    const t = setInterval(() => setConnLostSecs(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, [isConnected]);

  const attempts = useRef(tries()).current; // at bringing a stopped camera back
  const endLive = useCallback(async () => {
    setEnding(true);
    attempts.stop();
    // Properly release all tracks (stop device hardware)
    try {
      const videoPub = localParticipant.getTrackPublication(Track.Source.Camera);
      const audioPub = localParticipant.getTrackPublication(Track.Source.Microphone);
      if (videoPub?.track) { await localParticipant.unpublishTrack(videoPub.track); videoPub.track.stop(); }
      if (audioPub?.track) { await localParticipant.unpublishTrack(audioPub.track); audioPub.track.stop(); }
    } catch {}
    onEnd();
  }, [localParticipant, onEnd, attempts]);

  // EXPLICIT track publishing — this is the ONLY place tracks get created
  // LiveKitRoom has audio={false} video={false} so nothing auto-publishes
  useEffect(() => {
    if (!isConnected || publishedRef.current) return;
    publishedRef.current = true;

    async function publishAllTracks() {
      // debug removed

      try {
        // Create both tracks together
        const tracks = await createLocalTracks({
          audio: MIC,
          video: {
            facingMode: facing,
            resolution: PICTURE,
          },
        });

        for (const track of tracks) {
          await localParticipant.publishTrack(track);
          // Log detailed track state after publish
          const mst = track.mediaStreamTrack;
          console.log(`[BeWithMe] Published ${track.kind} track:`, {
            source: track.source,
            enabled: mst.enabled,
            muted: mst.muted,
            readyState: mst.readyState,
            label: mst.label,
          });
        }

        const hasAudio = tracks.some(t => t.kind === 'audio');
        const hasVideo = tracks.some(t => t.kind === 'video');

        setAudioPublished(hasAudio);
        setVideoPublished(hasVideo);
        if (hasVideo) onStarted();

        console.log(`[BeWithMe] All tracks published: audio=${hasAudio}, video=${hasVideo}`);

      } catch (err: any) {
        console.error('[BeWithMe] Track publish failed:', err);
        setMicWarning('Your camera or mic didn’t start, so nobody can see or hear you. Allow both in Settings, then open the app again.');
      }
    }

    publishAllTracks();
  }, [isConnected, localParticipant]); // eslint-disable-line react-hooks/exhaustive-deps

  // Notify parent when BOTH tracks published AND real audio input detected
  useEffect(() => {
    if (!audioPublished || !videoPublished || tracksNotifiedRef.current) return;

    // Gate: wait for audio meter to show real input (level > 0.02)
    // If no input after 6s, proceed anyway (user may be silent initially)
    const gateStart = Date.now();
    const gateCheck = setInterval(() => {
      const elapsedMs = Date.now() - gateStart;
      const currentLevel = audioLevelRef.current; // read from ref, not stale closure
      const meetsThreshold = currentLevel > 0.02;
      const timedOut = elapsedMs > 6000;

      if ((meetsThreshold || timedOut) && !tracksNotifiedRef.current) {
        tracksNotifiedRef.current = true;
        clearInterval(gateCheck);
        // Went live without ever hearing the mic — warn the creator LOUDLY
        // instead of letting them stream silence for an hour.
        if (timedOut && !meetsThreshold) {
          setMicWarning('We can’t hear your mic. Say something to test it. If this stays here, check that the mic is allowed, or unplug your headphones.');
        }
        console.log(`[BeWithMe] Audio gate passed: level=${currentLevel.toFixed(3)}, timedOut=${timedOut}, elapsed=${elapsedMs}ms`);
        // 1s propagation delay
        setTimeout(() => {
          // debug removed
          onTracksPublished();
        }, 1000);
      }
    }, 300);

    return () => clearInterval(gateCheck);
  }, [audioPublished, videoPublished, onTracksPublished, audioLevelRef]); // the level itself is NOT a dep

  // ── The camera or the connection stopped by itself ──
  const [drop, setDrop] = useState<Drop | null>(null);
  const [turn, setTurn] = useState(0); // a new camera track: draw that one
  const now = useRef({ off: videoMuted, micOff: audioMuted, busy: switching || ending, facing: cameraMode });
  now.current = { off: videoMuted, micOff: audioMuted, busy: switching || ending, facing: cameraMode };
  const watch = useRef(dropWatch()).current;

  const sending = useCallback(() => {
    const track = localParticipant.getTrackPublication(Track.Source.Camera)?.track;
    const raw = track?.mediaStreamTrack;
    return !!track && !track.isMuted && raw?.readyState === 'live' && !raw.muted;
  }, [localParticipant]);

  const fix = useCallback(async (byHand: boolean) => {
    if (attempts.busy() || now.current.busy) return;
    const settle = (note: string) => {
      const connected = room.state === LKConnectionState.Connected;
      watch.tried(Date.now(), connected);
      setDrop((d) => d && { ...d, fixing: false, note });
    };
    const attempt = attempts.begin(() => settle(cameraTrouble(null, room.state === LKConnectionState.Connected)));
    /** Puts a new track in the old one's place, unless a newer try has taken over. */
    const replace = async (source: Track.Source, next: LocalTrack) => {
      if (!attempt.current()) { next.stop(); return false; }
      const old = localParticipant.getTrackPublication(source)?.track;
      if (old) await localParticipant.unpublishTrack(old);
      if (attempt.current()) await localParticipant.publishTrack(next).catch((err) => { next.stop(); throw err; });
      if (attempt.current()) return true;
      await localParticipant.unpublishTrack(next).catch(() => {});
      next.stop();
      return false;
    };
    watch.trying();
    setDrop((d) => d && { ...d, fixing: true, note: '' });
    let note = '';
    try {
      // Still trying by itself: a tap starts over, on the network the phone has now.
      if (byHand && room.state !== LKConnectionState.Connected) await room.disconnect();
      if (room.state === LKConnectionState.Disconnected) {
        const pass = await freshToken();
        if (!attempt.current()) return;
        await room.connect(wsUrl, pass);
      }
      if (!attempt.current()) return;
      const mic = localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
      if (!mic || mic.mediaStreamTrack.readyState !== 'live') {
        const next = await createLocalAudioTrack(MIC);
        if (now.current.micOff) await next.mute();
        if (!(await replace(Track.Source.Microphone, next))) return;
      }
      if (!now.current.off && !sending()) {
        const next = await createLocalVideoTrack({ facingMode: now.current.facing, resolution: PICTURE });
        if (!(await replace(Track.Source.Camera, next))) return;
        setTurn((n) => n + 1);
      }
    } catch (err: any) {
      if (!attempt.current()) return;
      console.error('[BeWithMe] Could not bring the camera back:', err);
      note = cameraTrouble(err, room.state === LKConnectionState.Connected);
    }
    attempt.done();
    settle(note);
  }, [room, wsUrl, freshToken, localParticipant, sending, watch, attempts]);
  useEffect(() => () => attempts.stop(), [attempts]);

  useEffect(() => {
    if (!videoPublished) return;
    const look = () => {
      const { off, busy } = now.current;
      const connected = room.state === LKConnectionState.Connected;
      const found = watch.look({ now: Date.now(), ok: busy || (connected && (off || sending())), visible: !document.hidden });
      setDrop((d) => {
        if (!found.since) return null;
        const kind = found.elsewhere ? 'elsewhere' as const : connected ? 'camera' as const : 'connection' as const;
        return d?.since === found.since && d.kind === kind ? d : { fixing: false, note: '', ...d, since: found.since, kind };
      });
      if (found.tryNow) fix(false);
    };
    const back = () => { if (!document.hidden) watch.back(Date.now()); };
    const gone = (reason?: DisconnectReason) => { if (reason === DisconnectReason.DUPLICATE_IDENTITY) watch.movedAway(); };
    const t = setInterval(look, 500);
    document.addEventListener('visibilitychange', back);
    window.addEventListener('online', back);
    room.on(RoomEvent.Disconnected, gone);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('online', back);
      room.off(RoomEvent.Disconnected, gone);
    };
  }, [videoPublished, room, sending, fix, watch]);

  const dropped = !!drop && drop.kind !== 'elsewhere';

  // The server ends a show with no picture, so it must know when that is on purpose.
  const word: CameraWord | null = !videoPublished || drop?.kind === 'elsewhere' ? null : videoMuted ? 'off' : dropped ? 'dropped' : 'on';
  useEffect(() => (word ? tellServer(word, dropped, onCamera) : undefined), [word, dropped, onCamera]);

  // Attach camera track to video element
  useEffect(() => {
    if (!videoRef.current || !isConnected || !videoPublished) return;

    const camPub = localParticipant.getTrackPublication(Track.Source.Camera);
    if (camPub?.track) {
      camPub.track.attach(videoRef.current);
      // debug removed
    }
    return () => {
      if (camPub?.track && videoRef.current) {
        camPub.track.detach(videoRef.current);
      }
    };
  }, [localParticipant, isConnected, videoPublished, videoMuted, cameraMode, turn]);

  // Camera flip
  async function switchCamera() {
    if (switching) return;
    setSwitching(true);
    try {
      const nextMode = cameraMode === 'user' ? 'environment' : 'user';
      console.log(`[BeWithMe] Switching camera to ${nextMode}`);

      const newTrack = await createLocalVideoTrack({
        facingMode: nextMode,
        resolution: PICTURE,
      });

      const currentVideoPub = localParticipant.getTrackPublication(Track.Source.Camera);
      if (currentVideoPub?.track) {
        await localParticipant.unpublishTrack(currentVideoPub.track);
        currentVideoPub.track.stop();
      }

      await localParticipant.publishTrack(newTrack);
      setCameraMode(nextMode);
      console.log(`[BeWithMe] Camera switched to ${nextMode}`);
    } catch (err: any) {
      console.error('[BeWithMe] Camera switch failed:', err);
    } finally {
      setSwitching(false);
    }
  }

  async function toggleVideo() {
    await localParticipant.setCameraEnabled(videoMuted);
    setVideoMuted(!videoMuted);
  }

  async function toggleAudio() {
    await localParticipant.setMicrophoneEnabled(audioMuted);
    setAudioMuted(!audioMuted);
  }

  const pictureNote = connectionState !== LKConnectionState.Connected && !videoPublished
    ? null
    : videoMuted ? 'Your camera is off' : !videoPublished ? 'Starting your camera' : null;

  const ownPicture = !videoMuted && videoPublished ? (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted
      aria-label="Your camera"
      className="h-full w-full object-cover"
      style={{ transform: cameraMode === 'user' ? 'scaleX(-1)' : 'none', objectPosition: guests.length ? '50% 30%' : undefined }}
    />
  ) : undefined;
  const me = { ...personFrom(localParticipant), id: 'me', host: true, micOff: audioMuted, camera: undefined };

  return (
    <>
      <RoomAudioRenderer />
      {children({
        // One tree with or without guests, so the preview never restarts.
        picture: ownPicture || guests.length ? <OnCameraTiles people={[me, ...guests]} me={{ id: 'me', picture: ownPicture }} /> : null,
        pictureNote,
        connection: isConnected ? 'connected'
          : connectionState === LKConnectionState.Connecting ? 'connecting'
            : connectionState === LKConnectionState.Reconnecting ? 'reconnecting' : 'disconnected',
        lostSeconds: connLostSecs,
        guests: guests.map(({ id, name }) => ({ id, name })),
        warning: micWarning || (silent && !silentSeen ? 'We can’t hear you. No sound is coming from your mic. Turn the mic off and on, or unplug your headphones.' : '') || (guests.length && !canPlayAudio ? 'Tap anywhere to hear your guests.' : '') || (isConnected ? '' : connectionError),
        dismissWarning: () => { setMicWarning(''); setSilentSeen(true); },
        micReady: audioPublished,
        micOff: audioMuted,
        toggleMic: toggleAudio,
        cameraReady: videoPublished,
        cameraOff: videoMuted,
        toggleCamera: toggleVideo,
        flipCamera: switchCamera,
        flipping: switching,
        drop,
        fixCamera: () => { fix(true); },
        end: endLive,
        ending,
      })}
    </>
  );
}

// ─── Main BrowserPublisher ───────────────────────────────────────

export function BrowserPublisher({ token, wsUrl, onDisconnect, onTracksReady, freshToken, onCamera, onError, facing = 'user', children }: BrowserPublisherProps) {
  const [tracksReady, setTracksReady] = useState(false);
  const [connectionError, setConnectionError] = useState('');
  // Once the camera has been on, a lost connection is a drop to come back from, not the end.
  const started = useRef(false);
  const onStarted = useCallback(() => { started.current = true; }, []);

  const handleTracksPublished = useCallback(() => {
    if (!tracksReady) {
      setTracksReady(true);
      // debug removed
      onTracksReady();
    }
  }, [tracksReady, onTracksReady]);

  const handleError = useCallback((error: Error) => {
    console.error('[BeWithMe] LiveKit error:', error);
    setConnectionError('Can’t reach the live server. Check your connection.');
    onError?.(`Streaming error: ${error.message}`);
  }, [onError]);

  return (
    <LiveKitRoom
      serverUrl={wsUrl}
      token={token}
      connect={true}
      video={false}
      audio={false}
      onDisconnected={() => { if (!started.current) onDisconnect(); }}
      onError={handleError}
    >
      <PublisherControls
        onEnd={onDisconnect}
        onTracksPublished={handleTracksPublished}
        onStarted={onStarted}
        freshToken={freshToken}
        onCamera={onCamera}
        wsUrl={wsUrl}
        facing={facing}
        connectionError={connectionError}
      >
        {children}
      </PublisherControls>
    </LiveKitRoom>
  );
}
