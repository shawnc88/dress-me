import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X } from 'lucide-react';
import { isNative } from '@/utils/platform';

/**
 * "Add Be With Me to your home screen" — PWA install prompt.
 *
 * Only ever appears where Chrome fires `beforeinstallprompt` (Android +
 * desktop Chrome/Edge). It can never appear on iOS: Safari/WKWebView do not
 * fire the event, and we additionally hard-suppress inside the native
 * Capacitor shell and when already running as an installed PWA.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const DISMISS_KEY = 'bwm_install_prompt_dismissed_at';
const DISMISS_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000; // re-offer after 30 days

function isRecentlyDismissed(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return at > 0 && Date.now() - at < DISMISS_COOLDOWN_MS;
  } catch {
    return false;
  }
}

function isStandalone(): boolean {
  try {
    return window.matchMedia('(display-mode: standalone)').matches;
  } catch {
    return false;
  }
}

export function InstallPrompt() {
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    // Web-only nicety — never inside the Capacitor webview, never when the
    // PWA is already installed, never during a dismissal cooldown.
    if (typeof window === 'undefined') return;
    if (isNative() || isStandalone() || isRecentlyDismissed()) return;

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault(); // suppress Chrome's mini-infobar; we show our own UI
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallEvent(null);

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  function dismiss() {
    setInstallEvent(null);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {}
  }

  async function install() {
    if (!installEvent) return;
    try {
      await installEvent.prompt();
      const choice = await installEvent.userChoice;
      if (choice.outcome === 'dismissed') {
        try {
          localStorage.setItem(DISMISS_KEY, String(Date.now()));
        } catch {}
      }
    } catch {}
    setInstallEvent(null);
  }

  return (
    <AnimatePresence>
      {installEvent && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          data-app-prompt
          className="fixed bottom-[calc(var(--tabbar-h)+12px)] left-0 right-0 z-40 px-4 pointer-events-none"
        >
          <div className="pointer-events-auto mx-auto flex max-w-[430px] items-center gap-3 rounded-2xl bg-ink-800 py-2.5 pl-4 pr-1.5">
            <p className="min-w-0 flex-1 text-body text-primary">Keep Be With Me on your home screen</p>
            <button type="button" onClick={install} className="q-btn q-btn-sm bg-ink-600 text-primary">Install</button>
            <button type="button" onClick={dismiss} aria-label="Not now" className="top-action flex-none">
              <X aria-hidden className="h-5 w-5" strokeWidth={1.9} />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
