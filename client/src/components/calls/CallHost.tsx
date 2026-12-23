import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Phone, PhoneOff, SwitchCamera, Video, VideoOff } from 'lucide-react';
import type { Room } from 'livekit-client';
import { DockablePiece } from '@/components/touch';
import { connectSocket } from '@/utils/socket';
import { apiFetch } from '@/utils/api';
import { CallInfo, CallKind, CallPerson, clock, onStartCall, playHangup, startRing } from '@/lib/calls';

const TILE = { w: 104, h: 152 };

/**
 * The whole call experience, mounted once above every page: it listens for an
 * incoming ring, places outgoing calls, and draws the full-screen call.
 * Video is carried by LiveKit, loaded only when a call actually starts.
 */

type Phase = 'outgoing' | 'incoming' | 'connecting' | 'active';

interface Session extends CallInfo {
  phase: Phase;
}

const END_TEXT: Record<string, string> = {
  declined: 'Call declined',
  missed: 'No answer',
  canceled: 'Call canceled',
  ended: 'Call ended',
};

function Avatar({ person, size }: { person: CallPerson; size: number }) {
  return (
    <div
      className="rounded-full overflow-hidden bg-ink-800 ring-2 ring-gold-400/60 flex items-center justify-center flex-shrink-0"
      style={{ width: size, height: size }}
    >
      {person.avatarUrl ? (
        <img src={person.avatarUrl} alt="" className="w-full h-full object-cover" />
      ) : (
        <span className="font-bold text-white" style={{ fontSize: size * 0.4 }}>
          {(person.displayName || person.username).charAt(0).toUpperCase()}
        </span>
      )}
    </div>
  );
}

function RoundButton({
  label,
  onClick,
  tone = 'glass',
  active = false,
  large = false,
  children,
}: {
  label: string;
  onClick: () => void;
  tone?: 'glass' | 'end' | 'answer';
  active?: boolean;
  large?: boolean;
  children: React.ReactNode;
}) {
  const size = large ? 'w-[72px] h-[72px]' : 'w-14 h-14';
  const look =
    tone === 'end'
      ? 'bg-live text-white shadow-[0_8px_28px_-6px_rgba(255,48,64,0.7)]'
      : tone === 'answer'
        ? 'bg-emerald-500 text-white shadow-[0_8px_28px_-6px_rgba(16,185,129,0.7)]'
        : active
          ? 'bg-white text-ink-950'
          : 'bg-white/[0.14] text-white border border-white/15 backdrop-blur-xl';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      data-sound="none"
      className={`${size} ${look} rounded-full flex items-center justify-center active:scale-90 transition-transform duration-150 no-select`}
    >
      {children}
    </button>
  );
}

/** Live audio and video need WebRTC, which the Mac build of the app's built-in browser lacks. */
function canDoCalls() {
  return typeof window !== 'undefined'
    && typeof window.RTCPeerConnection !== 'undefined'
    && !!navigator.mediaDevices?.getUserMedia;
}

