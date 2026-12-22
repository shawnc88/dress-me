import { useRouter } from 'next/router';
import { useState, useEffect, Component, ReactNode } from 'react';
import Head from 'next/head';
import dynamic from 'next/dynamic';
import { SuiteNotice } from '@/components/suite/SuiteInviteModal';
import { apiFetch } from '@/utils/api';

const MultiGuestLiveLayout = dynamic(
  () => import('@/components/suite/MultiGuestLiveLayout'),
  {
    ssr: false,
    loading: () => <SuiteNotice title="Connecting" />,
  }
);

/** Error boundary to catch LiveKit rendering crashes */
class SuiteErrorBoundary extends Component<{ children: ReactNode; onError: () => void }, { hasError: boolean; error?: string }> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error: error.message };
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

export default function SuitePage() {
  const router = useRouter();
  const { streamId, token: qToken, wsUrl: qWsUrl, room: qRoom, role: qRole } = router.query;

  const [token, setToken] = useState<string | null>(null);
  const [wsUrl, setWsUrl] = useState<string | null>(null);
  const [room, setRoom] = useState<string | null>(null);
  const [role, setRole] = useState<'host' | 'selected_guest' | 'audience'>('selected_guest');
  const [loading, setLoading] = useState(true);
  const [suiteEnded, setSuiteEnded] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const handleReconnect = async () => {
    if (!streamId) return;
    setLoading(true);
    try {
      const data = await apiFetch(`/api/streams/${streamId}/suite/join-token`, {
        method: 'POST',
      });
      if (!data.wsUrl || !data.wsUrl.startsWith('wss://')) {
        throw new Error("The camera room isn't available right now. Try again later.");
      }
      setToken(data.token);
      setWsUrl(data.wsUrl);
      setRoom(data.room);
      setRole(data.role);
      setReconnectAttempt(n => n + 1);
    } catch (err: any) {
      setJoinError(err.message || "Couldn't reconnect. Try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!streamId) return;

    // Step 1: Request camera/mic permissions BEFORE connecting to LiveKit
    async function requestPermissions(): Promise<boolean> {
      const incomingRole = (qRole as string) || 'selected_guest';
      if (incomingRole === 'audience') return true; // audience doesn't need cam/mic

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        // Immediately stop tracks — LiveKit will create its own
        stream.getTracks().forEach(t => t.stop());
        return true;
      } catch (err: any) {
        console.error('[Suite] Permission denied:', err);
        setPermissionError(
          err.name === 'NotAllowedError'
            ? 'Allow both for this app, then try again.'
            : err.name === 'NotFoundError'
              ? 'This device has no camera or microphone we can use.'
              : `The camera didn't start: ${err.message}`
        );
        setLoading(false);
        return false;
      }
    }

    async function init() {
      const hasPermission = await requestPermissions();
      if (!hasPermission) return;

      if (qToken && qWsUrl && qRoom) {
        const wsUrlStr = qWsUrl as string;
        if (!wsUrlStr || wsUrlStr === 'undefined' || !wsUrlStr.startsWith('wss://')) {
          setJoinError("The camera room isn't available right now. Try again later.");
          setLoading(false);
          return;
        }
        setToken(qToken as string);
        setWsUrl(wsUrlStr);
        setRoom(qRoom as string);
        setRole((qRole as any) || 'selected_guest');
        setLoading(false);
        return;
      }

      // No params in URL — fetch token from API
      try {
        const data = await apiFetch(`/api/streams/${streamId}/suite/join-token`, {
          method: 'POST',
        });
        if (!data.wsUrl || !data.wsUrl.startsWith('wss://')) {
          throw new Error("The camera room isn't available right now. Try again later.");
        }
        setToken(data.token);
        setWsUrl(data.wsUrl);
        setRoom(data.room);
        setRole(data.role);
      } catch (err: any) {
        setJoinError(/suite/i.test(err.message || '') ? "The camera room isn't open right now." : err.message || "You couldn't be added. Try again.");
      } finally {
        setLoading(false);
      }
    }

    init();
  }, [streamId, qToken, qWsUrl, qRoom, qRole, router, attempt]);

  const toShow = () => router.push(streamId ? `/stream/${streamId}` : '/');

  if (permissionError || joinError) {
    return (
      <SuiteNotice
        title={permissionError ? 'Camera and microphone needed' : "Couldn't join"}
        detail={permissionError || joinError || undefined}
        other={{ label: 'Back to the show', onClick: toShow }}
        action={{ label: 'Try again', onClick: () => { setPermissionError(null); setJoinError(null); setLoading(true); setAttempt((n) => n + 1); } }}
      />
    );
  }

  if (loading || !token || !wsUrl) return <SuiteNotice title="Connecting" />;

  // After a guest leaves
  if (suiteEnded && role !== 'host') {
    return (
      <>
        <Head><title>On camera - Be With Me</title></Head>
        <SuiteNotice title="You're off camera" detail="Thanks for joining in." action={{ label: 'Back to the show', onClick: toShow }} />
      </>
    );
  }

  return (
    <>
      <Head><title>On camera - Be With Me</title></Head>
      <SuiteErrorBoundary onError={toShow}>
        <MultiGuestLiveLayout
          key={reconnectAttempt}
          token={token}
          wsUrl={wsUrl}
          role={role}
          onLeave={() => {
            if (role !== 'host') {
              setSuiteEnded(true);
            } else {
              router.push(streamId ? `/stream/${streamId}` : '/');
            }
          }}
          onReconnect={handleReconnect}
          suiteId={room || ''}
          streamId={streamId as string}
        />
      </SuiteErrorBoundary>
    </>
  );
}
