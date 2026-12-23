import Head from 'next/head';
import { useRouter } from 'next/router';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { CATEGORIES, categoryById } from '@/lib/categories';
import { Check, ChevronLeft } from 'lucide-react';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { Face } from '@/components/ui/Face';
import { firstName, isHouseAccount } from '@/lib/shows';
import { authHeaders, fetchWithTimeout } from '@/utils/api';
import { track } from '@/lib/analytics';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/**
 * First-session activation: pick interests → follow a few creators → land in
 * a warm feed. The Following tab must never start empty (cold-start rule).
 */
export default function Onboarding() {
  const router = useRouter();
  const [step, setStep] = useState<'interests' | 'creators' | 'notifications'>('interests');
  const [picked, setPicked] = useState<string[]>([]);
  const [creators, setCreators] = useState<any[]>([]);
  const [followedIds, setFollowedIds] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [failed, setFailed] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { scroller.current?.scrollTo(0, 0); }, [step]);

  useEffect(() => {
    if (!localStorage.getItem('token')) router.replace('/auth/signup');
  }, [router]);

  async function loadCreators() {
    setLoading(true);
    setFailed(false);
    try { localStorage.setItem('bwm_interests', JSON.stringify(picked)); } catch {}
    try {
      const res = await fetchWithTimeout(`${API_URL}/api/creators/suggested?categories=${encodeURIComponent(picked.join(','))}`, { headers: authHeaders() });
      if (!res.ok) throw new Error('suggested');
      const data = await res.json();
      const list: any[] = data?.creators || [];
      // House channels go below real people.
      setCreators([...list].sort((a, b) => Number(isHouseAccount(a.user?.username)) - Number(isHouseAccount(b.user?.username))));
    } catch { setFailed(true); }
    setLoading(false);
    setStep('creators');
  }

  function toggleFollow(creatorId: string) {
    const token = localStorage.getItem('token');
    if (!token) { router.push('/auth/login'); return; }
    const next = !followedIds[creatorId];
    setFollowedIds(prev => ({ ...prev, [creatorId]: next }));
    fetch(`${API_URL}/api/feed/follow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ creatorId }),
    }).then((r) => { if (!r.ok) throw new Error('follow'); }).catch(() => setFollowedIds(prev => ({ ...prev, [creatorId]: !next })));
  }

  const followCount = Object.values(followedIds).filter(Boolean).length;
  const firstFollowedName =
    creators.find(c => followedIds[c.id])?.user?.displayName || 'someone you follow';

  // Ask for push AT the moment the value is obvious — right after following.
  // Native iOS: request + register now (the boot-time hook missed this fresh
  // signup since there was no token at launch). Web: permission is the gate.
  async function enableNotifications() {
    setEnabling(true);
    try {
      const { Capacitor } = await import('@capacitor/core');
      if (Capacitor.getPlatform() === 'ios') {
        const { PushNotifications } = await import('@capacitor/push-notifications');
        const perm = await PushNotifications.requestPermissions();
        if (perm.receive === 'granted') {
          const authToken = localStorage.getItem('token');
          await PushNotifications.addListener('registration', (t) => {
            fetch(`${API_URL}/api/push/register-device`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
              body: JSON.stringify({ platform: 'ios', pushToken: t.value, deviceName: 'iPhone' }),
            }).catch(() => {});
          });
          await PushNotifications.register();
        }
      } else if (typeof window !== 'undefined' && 'Notification' in window) {
        await Notification.requestPermission();
      }
    } catch {}
    setEnabling(false);
    track('onboarding_completed', { followed: followCount, notifications: true });
    router.replace('/');
  }

  function finishFollowing() {
    if (followCount > 0) { setStep('notifications'); return; }
    track('onboarding_completed', { followed: 0 });
    router.replace('/');
  }

  // Skip is always there, and always leaves.
  function skip() {
    if (step === 'creators') track('onboarding_completed', { followed: followCount });
    if (step === 'notifications') track('onboarding_completed', { followed: followCount, notifications: false });
    router.replace('/');
  }

  const TITLES = {
    interests: 'What do you like?',
    creators: 'People to follow',
    notifications: followCount === 1 ? `Know when ${firstName(firstFollowedName)} is live` : 'Know when they go live',
  };
  let footer: ReactNode;
  if (step === 'interests') {
    footer = (
      <button type="button" onClick={loadCreators} disabled={picked.length === 0 || loading} aria-busy={loading || undefined} className="q-btn q-btn-gold q-btn-lg w-full">
        {loading ? 'Loading' : picked.length ? 'Continue' : 'Pick one or more'}
      </button>
    );
  } else if (step === 'creators') {
    footer = (
      <button type="button" onClick={finishFollowing} className="q-btn q-btn-gold q-btn-lg w-full">
        {followCount > 0 ? 'Continue' : 'Go to the app'}
      </button>
    );
  } else {
    footer = (
      <button type="button" onClick={enableNotifications} disabled={enabling} aria-busy={enabling || undefined} className="q-btn q-btn-gold q-btn-lg w-full">
        {enabling ? 'Turning on' : 'Turn on notifications'}
      </button>
    );
  }

  return (
    <>
      <Head><title>Welcome - Be With Me</title></Head>
      <div className="fixed inset-0 flex flex-col bg-ground text-primary" style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
        <header className="mx-auto flex h-[52px] w-full max-w-[630px] flex-none items-center justify-between px-1">
          {step === 'interests' ? <span /> : (
            <button type="button" onClick={() => setStep(step === 'creators' ? 'interests' : 'creators')} className="top-action" aria-label="Back">
              <ChevronLeft className="h-[26px] w-[26px]" strokeWidth={1.9} />
            </button>
          )}
          <button type="button" onClick={skip} className="min-h-[44px] px-3 text-chat font-semibold text-secondary transition-opacity duration-[90ms] active:opacity-60">Skip</button>
        </header>

        <main ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto max-w-[630px] px-4 pb-6 pt-2">
            <h1 className="t-h1">{TITLES[step]}</h1>

            {step === 'interests' && (
              <div role="group" aria-label="Interests" className="mt-3">
                {CATEGORIES.filter((c) => c.id !== 'general').map((c) => {
                  const on = picked.includes(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setPicked((p) => (on ? p.filter((x) => x !== c.id) : [...p, c.id]))}
                      className="flex min-h-[56px] w-full items-center justify-between gap-3 border-t border-hairline text-left transition-opacity duration-[90ms] first:border-t-0 active:opacity-60"
                    >
                      <span className={`t-h2 ${on ? 'text-primary' : 'text-secondary'}`}>{c.label}</span>
                      <span aria-hidden className={`flex h-7 w-7 flex-none items-center justify-center rounded-full ${on ? 'bg-gold-400 text-on-gold' : 'shadow-[inset_0_0_0_1.5px_var(--text-tertiary)]'}`}>
                        {on && <Check className="h-4 w-4" strokeWidth={3} />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {step === 'creators' && (
              failed ? (
                <EmptyLine title="Can't load people." detail="Check your connection and try again." action={{ label: loading ? 'Loading' : 'Try again', onClick: loadCreators }} />
              ) : creators.length === 0 ? (
                <EmptyLine title="Nobody to suggest yet." detail="You can find people in Search." />
              ) : (
                <>
                  <p className="mt-2 text-chat text-secondary">You&apos;ll hear when they go live.</p>
                  <ul className="mt-3">
                    {creators.map((c) => {
                      const on = !!followedIds[c.id];
                      const what = categoryById(c.category)?.label;
                      return (
                        <li key={c.id} className="flex min-h-[72px] items-center gap-3 border-t border-hairline first:border-t-0">
                          <Face hueKey={c.user?.username} name={c.user?.displayName || '?'} src={c.user?.avatarUrl} size={52} />
                          <span className="min-w-0 flex-1">
                            <span className="t-name block truncate">{c.user?.displayName}</span>
                            <span className="block truncate text-body text-secondary">{what || `@${c.user?.username}`}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleFollow(c.id)}
                            aria-pressed={on}
                            aria-label={`Follow ${c.user?.displayName}`}
                            className={`q-btn flex-none ${on ? 'text-secondary' : 'q-btn-quiet'}`}
                          >
                            {on ? 'Following' : 'Follow'}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )
            )}

            {step === 'notifications' && (
              <>
                <p className="mt-2 max-w-[36ch] text-chat text-secondary">We&apos;ll tell you when someone you follow goes live, and before a show you asked about.</p>
                <div className="mt-6 flex -space-x-2">
                  {creators.filter((c) => followedIds[c.id]).slice(0, 6).map((c) => (
                    <span key={c.id} className="rounded-full border-2 border-[var(--bg-base)]"><Face hueKey={c.user?.username} name={c.user?.displayName || '?'} src={c.user?.avatarUrl} size={52} /></span>
                  ))}
                </div>
              </>
            )}
          </div>
        </main>

        <div className="mx-auto w-full max-w-[630px] flex-none px-4 pb-4 pt-3">{footer}</div>
      </div>
    </>
  );
}