export function CallHost() {
  const [session, setSession] = useState<Session | null>(null);
  const [notice, setNotice] = useState('');
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(false);
  const [remoteCamOn, setRemoteCamOn] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [mirrored, setMirrored] = useState(true);

  const sessionRef = useRef<Session | null>(null);
  const roomRef = useRef<Room | null>(null);
  const stopRingRef = useRef<(() => void) | null>(null);
  const acceptedHereRef = useRef(false);
  /** Why no camera can be used in this call, in the server's words, or null. */
  const noCameraRef = useRef<string | null>(null);
  const facingRef = useRef<'user' | 'environment'>('user');
  const leftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const tileBounds = useRef<HTMLDivElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const audioSinkRef = useRef<HTMLDivElement>(null);

  const update = useCallback((next: Session | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const say = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(''), 3200);
  }, []);

  const stopRing = useCallback(() => {
    stopRingRef.current?.();
    stopRingRef.current = null;
  }, []);

  /** Drop the room, the camera and the screen. Does not tell the server. */
  const teardown = useCallback(() => {
    stopRing();
    if (leftTimerRef.current) { clearTimeout(leftTimerRef.current); leftTimerRef.current = null; }
    const room = roomRef.current;
    roomRef.current = null;
    if (room) room.disconnect().catch(() => {});
    if (audioSinkRef.current) audioSinkRef.current.innerHTML = '';
    acceptedHereRef.current = false;
    noCameraRef.current = null;
    facingRef.current = 'user';
    setMirrored(true);
    setMicOn(true);
    setCamOn(false);
    setRemoteCamOn(false);
    setSeconds(0);
    update(null);
  }, [stopRing, update]);

  /** Hang up from this side: tell the server, then close the screen. */
  const hangUp = useCallback((how: 'end' | 'decline' = 'end') => {
    const s = sessionRef.current;
    if (!s) return;
    // No id yet means the call is still being placed; the start handler ends it.
    if (s.id) apiFetch(`/api/calls/${s.id}/${how}`, { method: 'POST', keepalive: true }).catch(() => {});
    playHangup();
    teardown();
  }, [teardown]);

  const showLocalVideo = useCallback(async () => {
    const room = roomRef.current;
    const el = localVideoRef.current;
    if (!room || !el) return;
    const { Track } = await import('livekit-client');
    const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.videoTrack;
    if (track) track.attach(el);
  }, []);

  /** The tile loads on its own, so it may arrive after the camera is already on. */
  const setLocalVideo = useCallback((el: HTMLVideoElement | null) => {
    localVideoRef.current = el;
    if (el) showLocalVideo();
  }, [showLocalVideo]);

  /** Join the call's room and start sending the mic (and camera for video). */
  const joinRoom = useCallback(async (wsUrl: string, token: string, kind: CallKind) => {
    const { Room: LkRoom, RoomEvent, Track } = await import('livekit-client');
    const room = new LkRoom({ adaptiveStream: true, dynacast: true });
    roomRef.current = room;

    const otherIsHere = () => {
      if (leftTimerRef.current) { clearTimeout(leftTimerRef.current); leftTimerRef.current = null; }
      const s = sessionRef.current;
      if (s && s.phase !== 'active') {
        stopRing();
        update({ ...s, phase: 'active' });
      }
    };

    room
      .on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Video) {
          if (remoteVideoRef.current) track.attach(remoteVideoRef.current);
          setRemoteCamOn(!track.isMuted);
        } else if (audioSinkRef.current) {
          audioSinkRef.current.appendChild(track.attach());
        }
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        track.detach().forEach((el) => { if (el.tagName === 'AUDIO') el.remove(); });
        if (track.kind === Track.Kind.Video) setRemoteCamOn(false);
      })
      .on(RoomEvent.TrackMuted, (pub, who) => {
        if (who !== room.localParticipant && pub.kind === Track.Kind.Video) setRemoteCamOn(false);
      })
      .on(RoomEvent.TrackUnmuted, (pub, who) => {
        if (who !== room.localParticipant && pub.kind === Track.Kind.Video) setRemoteCamOn(true);
      })
      .on(RoomEvent.ParticipantConnected, otherIsHere)
      .on(RoomEvent.ParticipantDisconnected, () => {
        // A dropped signal often comes back; a real hang-up arrives as
        // call:ended first. Give it a few seconds, then end the call.
        if (leftTimerRef.current) clearTimeout(leftTimerRef.current);
        leftTimerRef.current = setTimeout(() => { if (roomRef.current === room) hangUp('end'); }, 8000);
      })
      .on(RoomEvent.LocalTrackPublished, () => { showLocalVideo(); })
      .on(RoomEvent.Disconnected, () => {
        if (roomRef.current === room && sessionRef.current) hangUp('end');
      });

    await room.connect(wsUrl, token);
    if (roomRef.current !== room) { room.disconnect().catch(() => {}); return; }
    room.startAudio().catch(() => {});
    if (room.remoteParticipants.size > 0) otherIsHere();
    // A blocked or missing mic or camera must not hang up the call: stay
    // connected (you can still hear and see them) and say what is off.
    const note = (what: string, err: unknown) => {
      const e = err as { name?: string; message?: string };
      const id = sessionRef.current?.id;
      if (id) {
        apiFetch(`/api/calls/${id}/note`, {
          method: 'POST',
          body: JSON.stringify({ what, why: `${e?.name || 'Error'}: ${e?.message || ''}`.slice(0, 300) }),
        }).catch(() => {});
      }
    };
    try {
      await room.localParticipant.setMicrophoneEnabled(true);
    } catch (err) {
      if (roomRef.current !== room) return;
      setMicOn(false);
      say("Your microphone is off, so they can't hear you. Allow it in Settings.");
      note('mic', err);
    }
    if (kind === 'video' && roomRef.current === room) {
      try {
        await room.localParticipant.setCameraEnabled(true, { facingMode: 'user' });
        setCamOn(true);
        showLocalVideo();
      } catch (err) {
        if (roomRef.current !== room) return;
        say("Your camera is off, so they can't see you. Allow it in Settings.");
        note('camera', err);
      }
    }
  }, [hangUp, say, showLocalVideo, stopRing, update]);

  const failed = useCallback((err: unknown) => {
    const name = (err as { name?: string })?.name || '';
    const message = (err as { message?: string })?.message || '';
    if (name === 'NotAllowedError' || /permission/i.test(message)) {
      say('Allow the camera and microphone to make calls.');
    } else {
      say(message && message.length < 90 ? message : "The call couldn't connect. Try again.");
    }
    const s = sessionRef.current;
    if (s?.id) {
      apiFetch(`/api/calls/${s.id}/end`, {
        method: 'POST',
        body: JSON.stringify({ why: `${name || 'Error'}: ${message}`.slice(0, 300) }),
      }).catch(() => {});
    }
    teardown();
  }, [say, teardown]);

  // Outgoing: any screen calls startCall(person, kind).
  useEffect(() => {
    return onStartCall(async ({ other, kind }) => {
      if (sessionRef.current) return;
      if (!canDoCalls()) {
        say("Calls don't work in this version of the app. Use your phone, or open bewithme.live in Safari or Chrome.");
        return;
      }
      // Hold the slot at once so a double tap can't place two calls.
      update({ id: '', kind, other, phase: 'outgoing' });
      try {
        const d = await apiFetch<{ call: CallInfo; token: string; wsUrl: string; noCamera?: string | null }>('/api/calls/start', {
          method: 'POST',
          body: JSON.stringify({ recipientId: other.id, kind }),
        });
        if (!sessionRef.current) {
          // Hung up while the request was in the air.
          apiFetch(`/api/calls/${d.call.id}/end`, { method: 'POST' }).catch(() => {});
          return;
        }
        update({ id: d.call.id, kind, other, phase: 'outgoing' });
        noCameraRef.current = d.noCamera ?? null;
        stopRingRef.current = startRing('outgoing');
        await joinRoom(d.wsUrl, d.token, kind);
      } catch (err) {
        failed(err);
      }
    });
  }, [failed, joinRoom, update]);

  const ring = useCallback((call: CallInfo) => {
    if (sessionRef.current) return;
    // A device that can't carry a call stays quiet, so answering here can't
    // cut off a call that is also ringing on the person's phone.
    if (!canDoCalls()) return;
    update({ ...call, phase: 'incoming' });
    stopRingRef.current = startRing('incoming');
  }, [update]);

  const answer = useCallback(async () => {
    const s = sessionRef.current;
    if (!s || s.phase !== 'incoming') return;
    stopRing();
    acceptedHereRef.current = true;
    update({ ...s, phase: 'connecting' });
    try {
      const d = await apiFetch<{ token: string; wsUrl: string; noCamera?: string | null }>(`/api/calls/${s.id}/accept`, { method: 'POST' });
      if (!sessionRef.current) return; // ended while this was in the air
      noCameraRef.current = d.noCamera ?? null;
      await joinRoom(d.wsUrl, d.token, s.kind);
    } catch (err) {
      failed(err);
    }
  }, [failed, joinRoom, stopRing, update]);

  // Incoming ring, the other side picking up, and either side ending it.
  useEffect(() => {
    let bound: ReturnType<typeof connectSocket> | null = null;
    let boundToken: string | null = null;

    const onIncoming = (p: { call: CallInfo }) => ring(p.call);
    const onAccepted = (p: { callId: string }) => {
      const s = sessionRef.current;
      if (!s || s.id !== p.callId) return;
      // Answered on another of my devices: stop ringing here.
      if (s.phase === 'incoming' && !acceptedHereRef.current) teardown();
    };
    const onEnded = (p: { callId: string; reason: string; message?: string }) => {
      const s = sessionRef.current;
      if (!s || s.id !== p.callId) return;
      say(p.message || (s.phase === 'incoming' ? 'Missed call' : END_TEXT[p.reason] || 'Call ended'));
      playHangup();
      teardown();
    };

    const onCamera = (p: { callId: string; noCamera: string }) => {
      if (sessionRef.current?.id === p.callId) noCameraRef.current = p.noCamera;
    };

    async function checkRinging() {
      if (sessionRef.current || !localStorage.getItem('token')) return;
      try {
        const d = await apiFetch<{ call: CallInfo | null }>('/api/calls/ringing');
        if (d.call) ring(d.call);
      } catch { /* offline: the socket will still ring */ }
    }

    function bind() {
      const token = localStorage.getItem('token');
      if (!token || token === boundToken) return;
      unbind();
      boundToken = token;
      bound = connectSocket(token);
      bound.on('call:incoming', onIncoming);
      bound.on('call:accepted', onAccepted);
      bound.on('call:ended', onEnded);
      bound.on('call:camera', onCamera);
      checkRinging();
    }
    function unbind() {
      bound?.off('call:incoming', onIncoming);
      bound?.off('call:accepted', onAccepted);
      bound?.off('call:ended', onEnded);
      bound?.off('call:camera', onCamera);
    }

    bind();
    // Someone who logs in after the app mounted still gets rung.
    const iv = setInterval(bind, 5000);
    // Opening the app from the "is calling you" push lands here.
    const onVisible = () => { if (document.visibilityState === 'visible') checkRinging(); };
    document.addEventListener('visibilitychange', onVisible);
    // Closing the tab mid-call hangs up for the other person too.
    const onLeave = () => {
      const s = sessionRef.current;
      if (s?.id) apiFetch(`/api/calls/${s.id}/end`, { method: 'POST', keepalive: true }).catch(() => {});
    };
    window.addEventListener('pagehide', onLeave);
    return () => {
      clearInterval(iv);
      unbind();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onLeave);
    };
  }, [ring, say, teardown]);

  // Call timer.
  const active = session?.phase === 'active';
  useEffect(() => {
    if (!active) return;
    setSeconds(0);
    const iv = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(iv);
  }, [active]);

  // The local preview element mounts after the camera is on.
  useEffect(() => { if (camOn) showLocalVideo(); }, [camOn, session?.phase, showLocalVideo]);

  async function toggleMic() {
    const room = roomRef.current;
    if (!room) return;
    const next = !micOn;
    setMicOn(next);
    await room.localParticipant.setMicrophoneEnabled(next).catch(() => setMicOn(!next));
  }

  async function toggleCam() {
    const room = roomRef.current;
    if (!room) return;
    const next = !camOn;
    if (next && noCameraRef.current) { say(noCameraRef.current); return; }
    try {
      await room.localParticipant.setCameraEnabled(next, { facingMode: facingRef.current });
      setCamOn(next);
    } catch {
      say('Allow the camera to turn video on.');
    }
  }

  async function flipCam() {
    const room = roomRef.current;
    if (!room || !camOn) return;
    const { Track } = await import('livekit-client');
    const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.videoTrack;
    if (!track) return;
    const next = facingRef.current === 'user' ? 'environment' : 'user';
    try {
      await track.restartTrack({ facingMode: next });
      facingRef.current = next;
      setMirrored(next === 'user');
    } catch { /* one camera only */ }
  }

  const s = session;
  const ringing = s && (s.phase === 'incoming' || s.phase === 'outgoing' || s.phase === 'connecting');
  const showRemoteVideo = !!s && s.phase === 'active' && remoteCamOn;
  const status = !s
    ? ''
    : s.phase === 'incoming'
      ? s.kind === 'video' ? 'Incoming video call' : 'Incoming voice call'
      : s.phase === 'outgoing'
        ? 'Ringing…'
        : s.phase === 'connecting'
          ? 'Connecting…'
          : clock(seconds);

  return (
    <>
      {/* Remote audio plays from here; kept mounted so it never cuts out. */}
      <div ref={audioSinkRef} className="hidden" aria-hidden />

      {s && (
        <div
          className="fixed inset-0 z-[1000] bg-ink-950 text-white flex flex-col overflow-hidden"
          role="dialog"
          aria-label={`Call with ${s.other.displayName}`}
        >
          {/* Full-bleed layer: their video once live, my camera while ringing. */}
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className={`absolute inset-0 w-full h-full object-cover ${showRemoteVideo ? '' : 'hidden'}`}
          />
          {!showRemoteVideo && s.other.avatarUrl && (
            <img
              src={s.other.avatarUrl}
              alt=""
              aria-hidden
              className="absolute inset-0 w-full h-full object-cover scale-125 blur-3xl opacity-45"
            />
          )}
          {!showRemoteVideo && (
            <div
              className="absolute inset-0"
              style={{ background: 'radial-gradient(120% 80% at 50% 20%, rgba(245,192,68,0.16), transparent 60%), linear-gradient(180deg, rgba(8,7,14,0.35), rgba(8,7,14,0.9))' }}
              aria-hidden
            />
          )}
          {showRemoteVideo && (
            <div className="absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-black/60 to-transparent" aria-hidden />
          )}
          {showRemoteVideo && (
            <div className="absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-black/70 to-transparent" aria-hidden />
          )}

          {/* My camera: small tile, dragged to any corner. It stays mounted for the whole call and is
              only hidden while the camera is off. The box keeps it off the notch and the controls. */}
          {s.phase !== 'incoming' && (
            <div
              ref={tileBounds}
              className="pointer-events-none absolute inset-x-1 z-20"
              style={{ top: 'env(safe-area-inset-top, 0px)', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 120px)' }}
            >
              <div className={camOn ? 'pointer-events-auto' : 'hidden'}>
                <DockablePiece id="call-camera" label="Your camera" size={TILE} bounds={tileBounds} nudge={{ tl: { x: 0, y: 56 } }}>
                  <div className="h-full w-full overflow-hidden rounded-2xl border border-white/20 bg-ink-900">
                    <video
                      ref={setLocalVideo}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover"
                      style={{ transform: mirrored ? 'scaleX(-1)' : undefined }}
                    />
                  </div>
                </DockablePiece>
              </div>
            </div>
          )}

          {/* Who and how long. */}
          {showRemoteVideo ? (
            // One line, ending before my camera's corner: a long name must not run under it.
            <div className="relative z-10 pl-5 pr-[132px] pt-4 safe-area-pt">
              <p className="truncate text-[17px] font-bold tracking-tight drop-shadow">{s.other.displayName}</p>
              <p className="text-[13px] text-white/80 tabular-nums drop-shadow">{status}</p>
            </div>
          ) : (
            <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-8 text-center">
              <div className="relative">
                {ringing && (
                  <>
                    <span className="absolute inset-0 rounded-full border border-gold-400/50 animate-ping" aria-hidden />
                    <span className="absolute -inset-4 rounded-full border border-gold-400/20 animate-pulse" aria-hidden />
                  </>
                )}
                <Avatar person={s.other} size={132} />
              </div>
              <p className="mt-7 font-display text-[28px] font-bold tracking-tight leading-tight">{s.other.displayName}</p>
              <p className="mt-1 text-sm text-white/55">@{s.other.username}</p>
              <p className="mt-4 text-[15px] font-semibold text-gold-400 tabular-nums">{status}</p>
            </div>
          )}

          {showRemoteVideo && <div className="flex-1" />}

          {/* Controls. */}
          <div className="relative z-10 px-6 pb-8 pt-4 safe-area-pb">
            {s.phase === 'incoming' ? (
              <div className="flex items-end justify-around max-w-xs mx-auto">
                <div className="flex flex-col items-center gap-2">
                  <RoundButton label="Decline" tone="end" large onClick={() => hangUp('decline')}>
                    <PhoneOff className="w-7 h-7" />
                  </RoundButton>
                  <span className="text-xs text-white/70">Decline</span>
                </div>
                <div className="flex flex-col items-center gap-2">
                  <RoundButton label="Answer" tone="answer" large onClick={answer}>
                    {s.kind === 'video' ? <Video className="w-7 h-7" /> : <Phone className="w-7 h-7" />}
                  </RoundButton>
                  <span className="text-xs text-white/70">Answer</span>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-center gap-4">
                <RoundButton label={micOn ? 'Mute' : 'Unmute'} active={!micOn} onClick={toggleMic}>
                  {micOn ? <Mic className="w-6 h-6" /> : <MicOff className="w-6 h-6" />}
                </RoundButton>
                <RoundButton label={camOn ? 'Turn camera off' : 'Turn camera on'} active={!camOn} onClick={toggleCam}>
                  {camOn ? <Video className="w-6 h-6" /> : <VideoOff className="w-6 h-6" />}
                </RoundButton>
                {camOn && (
                  <RoundButton label="Flip camera" onClick={flipCam}>
                    <SwitchCamera className="w-6 h-6" />
                  </RoundButton>
                )}
                <RoundButton label="End call" tone="end" large onClick={() => hangUp('end')}>
                  <PhoneOff className="w-7 h-7" />
                </RoundButton>
              </div>
            )}
          </div>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="fixed left-1/2 -translate-x-1/2 z-[1001] bottom-28 max-w-[86vw] rounded-full border border-white/15 bg-ink-950/95 px-4 py-2.5 text-[13px] font-semibold text-white text-center backdrop-blur-xl shadow-xl"
        >
          {notice}
        </div>
      )}
    </>
  );
}
