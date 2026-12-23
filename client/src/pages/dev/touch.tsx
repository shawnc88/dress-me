import Head from 'next/head';
import { useRef, useState } from 'react';
import type { GetStaticProps } from 'next';
import { DockablePiece, DragToDismiss, FloatingLive, GiftTurntable, HostStickers, LandedGifts, Pressable, PrizeInspector, PullToRefresh, ThrowToSend, useSheetDrag, type HostSticker, type LandedGift, type PrizeItem } from '@/components/touch';
import { GIFTS_BY_COST } from '@/lib/liveEffects/catalog';
import type { SendResult } from '@/lib/touch/sendMachine';

/** 404 in production. TOUCH_DEMO=1 allows a local production build for measuring, never on Vercel production. */
export const getStaticProps: GetStaticProps = async () =>
  process.env.NODE_ENV === 'production' && !(process.env.TOUCH_DEMO === '1' && process.env.VERCEL_ENV !== 'production') ? { notFound: true } : { props: {} };

const PRIZES: [string, PrizeItem, { label: string; value: string }[]][] = [
  ['Crown', { kind: 'gift', giftId: 'crown' }, [{ label: 'From', value: 'Sample sender' }, { label: 'Cost', value: '500' }]],
  ['Streak', { kind: 'streak', days: 7, reward: 'Sample reward text' }, []],
  ['Badge', { kind: 'badge', badge: 'streak_30' }, [{ label: 'Earned', value: 'Sample date' }]],
  ['Prize', { kind: 'prize', title: 'Sample prize', details: 'Sample details from the giveaway.', valueUsd: 50, endsAt: '2027-01-15T12:00:00Z' }, []],
];
const chip = 'min-h-[44px] rounded-full bg-[#1E1B2E] px-4 text-[14px] font-semibold text-white';

