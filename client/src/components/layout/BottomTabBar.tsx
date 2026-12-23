import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useState, type ReactNode } from 'react';
import { haptic } from '@/utils/native';
import { apiFetch } from '@/utils/api';
import { useAuthStore } from '@/store/authStore';

/**
 * The app's bottom navigation: five named places on the flat ground.
 * Mounted once in _app so it persists across tabs. Its height is
 * `--tabbar-h`; screens leave that much room at the bottom.
 * `floating` is kept for existing callers and no longer changes anything.
 */
export function BottomTabBar(_props: { floating?: boolean }) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const path = router.pathname;
  const unread = useUnreadMessages(user?.id, router.asPath);
  const onHome = path === '/' || path.startsWith('/reels') || path === '/streams';

  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-50 bg-ground safe-area-pb"
      style={{ height: 'var(--tabbar-h)' }}
    >
      <div className="mx-auto grid h-[50px] max-w-[630px] grid-cols-5 px-2">
        <Tab
          href="/"
          label="Home"
          tint="#FF9468"
          active={onHome}
          // Already home: snap the pager back to the feed.
          onPress={() => { if (path === '/') window.dispatchEvent(new Event('bwm:home-feed')); }}
        >
          <path d="M3.8 10.4 12 3.6l8.2 6.8v8.1a1.9 1.9 0 0 1-1.9 1.9H5.7a1.9 1.9 0 0 1-1.9-1.9z" />
        </Tab>
        <Tab href="/search" label="Search" tint="#86B4FF" active={path === '/search'} hollow>
          <circle cx="10.8" cy="10.8" r="6.9" />
          <path d="m16 16 4.6 4.6" />
        </Tab>
        {/* Create sits in the middle, where every creator's thumb already goes. */}
        <Link
          href="/studio"
          aria-label="Create"
          aria-current={path === '/studio' ? 'page' : undefined}
          onClick={() => haptic('light')}
          className="no-select flex items-start justify-center pt-[5px] transition-opacity duration-[90ms] active:opacity-60"
        >
          <span data-guide="tab-create" className="flex h-[34px] w-[46px] items-center justify-center rounded-xl bg-[rgb(var(--fg))] text-ground">
            <Icon><path d="M12 5.5v13M5.5 12h13" strokeWidth={2.4} /></Icon>
          </span>
        </Link>
        <Tab
          href="/messages"
          label="Messages"
          tint="#45DDD2"
          active={path.startsWith('/messages')}
          badge={unread}
        >
          <path d="M12 4c4.9 0 8.6 3.3 8.6 7.6s-3.7 7.6-8.6 7.6c-1 0-2-.1-2.9-.4L4.6 20.4l1-3.8a7.2 7.2 0 0 1-2.2-5C3.4 7.3 7.1 4 12 4z" />
        </Tab>
        <Tab href={user ? '/profile' : '/auth/login'} label="You" tint="#FF8DBB" active={path === '/profile'} guide="tab-profile">
          <circle cx="12" cy="8" r="4.1" />
          <path d="M4.6 20.4c.5-4 3.5-6.1 7.4-6.1s6.9 2.1 7.4 6.1z" />
        </Tab>
      </div>
    </nav>
  );
}

/** Unread direct messages: read on every screen change, on return to the app, and once a minute. */
function useUnreadMessages(userId: string | undefined, where: string): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!userId) { setCount(0); return; }
    let live = true;
    const read = () => {
      if (document.hidden) return;
      apiFetch<{ unreadCount: number }>('/api/messages/unread/count').then((d) => { if (live) setCount(d.unreadCount || 0); }).catch(() => {});
    };
    read();
    const t = setInterval(read, 60_000);
    document.addEventListener('visibilitychange', read);
    return () => { live = false; clearInterval(t); document.removeEventListener('visibilitychange', read); };
  }, [userId, where]);
  return count;
}

function Icon({ children, filled }: { children: ReactNode; filled?: boolean }) {
  return (
    <svg aria-hidden width="24" height="24" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

function Tab({
  href, label, tint, active, onPress, guide, badge = 0, hollow, children,
}: {
  href: string;
  label: string;
  /** The icon and word take this color while you are here. The filled icon says it too. */
  tint: string;
  active: boolean;
  onPress?: () => void;
  guide?: string;
  badge?: number;
  /** An icon that has no filled form (a magnifying glass): it only brightens. */
  hollow?: boolean;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      data-guide={guide}
      onClick={() => { haptic('light'); onPress?.(); }}
      className={`no-select flex min-w-0 flex-col items-center gap-[3px] pt-[5px] transition-opacity duration-[90ms] active:opacity-60 ${
        active ? '' : 'text-tertiary'
      }`}
      style={active ? { color: tint } : undefined}
    >
      <span className="relative">
        <Icon filled={active && !hollow}>{children}</Icon>
        {badge > 0 && <span aria-hidden className="absolute -right-px top-0 h-2 w-2 rounded-full bg-gold-400 outline outline-2 outline-[rgb(var(--ink-950))]" />}
      </span>
      <span className="text-micro font-[550]">{label}</span>
      {badge > 0 && <span className="sr-only">, {badge} unread</span>}
    </Link>
  );
}
