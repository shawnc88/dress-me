import type { AppProps } from 'next/app';
import Head from 'next/head';
import { EXISTING_CANONICAL_PATHS } from '@/lib/seoPaths';
import React, { useEffect, useState } from 'react';
import Router, { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import { Inter, Bricolage_Grotesque } from 'next/font/google';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { BottomTabBar } from '@/components/layout/BottomTabBar';
import { useNativePush } from '@/hooks/useNativePush';
import { useFreshBuild } from '@/hooks/useFreshBuild';
import { usePauseWhenHidden } from '@/hooks/usePauseWhenHidden';
import type { PlusSource } from '@/lib/plus';
import { initNativePlugins } from '@/utils/native';
import { registerServiceWorker } from '@/utils/pwa';
import { SplashScreen } from '@capacitor/splash-screen';
import { useAuthStore } from '@/store/authStore';
import { captureFirstTouch } from '@/lib/analytics';
import { GiftReplayHost } from '@/components/spectacle/GiftReplayHost';
import { useBackNavigation } from '@/lib/back';
import { useStoredReminder } from '@/hooks/useReminder';
import { forgetReturn, useReturnAfterSignIn } from '@/lib/signIn';
import { ACCOUNT_CLOSED } from '@/lib/closedAccount';
import '@/styles/globals.css';

// App-wide overlays. None of them draws anything at first paint (a banner that
// drops in, a call that rings, a paywall that opens on a tap), so their code
// downloads right after the page is up instead of holding up every screen.
const GetStarted = dynamic(() => import('@/components/guide/GetStarted').then((m) => m.GetStarted), { ssr: false });
const GuidePointer = dynamic(() => import('@/components/guide/GuidePointer').then((m) => m.GuidePointer), { ssr: false });
const NotificationBanner = dynamic(() => import('@/components/ui/NotificationBanner').then((m) => m.NotificationBanner), { ssr: false });
const CallHost = dynamic(() => import('@/components/calls/CallHost').then((m) => m.CallHost), { ssr: false });
const PlusPaywallSheet = dynamic(() => import('@/components/plus/PlusPaywallSheet').then((m) => m.PlusPaywallSheet), { ssr: false });
const PlusDropMoment = dynamic(() => import('@/components/plus/PlusDropMoment').then((m) => m.PlusDropMoment), { ssr: false });
const BirthdayPrompt = dynamic(() => import('@/components/age/BirthdayPrompt').then((m) => m.BirthdayPrompt), { ssr: false });
const InstallPrompt = dynamic(() => import('@/components/ui/InstallPrompt').then((m) => m.InstallPrompt), { ssr: false });

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });
// The app's single display face. Variable, so one file covers the Plus
// wordmark (wdth 75 / wght 800 / opsz 96), section heads and the drop number.
const bricolage = Bricolage_Grotesque({
  subsets: ['latin'],
  axes: ['opsz', 'wdth'],
  // The stand-in face Next adds has no heavy weight, and it would be used for every
  // name this font has no letters for. Without it those fall to the phone's own font.
  adjustFontFallback: false,
  variable: '--font-display',
});

// The bottom tab bar lives HERE — once, above the page swap — so switching
// tabs never unmounts it (no flicker or jump). Route templates that are immersive/flow surfaces hide it.
const TAB_BAR_HIDDEN = new Set([
  '/auth/login',
  '/auth/signup',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/onboarding',
  '/closed',
  '/stream/[id]',
  '/suite/[streamId]',
  '/admin',
  '/admin/reports',
  '/admin/users',
  '/admin/effects',
  '/become-creator',
  '/founding',
  '/live-streaming-app-that-pays-creators',
  '/get-paid-to-go-live-with-few-followers',
  '/maren',
  '/feed',
  '/invite/[code]',
  '/messages/[id]',
  '/payment/success',
  '/payment/cancel',
  '/payment/id-check',
  // Wave 2 flow surfaces: the gift composer, the unwrap ceremony, the replay player
  '/gift/plus',
  '/claim/[code]',
  '/replay/[id]',
  '/dashboard/3d-test',
  '/404',
  '/500',
]);

export default function App(props: AppProps) {
  // The page LiveKit's recorder films: nothing of the app may be drawn over it.
  if (props.router.pathname === '/egress') {
    return <div className={`${inter.variable} font-sans`}><props.Component {...props.pageProps} /></div>;
  }
  return <WholeApp {...props} />;
}

