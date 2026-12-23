import { GiftArt } from '@/components/gift/GiftArt';
import { Face } from '@/components/ui/Face';
import type { Row } from '@/lib/spectacle/director';

/** Who is sending, and how many so far. Bottom left, never touchable. */
export function SenderCounts({ rows, extra, bottom }: { rows: Row[]; extra: number; bottom: number }) {
  if (!rows.length) return null;
  return (
    <ul aria-hidden className="absolute left-3 flex flex-col items-start gap-1.5" style={{ top: bottom, transform: 'translateY(-100%)' }}>
      {rows.map((r) => (
        <li key={r.key} data-testid="count" className="flex h-[34px] max-w-[200px] items-center gap-1.5 rounded-full bg-[rgb(7_6_14/.78)] pl-[3px] pr-3 text-[15px] font-semibold text-[#F6F2FF]">
          <Face hueKey={r.who} name={r.giver} src={r.avatar} size={28} />
          <span className="min-w-0 truncate">{r.giver}</span>
          <GiftArt id={r.type} size={22} />
          <span className="tabular-nums">{r.count.toLocaleString()}</span>
        </li>
      ))}
      {extra > 0 && <li className="rounded-full bg-[rgb(7_6_14/.78)] px-3 py-1 text-[13px] font-semibold text-[#F6F2FF]">and {extra} more</li>}
    </ul>
  );
}
