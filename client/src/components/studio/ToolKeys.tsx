import Link from 'next/link';
import { GiftArt } from '@/components/gift/GiftArt';
import type { Hue } from '@/lib/hue';
import { arrange } from '@/lib/studio/keys';

export interface ToolKey {
  id: string; name: string; hue: Hue | 'green';
  /** One real figure or fact, or nothing. */
  value?: string | number;
  href?: string; onClick?: () => void; wide?: boolean;
  /** A gift's picture in the corner, where it belongs to the job. */
  art?: string;
}

/** The studio's tools as big flat keys, two across. */
export function ToolKeys({ keys }: { keys: ToolKey[] }) {
  return (
    <nav aria-label="Your tools" className="grid grid-cols-2 gap-2 max-[319px]:grid-cols-1 px-4 pt-6">
      {arrange(keys).map((k, i, all) => {
        const before = all.slice(0, i).filter((x) => !x.wide).length;
        const wide = k.wide || (i === all.length - 1 && before % 2 === 0);
        const cls = `on-field no-select relative flex min-h-[104px] min-w-0 flex-col items-start justify-between gap-2 rounded-2xl px-3.5 py-3.5 text-left transition-opacity duration-[90ms] active:opacity-85 ${wide ? 'min-[320px]:col-span-2' : ''}`;
        const body = (
          <>
            <span className="t-key max-w-full break-words">{k.name}</span>
            {k.value !== undefined && <span className={`max-w-full break-words text-body tabular-nums ${k.art ? 'pr-14' : ''}`}>{k.value}</span>}
            {k.art && <GiftArt id={k.art} size={50} className="pointer-events-none absolute bottom-2 right-2" />}
          </>
        );
        if (k.href) return <Link key={k.id} href={k.href} data-hue={k.hue} className={cls}>{body}</Link>;
        return k.onClick
          ? <button key={k.id} type="button" onClick={k.onClick} data-hue={k.hue} className={cls}>{body}</button>
          : <div key={k.id} data-hue={k.hue} className={cls}>{body}</div>;
      })}
    </nav>
  );
}
