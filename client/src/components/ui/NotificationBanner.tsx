import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { motion, AnimatePresence } from 'framer-motion';
import { apiFetch } from '@/utils/api';
import { connectSocket } from '@/utils/socket';
import { armNotifySound, playMessageChime } from '@/lib/notifySound';

interface Notif {
  id: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, any> | null;
  createdAt: string;
}

/**
 * NotificationBanner — the native-style drop-down banner. New notifications
 * slide down from the top while the app is open; swipe UP to dismiss, tap to
 * jump to the thing (live room, conversation, profile). Mounted once in _app
 * so it works on every surface, including the fullscreen home feed.
 *
 * Polls the bell endpoint (25s) rather than adding a new socket channel — the
 * first successful fetch only sets the baseline so an old backlog never
 * replays as banners.
 */
export function NotificationBanner() {
  const router = useRouter();
  const [current, setCurrent] = useState<Notif | null>(null);
  const baselineRef = useRef<string | null>(null); // newest id we've already seen
  const queueRef = useRef<Notif[]>([]);
  const seenRef = useRef<Set<string>>(new Set()); // ids already queued (socket or poll)
  const showingRef = useRef(false);
  const pathRef = useRef(router.asPath);
  pathRef.current = router.asPath;
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let stopped = false;

    function showNext() {
      if (stopped) return;
      const next = queueRef.current.shift();
      if (!next) { showingRef.current = false; return; }
      showingRef.current = true;
      setCurrent(next);
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => {
        setCurrent(null);
        // brief gap between stacked banners
        setTimeout(showNext, 350);
      }, 5000);
    }

    // One entry point for socket and poll, so a notification that arrives
    // both ways is shown (and chimed) once.
    function accept(n: Notif) {
      if (seenRef.current.has(n.id)) return;
      seenRef.current.add(n.id);
      // A ring has its own full-screen call screen (CallHost), not a banner.
      if (n.type === 'incoming_call') return;
      // On camera: nothing slides over the controls, and no chime reaches the mic.
      const at = pathRef.current;
      if (at.startsWith('/dashboard/go-live')) return;
      // In a room a gift is already on the screen.
      if (n.type === 'gift_received' && /^\/(stream|suite)\//.test(at)) return;
      const isMessage = n.type === 'new_message';
      if (isMessage) playMessageChime();
      // Already reading that conversation: the message appears in the thread.
      const convId = n.data?.conversationId;
      if (isMessage && convId && pathRef.current.startsWith(`/messages/${convId}`)) return;
      queueRef.current.push(n);
      if (!showingRef.current) showNext();
    }

    // Realtime delivery. The socket needs a token, so it is (re)tried from the
    // poll loop: someone who logs in after the app mounted still gets it.
    let socketToken: string | null = null;
    let boundSocket: ReturnType<typeof connectSocket> | null = null;
    function ensureSocket(token: string) {
      if (socketToken === token) return;
      boundSocket?.off('notification:new', accept);
      socketToken = token;
      boundSocket = connectSocket(token);
      boundSocket.on('notification:new', accept);
    }

    async function poll() {
      if (typeof window === 'undefined') return;
      const token = localStorage.getItem('token');
      if (!token) return;
      ensureSocket(token);
      try {
        const d = await apiFetch<{ notifications: Notif[] }>('/api/notifications?limit=5');
        const items = d.notifications || [];
        if (items.length === 0) return;
        if (baselineRef.current === null) {
          // First fetch = baseline only; never banner the historical backlog.
          baselineRef.current = items[0].id;
          items.forEach((n) => seenRef.current.add(n.id));
          return;
        }
        const fresh: Notif[] = [];
        for (const n of items) {
          if (n.id === baselineRef.current) break;
          fresh.push(n);
        }
        baselineRef.current = items[0].id;
        fresh.reverse().forEach(accept);
      } catch {
        // offline / cold backend — try again next tick
      }
    }

    armNotifySound();
    poll();
    const iv = setInterval(poll, 25000);
    return () => {
      stopped = true;
      boundSocket?.off('notification:new', accept);
      clearInterval(iv);
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function dismiss() {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    showingRef.current = false;
    setCurrent(null);
  }

  function open(n: Notif) {
    dismiss();
    const d = n.data || {};
    if (n.type.startsWith('owner_') && typeof d.url === 'string' && d.url.startsWith('/')) router.push(d.url);
    else if (n.type === 'stream_live' && d.streamId) router.push(`/stream/${d.streamId}`);
    else if ((n.type === 'new_message' || n.type === 'missed_call') && d.conversationId) router.push(`/messages/${d.conversationId}`);
    else if (n.type === 'new_follower') router.push('/profile');
  }

  return (
    <AnimatePresence>
      {current && !router.pathname.startsWith('/dashboard/go-live') && (
        <motion.div
          key={current.id}
          initial={{ y: -140, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -140, opacity: 0 }}
          transition={{ duration: 0.26, ease: [0.2, 0.8, 0.2, 1] }}
          drag="y"
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0.9, bottom: 0.1 }}
          onDragEnd={(_, info) => {
            if (info.offset.y < -40 || info.velocity.y < -300) dismiss();
          }}
          role="status"
          className="fixed top-0 inset-x-0 z-[95] mx-auto max-w-[430px] px-3"
          style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 8px)' }}
        >
          <button
            onClick={() => open(current)}
            className="w-full text-left rounded-2xl bg-ink-800 px-4 pb-2.5 pt-3 active:opacity-80"
          >
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="t-name text-primary truncate">{current.title}</p>
                <p className="text-body text-secondary line-clamp-2">{current.body}</p>
              </div>
            </div>
            {/* drag affordance */}
            <div className="flex justify-center mt-2">
              <span className="w-9 h-1 rounded-full bg-white/15" aria-hidden />
            </div>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
