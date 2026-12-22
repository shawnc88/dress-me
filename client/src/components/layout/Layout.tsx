import Link from 'next/link';
import { ReactNode, useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import { ChevronLeft, Shield } from 'lucide-react';
import { goBack, isRootScreen, parentOf } from '@/lib/back';
import { NotificationBell } from '@/components/ui/NotificationBell';
import { StreakBanner } from '@/components/ui/StreakBanner';

interface LayoutProps {
  children: ReactNode;
  /** Name of the screen, in the header. Leave it out when the page has its own heading. */
  title?: string;
  /** One control at the right of the header, in place of the bell. */
  action?: ReactNode;
  /** Pinned above the tab bar: the screen's main button. */
  footer?: ReactNode;
}

/** The legal pages are the only ones that link to each other at the bottom. */
const LEGAL = [
  { href: '/terms', label: 'Terms' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/safety', label: 'Content policy' },
  { href: '/giveaway-rules', label: 'Giveaway rules' },
  { href: '/support', label: 'Support' },
];

/** Page frame for lists and forms: a 52px header, the page, and room for the tab bar. */
export function Layout({ children, title, action, footer }: LayoutProps) {
  const [user, setUser] = useState<any>(null);
  const router = useRouter();
  // Every screen that isn't a tab of its own gets a way back, top left.
  const root = isRootScreen(router.pathname);

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (stored) {
      try { setUser(JSON.parse(stored)); } catch {}
    }
  }, []);

  const staff = user?.role === 'ADMIN' || user?.role === 'MODERATOR';

  return (
    <div className="min-h-screen bg-ground">
      <header className="sticky top-0 z-50 border-b border-transparent bg-ground">
        <div className={`mx-auto flex h-[52px] max-w-[630px] items-center gap-1 pr-1.5 ${root ? 'pl-4' : 'pl-1'}`}>
          {!root && (
            <button type="button" onClick={() => goBack(parentOf(router.pathname))} className="top-action flex-none" aria-label="Back">
              <ChevronLeft className="h-[26px] w-[26px]" strokeWidth={1.9} />
            </button>
          )}
          {title ? (
            <h1 className="t-h2 mr-auto min-w-0 truncate text-primary">{title}</h1>
          ) : root ? (
            <Link href="/" className="t-h2 no-select mr-auto flex min-h-[44px] min-w-0 items-center text-primary" aria-label="Be With Me, home"><span className="truncate">Be With Me</span></Link>
          ) : (
            <span className="mr-auto" />
          )}

          <div className="flex flex-none items-center">
            {action}
            {root && user && staff && (
              <Link href="/admin" className="top-action" aria-label="Admin">
                <Shield className="h-[22px] w-[22px]" strokeWidth={1.9} />
              </Link>
            )}
            {root && user && !action && <NotificationBell />}
            {!user && !action && (
              <div className="flex items-center gap-1 pr-2.5">
                <Link href="/auth/login" className="flex min-h-[44px] items-center px-2.5 text-body font-semibold text-secondary">Log in</Link>
                <Link href="/auth/signup" className="q-btn q-btn-sm q-btn-quiet">Sign up</Link>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Shows by itself on the daily check-in. */}
      <StreakBanner />

      <main style={{ paddingBottom: `calc(var(--tabbar-h) + ${footer ? 96 : 28}px)` }}>{children}</main>

      {footer && (
        <div className="fixed inset-x-0 z-40 bg-ground" style={{ bottom: 'var(--tabbar-h)' }}>
          <div className="mx-auto max-w-[630px] px-4 py-3">{footer}</div>
        </div>
      )}

      {LEGAL.some((l) => l.href === router.pathname) && (
        <nav aria-label="Legal" className="mx-auto max-w-[630px] border-t border-hairline px-4 pt-3" style={{ paddingBottom: 'calc(var(--tabbar-h) + 28px)' }}>
          {LEGAL.filter((l) => l.href !== router.pathname).map((l) => (
            <Link key={l.href} href={l.href} className="flex min-h-[44px] items-center text-body text-secondary">{l.label}</Link>
          ))}
        </nav>
      )}
    </div>
  );
}