function WholeApp({ Component, pageProps }: AppProps) {
  const router = useRouter();
  // Real APNs registration on native iOS (no-op on web / logged out)
  useNativePush();
  // Reload onto the newest deploy when one ships (the iOS app never restarts on its own)
  useFreshBuild();
  // Nothing keeps playing once the app is off screen
  usePauseWhenHidden();
  // One list of visited screens, so every back button has somewhere to go
  useBackNavigation();
  // Finish a "Remind me" that was tapped before signing in
  useStoredReminder();
  // Signed in from a room, a clip or a profile: go back there
  useReturnAfterSignIn();

  // ─── Plus paywall, mounted once above the page swap ───
  // Any surface anywhere opens it with openPlusPaywall(source) from lib/plus,
  // which dispatches `bwm:plus-paywall`. One sheet, one listener, so no lane
  // has to import another lane's component.
  const [plusPaywall, setPlusPaywall] = useState<{ open: boolean; source: PlusSource }>({
    open: false,
    source: 'manual',
  });

  useEffect(() => {
    function onPaywall(e: Event) {
      const source = ((e as CustomEvent).detail?.source as PlusSource) || 'manual';
      setPlusPaywall({ open: true, source });
    }
    window.addEventListener('bwm:plus-paywall', onPaywall);
    return () => window.removeEventListener('bwm:plus-paywall', onPaywall);
  }, []);
  // Their account is closed: signed out here, and told why.
  useEffect(() => {
    function onClosed() {
      forgetReturn();
      useAuthStore.getState().logout();
      if (Router.pathname !== '/closed') void Router.replace('/closed');
    }
    window.addEventListener(ACCOUNT_CLOSED, onClosed);
    return () => window.removeEventListener(ACCOUNT_CLOSED, onClosed);
  }, []);
  // Hydrate identity once for the whole app: seeds from the localStorage
  // snapshot for instant paint, then refreshes from /api/auth/me.
  useEffect(() => {
    useAuthStore.getState().hydrate();
    // First-touch UTM/referrer capture — one localStorage write, first hit only.
    captureFirstTouch();
  }, []);

  // PWA: register the passthrough service worker (web only — no-ops inside
  // the native Capacitor shell; see utils/pwa.ts for the kill-switch).
  useEffect(() => {
    registerServiceWorker();
  }, []);

  // Initialize Capacitor native plugins on mount
  useEffect(() => {
    initNativePlugins();
    // Failsafe: never let the native splash stay up forever, even if
    // initNativePlugins hangs. No-ops on web.
    const t = setTimeout(() => {
      SplashScreen.hide().catch(() => {});
    }, 5000);
    return () => clearTimeout(t);
  }, []);

  return (
    <>
      {EXISTING_CANONICAL_PATHS.includes(router.pathname) && (
        <Head>
          <link rel="canonical" href={'https://bewithme.live' + router.pathname} />
        </Head>
      )}
      <Head>
        {/* Viewport: disable zoom, enable safe areas, mobile-optimized */}
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover"
        />
      </Head>
      <div
        className={`${inter.variable} ${bricolage.variable} font-sans`}
        /* Legacy alias: anything still reading --font-playfair now gets the
           new display face instead of falling back to Georgia. */
        style={{ ['--font-playfair' as string]: 'var(--font-display)' } as React.CSSProperties}
      >
        <ErrorBoundary>
          {/* The drop-down. Before the page, so it is the first stop for the Tab key. */}
          <NotificationBanner />
          <Component {...pageProps} />
          {/* Plus — the paywall any surface can open, and the monthly drop
              moment (socket-driven, so it has to be mounted app-wide). */}
          <PlusPaywallSheet
            isOpen={plusPaywall.open}
            source={plusPaywall.source}
            onClose={() => setPlusPaywall((s) => ({ ...s, open: false }))}
          />
          <PlusDropMoment />
          {/* Person-to-person calls: rings on any screen, draws the call full screen. */}
          <CallHost />
          {!TAB_BAR_HIDDEN.has(router.pathname) && (
            <BottomTabBar />
          )}
          {/* PWA install nudge — only fires on Android/desktop Chrome (never
              iOS/Capacitor), never on Home, and stays off immersive surfaces. */}
          {router.pathname !== '/' && !TAB_BAR_HIDDEN.has(router.pathname) && <InstallPrompt />}
          {/* First-steps checklist and the arrow that walks people through each one. */}
          <GiftReplayHost />
          <GetStarted />
          <GuidePointer />
          {/* Asked once of people who joined before sign-up asked for it. */}
          <BirthdayPrompt />
        </ErrorBoundary>
      </div>
    </>
  );
}
