import { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Bell, Heart, MessageCircle, UserPlus, Radio, Gift, Check, X } from 'lucide-react';
import { useRouter } from 'next/router';
import { apiFetch } from '@/utils/api';
import { ThreadGlyph } from '@/components/gift/primitives';

interface Notification {
  id: string;
  type: string;
  title: string;
  body: string;
  isRead: boolean;
  data: any;
  createdAt: string;
}

export function NotificationBell() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const fetchCount = useCallback(async () => {
    try {
      const data = await apiFetch<{ count: number }>('/api/notifications/unread-count');
      setUnreadCount(data.count);
    } catch {}
  }, []);

  const fetchNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{ notifications: Notification[] }>('/api/notifications?limit=20');
      setNotifications(data.notifications);
    } catch {}
    setLoading(false);
  }, []);

  // Poll unread count every 30s
  useEffect(() => {
    fetchCount();
    const interval = setInterval(fetchCount, 30000);
    return () => clearInterval(interval);
  }, [fetchCount]);

  // Fetch notifications when panel opens
  useEffect(() => {
    if (open) fetchNotifications();
  }, [open, fetchNotifications]);

  // Close on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  async function markAllRead() {
    await apiFetch('/api/notifications/read-all', { method: 'POST' }).catch(() => {});
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnreadCount(0);
  }

  async function markRead(id: string) {
    await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' }).catch(() => {});
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));
  }

  function getIcon(type: string) {
    switch (type) {
      case 'post_like': return <Heart className="w-4 h-4 text-brand-500" />;
      case 'new_comment': return <MessageCircle className="w-4 h-4 text-violet-400" />;
      case 'new_message': return <MessageCircle className="w-4 h-4 text-gold-400" />;
      case 'new_follower': return <UserPlus className="w-4 h-4 text-green-400" />;
      case 'stream_live': return <Radio className="w-4 h-4 text-red-400" />;
      case 'owner_live':
      case 'owner_show_soon': return <Radio className="w-4 h-4 text-red-400" />;
      case 'owner_signup':
      case 'owner_creator': return <UserPlus className="w-4 h-4 text-green-400" />;
      case 'gift_received': return <Gift className="w-4 h-4 text-amber-400" />;
      // Plus (lane B4): the monthly drop is Threads, a gifted membership is a gift.
      case 'PLUS_DROP': return <span className="text-gold-400"><ThreadGlyph size={16} /></span>;
      case 'PLUS_GIFT': return <Gift className="w-4 h-4 text-gold-400" />;
      case 'PLUS_GIFT_CLAIMED': return <Gift className="w-4 h-4 text-gold-400" />;
      // An expired gift is a fact, not an alarm — never a red icon.
      case 'PLUS_GIFT_EXPIRED': return <Gift className="w-4 h-4 text-gray-400" />;
      default: return <Bell className="w-4 h-4 text-gray-400" />;
    }
  }

  /** Where a notification goes when tapped, or null to just mark it read. */
  function hrefFor(n: Notification): string | null {
    if (n.type === 'PLUS_GIFT') {
      // The server sends the path it wants opened; the code is the fallback.
      if (typeof n.data?.url === 'string' && n.data.url.startsWith('/')) return n.data.url;
      const code = n.data?.code || n.data?.claimCode || n.data?.grantCode;
      return code ? `/claim/${code}` : '/profile';
    }
    if (n.type === 'PLUS_DROP') return '/profile';
    const d = n.data || {};
    if (n.type.startsWith('owner_')) return typeof d.url === 'string' && d.url.startsWith('/') ? d.url : null;
    if (n.type === 'new_message') return d.conversationId ? `/messages/${d.conversationId}` : '/messages';
    if (n.type === 'stream_live' && d.streamId) return `/stream/${d.streamId}`;
    if ((n.type === 'post_like' || n.type === 'new_comment') && d.reelId) return `/reels/${d.reelId}`;
    if (n.type === 'new_follower' || n.type === 'gift_received' || n.type === 'post_like' || n.type === 'new_comment') return '/profile';
    return null;
  }

  /** The server owns this copy; these are the strings if it sends none. */
  function bodyFor(n: Notification): string {
    if (n.body) return n.body;
    if (n.type === 'PLUS_DROP') return '500 Threads landed — your Plus drop';
    if (n.type === 'PLUS_GIFT') {
      const who = n.data?.granterName || n.data?.fromName;
      return who ? `${who} gifted you Plus — tap to unwrap` : 'Someone gifted you Plus — tap to unwrap';
    }
    return n.title || '';
  }

  function timeAgo(date: string) {
    const diff = Date.now() - new Date(date).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h`;
    return `${Math.floor(hrs / 24)}d`;
  }

  return (
    <div className="relative" ref={panelRef}>
      {/* Bell button */}
      <button
        onClick={() => setOpen(!open)}
        className="top-action relative"
        aria-label="Notifications"
      >
        <Bell className="w-[23px] h-[23px]" strokeWidth={1.8} />
        {unreadCount > 0 && (
          <motion.span
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            className="absolute top-1 right-0.5 min-w-[18px] h-[18px] rounded-full bg-live text-paper text-[11px] font-bold flex items-center justify-center px-1"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </motion.span>
        )}
      </button>

      {/* Dropdown panel */}
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.95 }}
            transition={{ duration: 0.15 }}
            className="fixed left-3 right-3 top-[60px] mx-auto max-w-[420px] max-h-[70vh] overflow-hidden rounded-2xl bg-[#17161F] border border-white/15 shadow-[0_24px_60px_rgba(0,0,0,0.75)] z-[70] flex flex-col"
          >
            {/* Header */}
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Notifications</h3>
              {unreadCount > 0 && (
                <button onClick={markAllRead} className="text-[13px] text-gold-400 font-semibold flex items-center gap-1 min-h-[32px]">
                  <Check className="w-3.5 h-3.5" /> Mark all read
                </button>
              )}
            </div>

            {/* List */}
            <div className="flex-1 overflow-y-auto">
              {loading && notifications.length === 0 ? (
                <div className="flex items-center justify-center py-12">
                  <div className="w-5 h-5 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" />
                </div>
              ) : notifications.length === 0 ? (
                <div className="py-12 text-center">
                  <Bell className="w-8 h-8 text-white/40 mx-auto mb-2" />
                  <p className="text-white/70 text-sm">No notifications yet</p>
                </div>
              ) : (
                notifications.map((n) => (
                  <button
                    key={n.id}
                    onClick={() => {
                      if (!n.isRead) markRead(n.id);
                      const href = hrefFor(n);
                      if (href) { setOpen(false); router.push(href); }
                    }}
                    className={`w-full text-left px-4 py-3 flex gap-3 hover:bg-white/5 transition-colors border-b border-white/[0.07] min-h-[56px] ${
                      !n.isRead ? 'bg-brand-500/5' : ''
                    }`}
                  >
                    <div className="mt-0.5 flex-shrink-0">{getIcon(n.type)}</div>
                    <div className="min-w-0 flex-1">
                      <p className={`text-[14px] leading-snug ${!n.isRead ? 'text-white font-medium' : 'text-white/70'}`}>
                        {n.title && n.body && n.title !== n.body && <span className="font-bold text-white">{n.title}: </span>}
                        {bodyFor(n)}
                      </p>
                      <p className="text-[12px] text-white/50 mt-1">{timeAgo(n.createdAt)}</p>
                    </div>
                    {!n.isRead && <div className="w-2.5 h-2.5 rounded-full bg-gold-400 mt-1.5 flex-shrink-0" />}
                  </button>
                ))
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
