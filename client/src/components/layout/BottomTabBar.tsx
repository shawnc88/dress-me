import Link from 'next/link';
import { useRouter } from 'next/router';
import { Home, User, Radio, Clapperboard, Plus } from 'lucide-react';
import { haptic } from '@/utils/native';
import { useAuthStore } from '@/store/authStore';

/**
 * The app's bottom navigation: one flat bar, five icons, one active colour.
 * Mounted once in _app so it persists across tabs. `floating` is the variant
 * drawn over full-bleed video (reels), where the bar sits on a black fade
 * instead of the page ground.
 */
export function BottomTabBar({ floating = false }: { floating?: boolean }) {
  const router = useRouter();
  // Live store subscription: login/logout/avatar changes must flow in, not be
  // a one-shot localStorage read.
  const user = useAuthStore((s) => s.user);
  const path = router.pathname;
  const onProfile = path === '/profile';

  return (
    <nav
      aria-label="Main"
      className={`fixed bottom-0 left-0 right-0 z-50 safe-area-pb ${
        floating
          ? 'bg-gradient-to-t from-black via-black/85 to-transparent'
          : 'bg-surface-dark/95 backdrop-blur-xl border-t border-hairline'
      }`}
    >
      <div className="max-w-[630px] mx-auto h-[54px] flex items-stretch">
        <TabItem
          href="/"
          label="Home"
          active={path === '/'}
          // Already on home = snap the pager back to the feed (the home screen
          // slides sideways to Messages/Studio; the tab is the way back).
          onPress={() => {
            if (path === '/') window.dispatchEvent(new Event('bwm:home-feed'));
          }}
        >
          <Home className="w-[26px] h-[26px]" strokeWidth={path === '/' ? 2.4 : 1.7} />
        </TabItem>
        <TabItem href="/reels" label="Reels" active={path === '/reels' || path === '/reels/[id]'}>
          <Clapperboard className="w-[26px] h-[26px]" strokeWidth={path.startsWith('/reels') ? 2.4 : 1.7} />
        </TabItem>
        {/* Create sits in the middle, where every creator's thumb already goes. */}
        <Link
          href="/studio"
          aria-label="Create"
          onClick={() => haptic('light')}
          className="flex-1 flex items-center justify-center no-select active:opacity-60 transition-opacity"
        >
          <span data-guide="tab-create" className="w-[30px] h-[30px] rounded-[10px] bg-gold-400 flex items-center justify-center">
            <Plus className="w-5 h-5 text-black" strokeWidth={2.8} />
          </span>
        </Link>
        <TabItem href="/streams" label="Live" active={path === '/streams'}>
          <Radio className="w-[26px] h-[26px]" strokeWidth={path === '/streams' ? 2.4 : 1.7} />
        </TabItem>
        <TabItem href={user ? '/profile' : '/auth/login'} label="Profile" active={onProfile} guide="tab-profile">
          {user ? (
            <span
              className={`w-[28px] h-[28px] rounded-full overflow-hidden flex items-center justify-center text-[12px] font-bold ${
                onProfile ? 'ring-2 ring-white ring-offset-2 ring-offset-surface-dark' : 'ring-1 ring-white/25'
              }`}
            >
              {user.avatarUrl ? (
                <img src={user.avatarUrl} alt="" className="w-full h-full object-cover" />
              ) : (
                <span className="w-full h-full bg-ink-700 text-white flex items-center justify-center">
                  {user.displayName?.charAt(0)?.toUpperCase() || '?'}
                </span>
              )}
            </span>
          ) : (
            <User className="w-[26px] h-[26px]" strokeWidth={1.7} />
          )}
        </TabItem>
      </div>
    </nav>
  );
}

function TabItem({
  href,
  label,
  active,
  onPress,
  guide,
  children,
}: {
  href: string;
  label: string;
  active: boolean;
  onPress?: () => void;
  guide?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      data-guide={guide}
      onClick={() => {
        haptic('light');
        onPress?.();
      }}
      className={`flex-1 flex items-center justify-center no-select transition-[color,opacity] duration-150 active:opacity-60 ${
        active ? 'text-white' : 'text-tertiary'
      }`}
    >
      {children}
    </Link>
  );
}
