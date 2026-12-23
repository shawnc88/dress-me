import Head from 'next/head';
import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { LiveKitRoom, RoomAudioRenderer, useRoomContext } from '@livekit/components-react';
import { RoomEvent, Track } from 'livekit-client';
import { OnCameraTiles, useOthersOnCamera } from '@/components/suite/OnCamera';

// The picture every viewer gets. LiveKit's recorder opens this page at
// 1280x720 with ?url=&token=, films it, and sends it to Mux:
// docs.livekit.io, "Custom recording templates". The server checks the mark
// below before each show and uses LiveKit's own grid if this page is down.
//
// Viewers' phones show only the middle of the picture, so with guests everyone
// stays inside the centre 405x720. Nothing here may use class "error": the
// recorder takes that as a failed page.

/** Give up waiting for the first frame after this long, and film what there is. */
const FIRST_FRAME_MS = 5000;

function Picture() {
  const room = useRoomContext();
  const people = useOthersOnCamera();
  const started = useRef(false);

  useEffect(() => {
    const since = Date.now();
    const t = setInterval(() => {
      if (started.current || room.state !== 'connected') return;
      const pubs = Array.from(room.remoteParticipants.values()).flatMap((p) => Array.from(p.trackPublications.values())).filter((p) => p.isSubscribed);
      const picture = Array.from(document.querySelectorAll('video')).some((v) => v.videoWidth > 0 && v.readyState >= 2);
      const soundOnly = pubs.length > 0 && !pubs.some((p) => p.kind === Track.Kind.Video) && Date.now() - since > 1500;
      if (!picture && !soundOnly && !(pubs.length > 0 && Date.now() - since > FIRST_FRAME_MS)) return;
      started.current = true;
      clearInterval(t);
      console.log('START_RECORDING');
    }, 100);
    const over = () => console.log('END_RECORDING');
    room.on(RoomEvent.Disconnected, over);
    return () => { clearInterval(t); room.off(RoomEvent.Disconnected, over); };
  }, [room]);

  return (
    <div className={`absolute inset-y-0 ${people.length > 1 ? 'left-1/2 w-[405px] -translate-x-1/2' : 'inset-x-0'}`}>
      <OnCameraTiles people={people} broadcast />
    </div>
  );
}

/** A fault in drawing must not end the show: draw again. */
class DrawAgain extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  timer?: ReturnType<typeof setTimeout>;
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: Error) {
    console.error('[egress]', err);
    this.timer = setTimeout(() => this.setState({ failed: false }), 500);
  }
  componentWillUnmount() { clearTimeout(this.timer); }
  render() { return this.state.failed ? null : this.props.children; }
}

export default function EgressPage() {
  const [to, setTo] = useState<{ url: string; token: string } | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const url = q.get('url'), token = q.get('token');
    if (url && token) setTo({ url, token });
  }, []);
  return (
    <>
      <Head>
        <title>Be With Me</title>
        <meta name="robots" content="noindex" />
        <meta name="bwm-broadcast-layout" content="1" />
      </Head>
      <div className="fixed inset-0 overflow-hidden bg-ground">
        {to && (
          <LiveKitRoom serverUrl={to.url} token={to.token} connect audio={false} video={false}>
            <DrawAgain><Picture /></DrawAgain>
            <RoomAudioRenderer />
          </LiveKitRoom>
        )}
      </div>
    </>
  );
}
