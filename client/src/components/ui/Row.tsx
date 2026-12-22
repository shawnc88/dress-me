import Link from 'next/link';
import { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

interface RowProps {
  title: ReactNode;
  /** Second line, 15px secondary. */
  detail?: ReactNode;
  /** Right side, before the chevron: "$0.00", "On". */
  value?: ReactNode;
  /** Left side: a <Face>, an icon, a thumbnail. */
  leading?: ReactNode;
  /** Replaces the chevron: a small button or a switch. Its row is not a link then. */
  trailing?: ReactNode;
  href?: string;
  onClick?: () => void;
  /** Red title, for "Delete account" and the like. */
  danger?: boolean;
  /** Anchor for the walkthrough pointer. */
  guide?: string;
}

/** One line in a list, 64 high or more. Stack them directly: each draws its own hairline except the first. */
export function Row({ title, detail, value, leading, trailing, href, onClick, danger, guide }: RowProps) {
  const cls =
    'flex min-h-[64px] w-full items-center gap-3 border-t border-hairline py-2.5 text-left first:border-t-0';
  const body = (
    <>
      {leading}
      <span className="min-w-0 flex-1">
        <span className={`t-name block break-words ${danger ? 'text-live' : 'text-primary'}`}>{title}</span>
        {detail && <span className="block text-body text-secondary">{detail}</span>}
      </span>
      {value !== undefined && <span className="flex-none text-body tabular-nums text-secondary">{value}</span>}
      {trailing ?? ((href || onClick) && <ChevronRight aria-hidden className="h-5 w-5 flex-none text-tertiary" strokeWidth={1.9} />)}
    </>
  );
  const press = `${cls} transition-opacity duration-[90ms] active:opacity-60`;
  if (href) return <Link href={href} onClick={onClick} data-guide={guide} className={press}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} data-guide={guide} className={press}>{body}</button>;
  return <div data-guide={guide} className={cls}>{body}</div>;
}
