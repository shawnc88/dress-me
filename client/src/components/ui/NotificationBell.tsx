import { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Bell, Heart, MessageCircle, UserPlus, Radio, Gift } from 'lucide-react';
import { useRouter } from 'next/router';
import { currencyAmount } from '@/lib/currency';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { apiFetch } from '@/utils/api';
import { giftOf } from '@/lib/giftNote';
import { openReplay } from '@/lib/spectacle/replay';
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
      case 'suite_invite':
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
    if (n.type.startsWith('owner_') || n.type === 'age_needed') return typeof d.url === 'string' && d.url.startsWith('/') ? d.url : null;
    if (n.type === 'new_message') return d.conversationId ? `/messages/${d.conversationId}` : '/messages';
    if ((n.type === 'stream_live' || n.type === 'suite_invite') && d.streamId) return `/stream/${d.streamId}`;
    if ((n.type === 'post_like' || n.type === 'new_comment') && d.reelId) return `/reels/${d.reelId}`;
    if (n.type === 'new_follower' || n.type === 'gift_received' || n.type === 'post_like' || n.type === 'new_comment') return '/profile';
    return null;
  }

  /** The server owns this copy; these are the strings if it sends none. */
  function bodyFor(n: Notification): string {
    if (n.body) return n.body;
    if (n.type === 'PLUS_DROP') return `Your ${currencyAmount(500)} from Plus are here`;
    if (n.type === 'PLUS_GIFT') {
      const who = n.data?.granterName || n.data?.fromName;
      return who ? `${who} gave you Plus. Tap to open it.` : 'Someone gave you Plus. Tap to open it.';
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
        aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
        aria-expanded={open}
      >
        <Bell className="w-[23px] h-[23px]" strokeWidth={1.9} />
        {unreadCount > 0 && (
          <span aria-hidden className="absolute right-[9px] top-[9px] h-2 w-2 rounded-full bg-gold-400" />
        )}
      </button>

      {/* Dropdown panel */}
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="fixed left-3 right-3 top-[60px] mx-auto max-w-[420px] max-h-[70vh] overflow-hidden rounded-2xl bg-ink-900 border border-hairline z-[70] flex flex-col"
          >
            {/* Header */}
            <div className="px-4 py-2 min-h-[52px] border-b border-hairline flex items-center justify-between">
              <h3 className="t-name text-primary">Notifications</h3>
              {unreadCount > 0 && (
                <button onClick={markAllRead} className="min-h-[44px] text-body font-semibold text-secondary">
                  Mark all read
                </button>
              )}
            </div>

            {/* List */}
            <div className="flex-1 overflow-y-auto">
              {loading && notifications.length === 0 ? (
                <div className="flex items-center justify-center py-12">
                  <p className="text-body text-secondary">Loading</p>
                </div>
              ) : notifications.length === 0 ? (
                <EmptyLine className="px-4" title="Nothing new" detail="Follows, gifts and shows starting will appear here." />
              ) : (
                notifications.map((n) => (
                  <button
                    key={n.id}
                    onClick={() => {
                      if (!n.isRead) markRead(n.id);
                      const gift = n.type === 'gift_received' ? giftOf(n.data, n.body) : null;
                      if (gift) { setOpen(false); openReplay(gift); return; }
                      const href = hrefFor(n);
                      if (href) { setOpen(false); router.push(href); }
                    }}
                    className={`w-full text-left px-4 py-3 flex gap-3 hover:bg-white/5 transition-colors border-b border-hairline min-h-[56px] `}
                  >
                    <div className="mt-0.5 flex-shrink-0">{getIcon(n.type)}</div>
                    <div className="min-w-0 flex-1">
                      <p className={`break-words text-body ${!n.isRead ? 'text-primary' : 'text-secondary'}`}>
                        {n.title && n.body && n.title !== n.body && <span className="font-bold text-white">{n.title}: </span>}
                        {bodyFor(n)}
                      </p>
                      <p className="mt-0.5 text-label font-normal text-tertiary">{timeAgo(n.createdAt)}</p>
                    </div>
                    {!n.isRead && <div className="w-2 h-2 rounded-full bg-gold-400 mt-1.5 flex-shrink-0" />}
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
