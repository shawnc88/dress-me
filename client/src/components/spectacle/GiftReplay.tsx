import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { portalRoot } from '@/components/touch/portalRoot';
import { useSheetDrag } from '@/components/touch/useSheetDrag';
import { lookOf, many, say, sentence } from '@/lib/spectacle/looks';
import type { Replay } from '@/lib/spectacle/replay';
import { GiftShow, type ShowHandle } from './GiftShow';

let n = 0;
/** A gift's celebration again, full screen. Only a picture: it sends, buys, counts and marks nothing. */
export default function GiftReplay({ gift, onClose }: { gift: Replay; onClose: () => void }) {
  const show = useRef<ShowHandle>(null), veil = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null);
  const [round, setRound] = useState(0);
  const H = typeof window === 'undefined' ? 844 : window.innerHeight, size = Math.min(240, H * 0.32);
  const { sheetProps } = useSheetDrag({ onClose, scrollRef: body, backdropRef: veil, closeAt: 96 });
  const close = useRef(onClose); close.current = onClose;
  const line = gift.line ?? sentence(say(gift.giftType, gift.count, gift.from ?? 'Someone', 'you'));
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('[data-close]')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close.current(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      e.stopPropagation(); // a sheet underneath would take the focus back
      const f = [...box.current.querySelectorAll<HTMLElement>('button')].filter((b) => b.tabIndex >= 0), last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); f[0].focus(); }
    };
    const gone = () => close.current();
    document.addEventListener('keydown', key, true);
    window.addEventListener('popstate', gone);
    return () => { document.removeEventListener('keydown', key, true); window.removeEventListener('popstate', gone); back?.focus?.(); };
  }, []);
  useEffect(() => {
    show.current?.push({ id: `replay ${++n}`, type: gift.giftType, count: gift.count, total: 0, giver: gift.from ?? '', who: 'replay' });
  }, [round, gift]);
  return createPortal(
    <div className="fixed inset-0 z-[100] text-white">
      <div ref={veil} className="absolute inset-0 bg-[#07060E]" style={{ opacity: 0.96 }} aria-hidden />
      <div {...sheetProps} role="dialog" aria-modal="true" aria-label={line} className="absolute inset-0 mx-auto max-w-[480px]">
        <div ref={box} className="absolute inset-0">
          <GiftShow key={round} ref={show} host="you" solo={{ size, y: H * 0.36, stay: true, banner: false }} />
          <div className="absolute inset-x-0 top-0 flex justify-end px-3" style={{ paddingTop: 'max(12px, env(safe-area-inset-top))' }}>
            <button data-close type="button" onClick={onClose} aria-label="Close" className="grid h-11 w-11 place-items-center rounded-full bg-[#1E1B2E] text-[22px]">&times;</button>
          </div>
          <div ref={body} className="absolute inset-x-0 bottom-0 px-5" style={{ paddingBottom: 'max(24px, env(safe-area-inset-bottom))' }}>
            <h2 className="mb-4 rounded-[18px] px-4 py-3 text-center font-display text-[30px] font-extrabold leading-[1.05] [overflow-wrap:anywhere]" style={{ background: `linear-gradient(90deg, ${lookOf(gift.giftType).banner.from}, ${lookOf(gift.giftType).banner.to})`, color: lookOf(gift.giftType).banner.ink }}>{line}</h2>
            {!!gift.facts?.length && <dl className="mb-4 space-y-2 rounded-[18px] bg-[#14111F] px-4 py-3">{gift.facts.map((f) => <div key={f.label} className="flex justify-between gap-4 text-[15px] leading-5"><dt className="text-white/75">{f.label}</dt><dd className="text-right font-semibold">{f.value}</dd></div>)}</dl>}
            <button type="button" onClick={() => setRound((r) => r + 1)} aria-label={`Play ${many(gift.giftType, 1)} again`} className="q-btn q-btn-lg q-btn-quiet w-full">Play again</button>
          </div>
        </div>
      </div>
    </div>, portalRoot());
}
