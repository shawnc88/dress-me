import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { isNative } from '@/utils/platform';
import { useAuthStore } from '@/store/authStore';
import { Rich, SeoLink } from './rich';
import styles from './seo.module.css';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const intro: string[] = [
  "Be With Me is a live streaming platform where you can watch creators, chat with them, send virtual gifts or join their memberships.",
  "Are you a creator? You can go live for free on iPhone, iPad or the web, with no follower minimum. Creators receive **$4.76 per 1,000-coin gift**. Be With Me calls its coins **threads**, so in the app this is a gift of 1,000 threads.",
  "Under the [founding creator offer](/founding) for the first 25 creators, **creators keep 80%, locked for 12 months**. That 80% applies to **net membership receipts**, meaning what is left after card or app store fees. The 12 months start on the day the founding creator begins.",
  "Be With Me is for people 18 and over, and creators can keep using any other platforms they already stream on."
];
const links: string[][] = [
  [
    "/live-streaming-app-that-pays-creators",
    "How Be With Me pays creators"
  ],
  [
    "/get-paid-to-go-live-with-few-followers",
    "How to get paid to go live with few followers"
  ],
  [
    "/founding",
    "Founding creator offer"
  ],
  [
    "/auth/signup?next=creator",
    "Create your free creator account"
  ],
  [
    "https://apps.apple.com/us/app/bewithme-live/id6762570546",
    "Download BeWithMe Live for iPhone"
  ]
];

export const HOME_H1 = "Live streaming for creators and their fans on Be With Me";

export function HomeSeoIntro() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);

  useIsoLayoutEffect(() => {
    let stored = false;
    try { stored = Boolean(localStorage.getItem('token')); } catch { /* storage unavailable */ }
    setHidden(isNative() || stored || Boolean(token) || Boolean(user));
  }, [token, user]);

  const close = () => {
    if (details.current) {
      details.current.open = false;
      details.current.querySelector('summary')?.focus();
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && details.current?.open) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Server HTML is the same for every visitor. Hide the extra control in the
  // native apps and for signed-in users after hydration.
  if (hidden) return null;

  const stop = (e: SyntheticEvent) => e.stopPropagation();
  return (
    <div
      className={styles.home}
      onTouchStart={stop}
      onTouchMove={stop}
      onTouchEnd={stop}
      onTouchCancel={stop}
      onPointerDown={stop}
      onPointerUp={stop}
      onWheel={stop}
      onClick={stop}
    >
      <details ref={details} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>About Be With Me</summary>
        {/* A dialog only while it is open: the feed's arrow keys stand down
            whenever a dialog is on the page, and a closed panel must not stop them. */}
        <div className={styles.homeBody} role={open ? 'dialog' : undefined} aria-label="About Be With Me">
          <h2>Watch live shows, or start your own</h2>
          {intro.map((p, i) => <p key={i}><Rich text={p} /></p>)}
          <nav aria-label="Be With Me guides">
            <ul>
              {links.map(([href, label]) => <li key={href}><SeoLink href={href}>{label}</SeoLink></li>)}
            </ul>
          </nav>
          <button type="button" onClick={close}>Back to the feed</button>
        </div>
      </details>
    </div>
  );
}