function Sheet({ onClose }: { onClose: () => void }) {
  const body = useRef<HTMLDivElement>(null), veil = useRef<HTMLDivElement>(null);
  const { sheetProps, handleProps } = useSheetDrag({ onClose, scrollRef: body, backdropRef: veil });
  return (
    <div className="fixed inset-0 z-[80]">
      <div ref={veil} className="absolute inset-0 bg-black/70" onClick={onClose} />
      <div {...sheetProps} data-testid="sheet" className="absolute inset-x-0 bottom-0 rounded-t-3xl bg-[#14111F]">
        <div {...handleProps} className="grid h-11 place-items-center"><i className="h-1 w-10 rounded" style={{ background: '#8a8894' }} /></div>
        <div ref={body} className="overflow-y-auto px-5" style={{ height: 320 }}>{Array.from({ length: 20 }, (_, i) => <p key={i} className="py-3">Sample row {i + 1}</p>)}</div>
        <button type="button" className={`${chip} m-4`} onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

/** The same decisions as the home pager in pages/index.tsx, to see which touches it gets. */
function PagerCheck() {
  const from = useRef<{ x: number; y: number } | null>(null);
  const [said, setSaid] = useState('nothing yet');
  return (
    <div data-testid="pager" className="flex items-center gap-4 rounded-2xl bg-[#14111F] p-4" style={{ touchAction: 'none' }}
      onTouchStart={(e) => { from.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; setSaid('waiting'); }}
      onTouchMove={(e) => {
        const f = from.current;
        if (!f || said !== 'waiting') return;
        const dx = Math.abs(e.touches[0].clientX - f.x), dy = Math.abs(e.touches[0].clientY - f.y);
        if (dx >= 8 || dy >= 8) setSaid(dx > dy * 1.2 ? 'sideways' : 'up or down');
      }}
      onTouchCancel={() => { from.current = null; setSaid('let go'); }}>
      <GiftTurntable giftId="diamond" label="Diamond" size={120} />
      <p className="text-[14px] text-white/75">Pager got: <b data-testid="pager-got">{said}</b></p>
    </div>
  );
}

export default function TouchDemo() {
  const stage = useRef<HTMLDivElement>(null), photoVeil = useRef<HTMLDivElement>(null);
  const [gift, setGift] = useState('crown');
  const [qty, setQty] = useState(1);
  const [mode, setMode] = useState<SendResult>('sent');
  const [calls, setCalls] = useState(0);
  const [ids, setIds] = useState<string[]>([]);
  const [wait, setWait] = useState(700);
  const [balance, setBalance] = useState(645);
  const [tray, setTray] = useState(true);
  const [tall, setTall] = useState(400);
  const [landed, setLanded] = useState<LandedGift[]>([]);
  const [prize, setPrize] = useState<number | null>(null);
  const [show, setShow] = useState<'' | 'sheet' | 'photo' | 'float' | 'stickers'>('');
  const [stickers, setStickers] = useState<HostSticker[]>([{ id: 'a', giftId: 'rose', x: 0.15, y: 0.4, scale: 1 }, { id: 'b', text: 'Sample line', x: 0.8, y: 0.68, scale: 1 }]);
  const [refreshed, setRefreshed] = useState(0);
  const g = GIFTS_BY_COST.find((x) => x.id === gift)!;
  const add = (giftId: string, quantity: number) => setLanded((l) => [...l, { id: `${Date.now()}-${l.length}`, giftId, quantity, senderName: 'Sample', at: Date.now() + l.length }]);
  return (
    <div className="min-h-screen bg-[#07060E] pb-24 text-white" style={{ maxWidth: 480, margin: '0 auto' }}>
      <Head><title>Touch demo</title><meta name="robots" content="noindex" /></Head>
      <div ref={stage} data-testid="stage" className="relative overflow-hidden" style={{ height: tall, background: '#2A2838', borderRadius: '0 0 28px 28px' }}>
        <p className="p-4 pt-6 text-[14px] text-white/75">Picture area (no video in the demo)</p>
        <LandedGifts items={landed} />
        {show === 'stickers' && <HostStickers items={stickers} editable onChange={setStickers} />}
        {show !== 'stickers' && (
          <DockablePiece id="demo-camera" label="Your camera" size={{ w: 88, h: 124 }} bounds={stage} insets={{ top: 40, bottom: 56 }}>
            <div className="grid h-full place-items-center text-[13px]" style={{ background: '#3B3750' }}>Your camera</div>
          </DockablePiece>
        )}
      </div>
      <main className="px-4 pt-3">
        <p className="text-[14px] text-white/75">Demo, nothing is charged. Sends: <b data-testid="calls">{calls}</b>, different attempt ids: <b data-testid="ids">{new Set(ids).size}</b></p>
        {tray && <ThrowToSend gift={{ id: g.id, label: g.label, unitCost: g.cost, quantity: qty }} currency="coins" balance={balance} recipientId="demo" stageRef={stage}
          onSend={async (a) => { setCalls((n) => n + 1); setIds((l) => [...l, a.attemptId]); await new Promise((r) => setTimeout(r, wait)); if (mode === 'sent') add(a.giftId, a.quantity); return mode; }} />}
        <div className="mt-4 flex flex-wrap gap-2">
          {GIFTS_BY_COST.map((x) => <Pressable key={x.id} className={chip} aria-pressed={x.id === gift} style={x.id === gift ? { boxShadow: 'inset 0 0 0 2px #F5C044' } : undefined} onClick={() => setGift(x.id)}>{x.label}</Pressable>)}
          <button type="button" className={chip} onClick={() => setQty((q) => (q === 1 ? 2 : 1))}>Quantity {qty}</button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {(['sent', 'failed', 'unknown'] as const).map((m) => <button key={m} type="button" className={chip} aria-pressed={m === mode} style={m === mode ? { boxShadow: 'inset 0 0 0 2px #fff' } : undefined} onClick={() => setMode(m)}>Result: {m}</button>)}
          {[0, 60, 150, 700, 5000, 17000].map((n) => <button key={n} type="button" className={chip} aria-pressed={n === wait} style={n === wait ? { boxShadow: 'inset 0 0 0 2px #fff' } : undefined} onClick={() => setWait(n)}>Reply {n} ms</button>)}
          <button type="button" className={chip} onClick={() => setTray(!tray)}>{tray ? 'Close tray' : 'Open tray'}</button>
          <button type="button" className={chip} onClick={() => setBalance(balance === 645 ? 10 : 645)}>Balance {balance}</button>
          <button type="button" className={chip} onClick={() => setTall(tall === 400 ? 220 : 400)}>Picture {tall}</button>
          <button type="button" className={chip} onClick={() => ['heart', 'rose', 'crown', 'diamond', 'outfit'].forEach((id, i) => add(id, i === 1 ? 10 : 1))}>Land 5 samples</button>
          {(['sheet', 'photo', 'float', 'stickers'] as const).map((s) => <button key={s} type="button" className={chip} onClick={() => setShow(show === s ? '' : s)}>Show {s}</button>)}
          {PRIZES.map(([n], i) => <button key={n} type="button" className={chip} onClick={() => setPrize(i)}>Inspect {n}</button>)}
        </div>
        <h2 className="mt-8 font-display text-[28px] font-extrabold">One gift</h2>
        <div data-testid="turn" className="grid place-items-center py-4"><GiftTurntable giftId={gift} label={g.label} size={240} buttons /></div>
        <h2 className="mb-2 font-display text-[28px] font-extrabold">Inside a pager</h2>
        <PagerCheck />
        <h2 className="mb-2 mt-8 font-display text-[28px] font-extrabold">Pull the list</h2>
        <div data-testid="pull"><PullToRefresh atTop={() => true} onRefresh={async () => { await new Promise((r) => setTimeout(r, 500)); setRefreshed((n) => n + 1); }}>
          <div className="rounded-2xl bg-[#14111F] p-4">{[1, 2, 3, 4].map((n) => <p key={n} className="py-3">Sample row {n}. Refreshed {refreshed} times</p>)}</div>
        </PullToRefresh></div>
      </main>
      {show === 'sheet' && <Sheet onClose={() => setShow('')} />}
      {show === 'float' && <FloatingLive creatorName="Sample" onReturn={() => setShow('')} onClose={() => setShow('')}><div className="h-full" style={{ background: '#3B3750' }} /></FloatingLive>}
      {show === 'photo' && (
        <div className="fixed inset-0 z-[80] grid place-items-center">
          <div ref={photoVeil} className="absolute inset-0 bg-[#07060E]" />
          <DragToDismiss onDismiss={() => setShow('')} backdropRef={photoVeil}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img data-testid="photo" src="/gifts/thumbs/diamond.png" alt="Diamond" width={320} draggable={false} />
          </DragToDismiss>
          <button type="button" className={`${chip} absolute right-4 top-4`} onClick={() => setShow('')}>Close</button>
        </div>
      )}
      {prize !== null && <PrizeInspector open onClose={() => setPrize(null)} item={PRIZES[prize][1]} facts={PRIZES[prize][2]} />}
    </div>
  );
}
