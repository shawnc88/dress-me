import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { LivePreview } from '@/components/ui/LivePreview';
import { apiFetch } from '@/utils/api';
import { connectSocket, disconnectSocket } from '@/utils/socket';
import { armNotifySound, playMessageChime } from '@/lib/notifySound';
import { useAuthStore } from '@/store/authStore';
import {
  BannerQueue, hideAfter, hidesLiveCard, liveCardOf, userIdOf,
  type LiveCard, type Notif, type VideoState,
} from '@/lib/bannerQueue';

const POLL_MS = 25_000;
const GAP_MS = 350; // between one card leaving and the next coming down
const CHECK_WAIT_MS = 800; // longest a fresh live alert waits for its check
const FRESH_MS = 2 * 60_000;
const TAP_SLOP_PX = 8;

interface Shown { n: Notif; live: LiveCard | null; url: string | null }
interface Preview { show: boolean; url: string | null }

/**
 * NotificationBanner — the drop-down. New notifications slide down from the top
 * while the app is open, on every screen, and go back up by themselves; swipe
 * up to send one away, tap to open it. When someone goes live the card carries
 * their live picture, playing silently.
 *
 * Arrives over the socket; a 25 s poll of the bell catches anything missed. The
 * first poll only marks the backlog as seen, so old news never drops down.
 * What shows next and for how long is decided in lib/bannerQueue.
 */
