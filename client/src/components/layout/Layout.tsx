import Link from 'next/link';
import { ReactNode, useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import { ChevronLeft, Search, Send, Shield } from 'lucide-react';
import { goBack, isRootScreen, parentOf } from '@/lib/back';
import { NotificationBell } from '@/components/ui/NotificationBell';
import { StreakBanner } from '@/components/ui/StreakBanner';

export function Layout({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<any>(null);
  const router = useRouter();
  // Every screen that isn't a tab of its own gets a way back, top left.
  const showBack = !isRootScreen(router.pathname);

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (stored) {
      try { setUser(JSON.parse(stored)); } catch {}
    }
  }, []);

  return (
    <div>
      <div className="min-h-screen bg-surface-dark">
        {/* ─── Top bar: wordmark left, three quiet actions right ─── */}
        <nav className="sticky top-0 z-50 bg-surface-dark/90 backdrop-blur-xl border-b border-hairline">
          <div className={`max-w-[630px] mx-auto ${showBack ? 'pl-1' : 'pl-4'} pr-1.5 h-[52px] flex items-center gap-1`}>
            {showBack && (
              <button
                type="button"
                onClick={() => goBack(parentOf(router.pathname))}
                className="top-action flex-shrink-0"
                aria-label="Back"
              >
                <ChevronLeft className="w-[26px] h-[26px]" strokeWidth={2} />
              </button>
            )}
            <Link href="/" className="no-select min-w-0 mr-auto" aria-label="Be With Me, home">
              <span className="font-display text-[23px] font-bold tracking-[-0.035em] leading-none text-white whitespace-nowrap">
                Be With Me
              </span>
            </Link>

            <div className="flex items-center flex-shrink-0">
              {user ? (
                <>
                  {(user?.role === 'ADMIN' || user?.role === 'MODERATOR') && (
                    <Link href="/admin" className="top-action" aria-label="Admin">
                      <Shield className="w-[22px] h-[22px]" strokeWidth={1.8} />
                    </Link>
                  )}
                  <Link href="/search" className="top-action" aria-label="Search">
                    <Search className="w-[23px] h-[23px]" strokeWidth={1.8} />
                  </Link>
                  <NotificationBell />
                  <Link href="/messages" className="top-action" aria-label="Messages">
                    <Send className="w-[22px] h-[22px]" strokeWidth={1.8} />
                  </Link>
                </>
              ) : (
                <div className="flex items-center gap-2 pr-2.5">
                  <Link href="/auth/login" className="min-h-[44px] px-2 flex items-center text-[14px] font-semibold text-secondary hover:text-white transition-colors">
                    Log in
                  </Link>
                  <Link href="/auth/signup" className="q-btn q-btn-gold !min-h-[36px] !px-4">
                    Sign up
                  </Link>
                </div>
              )}
            </div>
          </div>
        </nav>

        {/* ─── Streak Banner (auto-shows on daily check-in) ─── */}
        <StreakBanner />

        {/* ─── Main content ─── */}
        <main className="pb-24">{children}</main>

        {/* ─── Legal Links ─── */}
        <div className="pb-28 border-t border-white/5 py-6 px-4">
          <div className="max-w-[630px] mx-auto flex flex-wrap items-center justify-center gap-4 text-xs text-decorative">
            <Link href="/terms" className="hover:text-primary transition-colors">Terms</Link>
            <span className="text-white/20">·</span>
            <Link href="/privacy" className="hover:text-primary transition-colors">Privacy</Link>
            <span className="text-white/20">·</span>
            <Link href="/safety" className="hover:text-primary transition-colors">Content Policy</Link>
            <span className="text-white/20">·</span>
            <Link href="/giveaway-rules" className="hover:text-primary transition-colors">Giveaway Rules</Link>
          </div>
          <p className="text-center text-[11px] text-white/20 mt-2">&copy; {new Date().getFullYear()} Be With Me</p>
        </div>

        {/* Bottom tab bar renders once in _app so it persists across tabs. */}
      </div>
    </div>
  );
}
