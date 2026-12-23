import { useRouter } from 'next/router';
import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import Head from 'next/head';
import dynamic from 'next/dynamic';
import type { OffCamera } from '@/components/suite/MultiGuestLiveLayout';
import { BirthDateSheet } from '@/components/age/BirthDateSheet';
import { SuiteNotice } from '@/components/suite/SuiteInviteModal';
import { ageStepFor, type AgeStep } from '@/lib/birthDate';
import { apiFetch } from '@/utils/api';

const GuestRoom = dynamic(() => import('@/components/suite/MultiGuestLiveLayout'), {
  ssr: false,
  loading: () => <SuiteNotice title="Connecting" />,
});

/** Error boundary to catch LiveKit rendering crashes */
class SuiteErrorBoundary extends Component<{ children: ReactNode; onError: () => void }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <SuiteNotice
          title="This couldn't open"
          detail="The camera or microphone may be turned off for this app."
          action={{ label: 'Back to the show', onClick: this.props.onError }}
        />
      );
    }
    return this.props.children;
  }
}

const OFF: Record<OffCamera, { title: string; detail: string }> = {
  left: { title: "You're off camera", detail: 'Thanks for joining in.' },
  removed: { title: "You're off camera", detail: 'Your turn on camera has ended. You can keep watching.' },
  over: { title: 'The show has ended', detail: 'Thanks for joining in.' },
  'no-host': { title: 'The host has gone', detail: 'Their connection dropped, so your turn on camera has ended.' },
  elsewhere: { title: 'You joined on another device', detail: 'You are still on camera there.' },
  'no-camera': { title: 'No camera or microphone', detail: 'Allow both for this app, and close other apps that use them. Then ask the host for a new invite.' },
  lost: { title: 'Connection lost', detail: 'Check your connection. Your place is kept for a minute.' },
};

interface Pass { token: string; wsUrl: string; host: { username: string; displayName: string } }

/** On camera in someone's show, after saying yes to their invite. */
export default function SuitePage() {
  const router = useRouter();
  const streamId = typeof router.query.streamId === 'string' ? router.query.streamId : null;
  const [pass, setPass] = useState<Pass | null>(null);
  const [problem, setProblem] = useState<{ title: string; detail: string } | null>(null);
  const [off, setOff] = useState<OffCamera | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [age, setAge] = useState<AgeStep | null>(null);
  const holding = useRef(false); // has a place that should be given back on the way out

  useEffect(() => {
    if (!streamId) return;
    let live = true;
    (async () => {
      // Ask for the camera first, so nobody is on the show before they said yes to it.
      try {
        const test = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        test.getTracks().forEach((t) => t.stop());
      } catch (err: any) {
        if (live) setProblem({
          title: 'Camera and microphone needed',
          detail: err?.name === 'NotFoundError' ? 'This device has no camera or microphone we can use.' : 'Allow both for this app, then try again.',
        });
        return;
      }
      if (!live) return;
      try {
        const [join, { stream }] = await Promise.all([
          apiFetch(`/api/streams/${streamId}/suite/join-token`, { method: 'POST' }),
          apiFetch(`/api/streams/${streamId}`),
        ]);
        if (!live) return;
        if (!join.token || !/^wss?:\/\//.test(join.wsUrl ?? '')) throw new Error('No pass');
        holding.current = true;
        setPass({ token: join.token, wsUrl: join.wsUrl, host: stream.creator.user });
      } catch (err: any) {
        if (!live) return;
        const step = ageStepFor(err?.code);
        setAge(step);
        setProblem({ title: "Couldn't join", detail: step === 'ask' ? 'We need your birth date before you go on camera. Tap Try again to add it.' : err?.statusCode ? err.message : 'Check your connection and try again.' });
      }
    })();
    return () => { live = false; };
  }, [streamId, attempt]);

  // Give the place back, however they leave this page. If the app is closed
  // instead, the server notices within a minute.
  const giveBack = useRef(() => {});
  giveBack.current = () => {
    if (!holding.current) return;
    holding.current = false;
    apiFetch(`/api/streams/${streamId}/suite/leave`, { method: 'POST' }).catch(() => {});
  };
  useEffect(() => () => giveBack.current(), []);

  function goOff(why: OffCamera) {
    if (why === 'elsewhere') holding.current = false; // the other device has it now
    if (why !== 'lost') giveBack.current();
    setPass(null);
    setOff(why);
  }
  const again = () => { setProblem(null); setOff(null); setPass(null); setAttempt((n) => n + 1); };
  const toShow = () => router.replace(streamId ? `/stream/${streamId}` : '/');
  const back = { label: 'Back to the show', onClick: toShow };

  return (
    <>
      <Head><title>On camera - Be With Me</title></Head>
      <BirthDateSheet step={age} doing="go on camera" onClose={() => setAge(null)} onDone={() => { setAge(null); again(); }} />
      {problem ? (
        <SuiteNotice {...problem} other={back} action={{ label: 'Try again', onClick: again }} />
      ) : off ? (
        <SuiteNotice {...OFF[off]} {...(off === 'lost' ? { other: back, action: { label: 'Reconnect', onClick: again } } : { action: back })} />
      ) : !pass || !streamId ? (
        <SuiteNotice title="Connecting" />
      ) : (
        <SuiteErrorBoundary onError={toShow}>
          <GuestRoom streamId={streamId} token={pass.token} wsUrl={pass.wsUrl} host={pass.host} onOff={goOff} />
        </SuiteErrorBoundary>
      )}
    </>
  );
}