export function NotificationBanner() {
  const router = useRouter();
  const reduceMotion = useReducedMotion();
  const [shown, setShown] = useState<Shown | null>(null);
  const pathRef = useRef(router.asPath);
  pathRef.current = router.asPath;

  // One controller for the life of the app; the component only draws `shown`.
  const [banner] = useState(() => createBanner(setShown, () => pathRef.current));
  useEffect(() => banner.start(), [banner]);
  useEffect(() => banner.onRoute(), [banner, router.asPath]);

  // A drag must never count as a tap, whichever way the finger went.
  const dragged = useRef(false);
  function onPointerDown(e: React.PointerEvent) {
    const { clientX: x, clientY: y } = e;
    dragged.current = false;
    banner.hold('finger');
    const move = (m: PointerEvent) => {
      if (Math.hypot(m.clientX - x, m.clientY - y) > TAP_SLOP_PX) dragged.current = true;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      banner.release('finger');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function open(e: React.MouseEvent, n: Notif) {
    // detail 0 = keyboard or screen reader, where there is no finger to drag.
    if (dragged.current && e.detail !== 0) return;
    banner.hide();
    const d = n.data || {};
    if (n.type.startsWith('owner_') && typeof d.url === 'string' && d.url.startsWith('/')) router.push(d.url);
    else if (n.type === 'stream_live' && d.streamId) router.push(`/stream/${d.streamId}`);
    else if ((n.type === 'new_message' || n.type === 'missed_call') && d.conversationId) router.push(`/messages/${d.conversationId}`);
    else if (n.type === 'new_follower') router.push('/profile');
  }

  const away = reduceMotion ? { opacity: 0 } : { y: shown?.live ? -480 : -160 };
  const spoken = !shown ? '' : shown.live
    ? [`${shown.live.name} is live now`, shown.live.title].filter(Boolean).join('. ')
    : [shown.n.title, shown.n.body].filter(Boolean).join('. ');

  return (
    <>
      <div role="status" aria-live="polite" className="sr-only">{spoken}</div>
      <AnimatePresence mode="wait">
        {shown && (
          <motion.div
            key={shown.n.id}
            initial={away}
            animate={reduceMotion ? { opacity: 1 } : { y: 0 }}
            exit={{ ...(reduceMotion ? { opacity: 0 } : { y: shown.live ? -480 : -160 }), pointerEvents: 'none' }}
            transition={{ duration: 0.26, ease: [0.2, 0.8, 0.2, 1] }}
            drag="y"
            dragConstraints={{ top: -600, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.12 }}
            dragMomentum={false}
            dragSnapToOrigin
            onDragEnd={(_, info) => {
              if (info.offset.y < -40 || (info.offset.y < 0 && info.velocity.y < -300)) banner.hide();
            }}
            onPointerDown={onPointerDown}
            // The page behind listens for sideways and edge swipes; these are not its.
            onTouchStart={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
            className="fixed inset-x-3 z-[95] mx-auto max-w-[430px]"
            style={{ top: 'calc(env(safe-area-inset-top, 0px) + 8px)' }}
          >
            <button
              type="button"
              onClick={(e) => open(e, shown.n)}
              onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) banner.hold('focus'); }}
              onBlur={() => banner.release('focus')}
              aria-label={shown.live ? `${spoken}. Open the room.` : undefined}
              className="block w-full touch-none select-none overflow-hidden rounded-2xl bg-ink-800 text-left shadow-[0_12px_32px_rgba(0,0,0,0.55)] active:opacity-90"
            >
              {shown.live ? (
                <>
                  <LivePreview
                    url={shown.url}
                    name={shown.live.name}
                    photo={shown.live.avatarUrl}
                    onFirstFrame={banner.onFirstFrame}
                    onNoVideo={banner.onNoVideo}
                    onLost={banner.onLost}
                  />
                  <span className="flex items-center gap-3 px-4 pt-3">
                    <span className="min-w-0 flex-1">
                      <span className="flex text-body-lg text-primary">
                        <span className="truncate font-bold">{shown.live.name}</span>
                        <span className="shrink-0 whitespace-pre"> is live now</span>
                      </span>
                      {shown.live.title && <span className="block truncate text-body text-secondary">{shown.live.title}</span>}
                      {shown.live.channel && <span className="mt-1 block truncate text-label text-tertiary">{shown.live.channel}</span>}
                    </span>
                    <span className="shrink-0 rounded-full bg-paper px-4 py-2 text-label text-black">Watch</span>
                  </span>
                </>
              ) : (
                <span className="block px-4 pt-3">
                  <span className="block truncate text-body font-bold text-primary">{shown.n.title}</span>
                  <span className="line-clamp-2 text-body text-secondary">{shown.n.body}</span>
                </span>
              )}
              {/* drag affordance */}
              <span className="flex justify-center pb-2 pt-2.5" aria-hidden>
                <span className="h-1 w-9 rounded-full bg-white/15" />
              </span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function createBanner(draw: React.Dispatch<React.SetStateAction<Shown | null>>, path: () => string) {
  const queue = new BannerQueue();
  let running = false;
  let account: string | null = null;
  let session = 0; // goes up when the account changes, so late answers are ignored
  let primed = false; // the backlog has been marked as seen
  let newestAt = 0;
  let socket: ReturnType<typeof connectSocket> | null = null;

  let busy = false; // a card is being checked, is down, or has just left
  let current: Shown | null = null;
  let video: VideoState = { is: 'none' };
  let shownAt = 0;
  let heldSince = 0;
  let liveWaiting = false;
  const holds = new Set<string>();
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let gapTimer: ReturnType<typeof setTimeout> | undefined;

  // ─── The card on screen ───

  /** Time the card has been down, not counting time under a finger. */
  const elapsed = () => (heldSince || Date.now()) - shownAt;

  function arm(atLeast = 0) {
    clearTimeout(hideTimer);
    if (!current || holds.size > 0) return;
    const left = hideAfter({ live: !!current.live, video, liveWaiting }) - elapsed();
    hideTimer = setTimeout(hide, Math.max(left, atLeast));
  }

  function hold(why: string) {
    if (!current) return;
    if (holds.size === 0) heldSince = Date.now();
    holds.add(why);
    clearTimeout(hideTimer);
  }

  function release(why: string) {
    if (!holds.delete(why) || holds.size > 0) return;
    shownAt += Date.now() - heldSince;
    heldSince = 0;
    arm(1200);
  }

  function put(next: Shown) {
    current = next;
    video = { is: next.url ? 'waiting' : 'none' };
    shownAt = Date.now();
    liveWaiting = false;
    draw(next);
    arm();
  }

  function takeDown() {
    clearTimeout(hideTimer);
    clearTimeout(gapTimer);
    current = null;
    holds.clear();
    heldSince = 0;
    draw(null);
  }

  /** However a card leaves, the next one in line follows. */
  function hide() {
    if (!current) return;
    takeDown();
    gapTimer = setTimeout(() => { busy = false; void advance(); }, GAP_MS);
  }

  async function advance() {
    if (busy || !running || document.hidden) return;
    const n = queue.next();
    if (!n) return;
    const live = liveCardOf(n);
    busy = true;
    if (!live) { put({ n, live, url: null }); return; }

    // Ask the server first: is it still on, and may this person watch it?
    const mine = session;
    const asked = hidesLiveCard(path(), live.streamId) ? Promise.resolve({ show: false, url: null }) : ask(live.streamId);
    const answer = await Promise.race([
      asked,
      new Promise<null>((r) => setTimeout(() => r(null), CHECK_WAIT_MS)),
    ]);
    if (mine !== session || !running) return;
    const skip = answer ? !answer.show : Date.now() - Date.parse(n.createdAt) > FRESH_MS;
    if (skip || document.hidden || hidesLiveCard(path(), live.streamId)) {
      if (!skip && document.hidden) queue.putBack(n);
      busy = false;
      void advance();
      return;
    }
    const card: Shown = { n, live, url: answer?.url ?? null };
    put(card);
    if (answer) return;
    // Slow connection: the photo card is up, act on the answer when it lands.
    const late = await asked;
    if (current !== card || !late) return;
    if (!late.show) hide();
    else if (late.url) {
      current = { ...card, url: late.url };
      video = { is: 'waiting' };
      draw(current);
      arm();
    }
  }

  /** Null when the server could not be reached. */
  function ask(streamId: string): Promise<Preview | null> {
    return apiFetch<Preview>(`/api/streams/${streamId}/preview`).catch(() => null);
  }

  // ─── What comes in ───

  // One entry point for socket and poll, so a notification that arrives both
  // ways is shown (and chimed) once.
  function accept(n: Notif) {
    if (n.userId && n.userId !== account) return;
    if (!queue.isNew(n)) { queue.markSeen(n); return; }
    // A ring has its own full-screen call screen (CallHost), not a banner.
    if (n.type === 'incoming_call') { queue.markSeen(n); return; }
    if (n.type === 'new_message') {
      playMessageChime();
      // Already reading that conversation: the message appears in the thread.
      const convId = n.data?.conversationId;
      if (convId && path().startsWith(`/messages/${convId}`)) { queue.markSeen(n); return; }
    }
    queue.add(n);
    if (current && !current.live && liveCardOf(n)) { liveWaiting = true; arm(); }
    void advance();
  }

  /**
   * Follow the signed-in account. Several screens write the token straight to
   * localStorage, so it is read here rather than waited for. A different
   * person, or nobody, means everything of the last one goes.
   */
  function syncAccount(): boolean {
    const token = localStorage.getItem('token');
    const user = userIdOf(token);
    if (user !== account) {
      account = user;
      session += 1;
      queue.clear();
      primed = false;
      newestAt = 0;
      takeDown();
      busy = false;
    }
    if (!token || !user) {
      if (socket) { socket.off('notification:new', accept); socket = null; disconnectSocket(); }
      return false;
    }
    const next = connectSocket(token);
    if (next !== socket) {
      socket?.off('notification:new', accept);
      socket = next;
      socket.on('notification:new', accept);
    }
    return true;
  }

  async function poll() {
    if (!syncAccount()) return;
    const mine = session;
    try {
      const { notifications = [] } = await apiFetch<{ notifications: Notif[] }>('/api/notifications?limit=5');
      if (mine !== session || !running) return;
      const since = newestAt;
      for (const n of notifications) newestAt = Math.max(newestAt, Date.parse(n.createdAt));
      if (!primed) {
        primed = true;
        notifications.forEach((n) => queue.markSeen(n));
        return;
      }
      // Newer than last time only: deleting a row must not bring up an old one.
      notifications.filter((n) => Date.parse(n.createdAt) >= since).reverse().forEach(accept);
    } catch {
      // offline / cold backend — try again next tick
    }
  }

  function onVisibility() {
    if (document.hidden) { hide(); return; }
    // The phone cuts the socket in the background and it stops retrying.
    if (syncAccount() && socket && !socket.connected) socket.connect();
    void poll();
    void advance();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && current && !e.defaultPrevented) hide();
  }

  return {
    start() {
      running = true;
      armNotifySound();
      void poll();
      const iv = setInterval(poll, POLL_MS);
      const unsubscribe = useAuthStore.subscribe(() => { syncAccount(); });
      document.addEventListener('visibilitychange', onVisibility);
      document.addEventListener('keydown', onKey);
      window.addEventListener('storage', syncAccount);
      return () => {
        running = false;
        clearInterval(iv);
        unsubscribe();
        document.removeEventListener('visibilitychange', onVisibility);
        document.removeEventListener('keydown', onKey);
        window.removeEventListener('storage', syncAccount);
        socket?.off('notification:new', accept);
        socket = null;
        takeDown();
        busy = false;
      };
    },
    onRoute() {
      if (!running) return;
      syncAccount();
      if (current?.live && hidesLiveCard(path(), current.live.streamId)) hide();
    },
    hold,
    release,
    hide,
    onFirstFrame() {
      if (!current) return;
      video = { is: 'playing', since: elapsed() };
      arm();
    },
    onNoVideo() {
      video = { is: 'none' };
      arm();
    },
    async onLost() {
      const card = current;
      if (!card?.live) return;
      const answer = await ask(card.live.streamId);
      if (current === card && answer && !answer.show) hide();
    },
  };
}
