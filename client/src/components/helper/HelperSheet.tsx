import { FormEvent, ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ArrowUp, Mic, Square } from 'lucide-react';
import { BirthDateSheet } from '@/components/age/BirthDateSheet';
import { SwitchRow, TitleField } from '@/components/creator/ScheduleEditor';
import { GiftArt } from '@/components/gift/GiftArt';
import { FitText } from '@/components/ui/FitText';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { ageStepFor, type AgeStep } from '@/lib/birthDate';
import type { moneyOf } from '@/lib/creatorMoney';
import { currencyAmount } from '@/lib/currency';
import { giveTitle } from '@/lib/helper/handoff';
import { useAloud, useTalking } from '@/lib/helper/speech';
import { CANT, START, answer, giftsFor, hear, tap, type Period, type Pick, type Talk } from '@/lib/helper/talk';
import { asReading } from '@/lib/helper/understood';
import { dollars } from '@/lib/money';
import { formatShow, toShow, type Show } from '@/lib/shows';
import { addUp } from '@/lib/studio/calc';
import { countWords } from '@/lib/studio/pieces';
import { apiFetch } from '@/utils/api';
import { haptic } from '@/utils/native';

interface HelperSheetProps {
  open: boolean;
  onClose: () => void;
  name: string;
  /** The same figures as the top of the studio. Undefined while they load. */
  money: ReturnType<typeof moneyOf> | null | undefined;
  moneyFailed: boolean;
  onRetryMoney: () => void;
  /** The show that is on air now. */
  liveId?: string;
  onBooked: (show: Show) => void;
}

const EXAMPLES: { say: string; hue: string }[] = [
  { say: 'Schedule a live for Friday at 8', hue: 'blue' },
  { say: 'Go live now', hue: 'ember' },
  { say: 'How much did I make this week?', hue: 'green' },
  { say: 'How many roses to make $50?', hue: 'pink' },
];

interface Earned { cents: number; heldCents: number }
type Saving = { state: 'saving' } | { state: 'done'; at: number; title: string; weekly: boolean } | { state: 'error'; text: string };

const pressId = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};
const zoneName = (at: number) => new Intl.DateTimeFormat(undefined, { timeZoneName: 'long' }).formatToParts(new Date(at)).find((p) => p.type === 'timeZoneName')?.value ?? '';
/** "8:00 PM on Friday, Dec 25", for a voice and for the finished line. */
const whenWords = (at: number, weekly: boolean) => {
  const w = formatShow(new Date(at).toISOString());
  return weekly ? `every ${w.day.split(',')[0]} at ${w.time}, from ${w.short}` : `${w.day} at ${w.time}`;
};

/** Say it or type it, see what is about to happen, and tap yes. */
export default function HelperSheet({ open, onClose, name, money, moneyFailed, onRetryMoney, liveId, onBooked }: HelperSheetProps) {
  const router = useRouter();
  const id = useId();
  const [talk, setTalk] = useState<Talk>(START);
  const [said, setSaid] = useState('');
  const [text, setText] = useState('');
  const [title, setTitle] = useState(''); // on the card, where it can be put right by hand
  const [earned, setEarned] = useState<Earned | 'failed' | null>(null);
  const [saving, setSaving] = useState<Saving | null>(null);
  const [age, setAge] = useState<AgeStep | null>(null);
  const [smart, setSmart] = useState(false);
  const [thinking, setThinking] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const turnNo = useRef(0); // an answer that comes back late belongs to an earlier question
  const press = useRef({ of: '', id: '' });
  const aloud = useAloud();
  const turn = talk.turn;
  const opts = { name };

  useEffect(() => {
    if (!open) return;
    apiFetch<{ smart: boolean }>('/api/helper').then((d) => setSmart(d.smart === true)).catch(() => setSmart(false));
  }, [open]);

  const loadEarned = useCallback((p: Period) => {
    const mine = turnNo.current;
    setEarned(null);
    apiFetch<Earned>(`/api/helper/earned?from=${encodeURIComponent(new Date(p.from).toISOString())}&to=${encodeURIComponent(new Date(p.to).toISOString())}`)
      .then((d) => { if (mine === turnNo.current) setEarned(d); })
      .catch(() => { if (mine === turnNo.current) setEarned('failed'); });
  }, []);

  const show = useCallback((next: Talk) => {
    turnNo.current++;
    setTalk(next);
    setSaving(null);
    setThinking(false);
    if (next.turn.kind === 'schedule' || next.turn.kind === 'golive') setTitle(next.turn.title);
    if (next.turn.kind === 'earned') loadEarned(next.turn.period);
    // A question that has to be typed or said keeps the keyboard; an answer needs the room.
    if (!(next.turn.kind === 'ask' && (next.turn.want === 'title' || next.turn.want === 'time'))) input.current?.blur();
    requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start' }));
  }, [loadEarned]);

  const submit = useCallback(async (words: string) => {
    const line = words.trim();
    if (!line || saving?.state === 'saving') return;
    const now = new Date();
    // What was put right by hand on the card is kept when the day or time is changed by voice.
    const from: Talk = talk.turn.kind === 'schedule' && talk.draft && title.trim() ? { ...talk, draft: { ...talk.draft, title: title.trim() } } : talk;
    const next = hear(saving?.state === 'done' ? START : from, line, now, opts);
    setSaid(line);
    setText('');
    show(next);
    if (next.turn.kind !== 'unsure' || !smart) return;
    const mine = turnNo.current;
    setThinking(true);
    const pad = (n: number) => String(n).padStart(2, '0');
    try {
      const d = await apiFetch('/api/helper/read', {
        method: 'POST',
        body: JSON.stringify({
          words: line.slice(0, 300),
          now: {
            date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
            weekday: new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(now),
          },
        }),
      });
      if (mine === turnNo.current) show(answer(asReading(d.understood), new Date(), opts));
    } catch { if (mine === turnNo.current) setThinking(false); }
  }, [talk, saving, smart, title, show, name]); // eslint-disable-line react-hooks/exhaustive-deps

  const talking = useTalking({ onText: setText, onDone: submit });
  const { quit } = talking;
  const { hush } = aloud;
  useEffect(() => { if (!open) { quit(); hush(); } }, [open, quit, hush]);

  const pick = (p: Pick, label: string) => { haptic('light'); setSaid(label); show(tap(talk, p, new Date(), opts)); };
  const startOver = () => { turnNo.current++; setTalk(START); setSaid(''); setText(''); setSaving(null); setThinking(false); };
  const close = () => { onClose(); if (saving?.state === 'done') startOver(); };

  async function book() {
    if (turn.kind !== 'schedule' || saving?.state === 'saving' || saving?.state === 'done') return;
    const name = title.trim();
    if (!name) { setSaving({ state: 'error', text: 'Give your show a title first.' }); titleRef.current?.focus(); return; }
    if (turn.at < Date.now() + 60_000) { setSaving({ state: 'error', text: 'That time has gone while we were talking. Say a later one.' }); return; }
    // The same card keeps the same id, so however often this is sent it is one show.
    const of = `${turn.at}|${turn.weekly}|${name}`;
    if (press.current.of !== of) press.current = { of, id: pressId() };
    setSaving({ state: 'saving' });
    try {
      const data = await apiFetch<{ stream: any }>('/api/streams', {
        method: 'POST',
        body: JSON.stringify({ title: name, scheduledFor: new Date(turn.at).toISOString(), recurrenceRule: turn.weekly ? 'weekly' : undefined, ingestMode: 'rtmp', attemptId: press.current.id }),
      });
      haptic('medium');
      setSaving({ state: 'done', at: turn.at, title: name, weekly: turn.weekly });
      onBooked({ ...toShow(data.stream), title: name, scheduledFor: new Date(turn.at).toISOString(), weekly: turn.weekly });
    } catch (err: any) {
      const step = ageStepFor(err?.code);
      if (step) { setSaving(null); setAge(step); return; }
      if (err?.code === 'SHOW_GONE') press.current = { of: '', id: '' };
      setSaving({ state: 'error', text: err?.statusCode && err.statusCode < 500 ? err.message : "We can't tell if that was booked. Tap yes again. It will not be booked twice." });
    }
  }

  // ── What the answer says, for the screen reader and for the phone's voice ──
  const asked = turn.kind === 'ask' ? `${turn.again ? "I didn't get that. " : ''}${turn.say}` : '';
  const need = turn.kind === 'need' && money ? giftsFor(turn.gift, turn.dollars, money.rate) : 0;
  const worth = turn.kind === 'worth' ? addUp(turn.tally, money?.rate) : null;
  const spoken = saving?.state === 'done' ? `Booked. ${saving.title}, ${whenWords(saving.at, saving.weekly)}.`
    : saving?.state === 'error' ? saving.text
      : thinking ? ''
        : turn.kind === 'ask' ? asked
          : turn.kind === 'schedule' ? `${turn.title}, ${whenWords(turn.at, turn.weekly)}. Tap yes to schedule it.`
            : turn.kind === 'golive' ? (liveId ? "You're live right now." : 'Tap to open your go-live screen.')
              : turn.kind === 'earned' ? (earned === 'failed' ? "I can't get your earnings right now." : earned ? `${turn.period.label}, ${turn.period.span}: ${dollars(earned.cents / 100)} from gifts.${earned.heldCents ? ` ${dollars(earned.heldCents / 100)} of it is still on hold.` : ''}` : '')
                : turn.kind === 'balance' ? (money ? `${dollars(money.availableUsd)} available.${money.held ? ` ${dollars(money.heldUsd)} on hold.` : ''}` : moneyFailed ? "I can't get your balance right now." : '')
                  : turn.kind === 'need' ? (need ? `${countWords(turn.gift, need)} bring you ${dollars(turn.dollars)}. This is an estimate.` : '')
                    : turn.kind === 'worth' ? (worth?.usd ? `${worth.usd}. This is an estimate.` : '')
                      : turn.kind === 'no' ? turn.say : turn.kind === 'unsure' ? CANT : '';
  const { on: voiceOn, speak } = aloud;
  const last = useRef('');
  useEffect(() => {
    if (!open || !voiceOn || !spoken || spoken === last.current) { last.current = spoken; return; }
    last.current = spoken;
    speak(spoken);
  }, [open, voiceOn, spoken, speak]);

  const onSubmit = (e: FormEvent) => { e.preventDefault(); submit(text); };

  // ── The answer ──
  let body: ReactNode;
  const examples = (
    <div role="group" aria-label="Things you can say" className="grid gap-2">
      {EXAMPLES.map((x) => (
        <button key={x.say} type="button" data-hue={x.hue} onClick={() => { haptic('light'); submit(x.say); }} className="on-field no-select min-h-[54px] rounded-2xl px-4 py-3 text-left text-[17px] font-semibold leading-[22px] transition-opacity duration-[90ms] active:opacity-85">
          {x.say}
        </button>
      ))}
    </div>
  );

  if (thinking) body = <p role="status" className="t-h2 py-6">One moment</p>;
  else if (saving?.state === 'done') {
    body = (
      <div data-hue="blue" className="on-field rounded-[20px] px-4 pb-4 pt-5">
        <h3 className="t-h1">Booked</h3>
        <p className="t-name mt-3 break-words">{saving.title}</p>
        <p className="mt-1 text-body">{whenWords(saving.at, saving.weekly).replace(/^e/, 'E')}</p>
        <div className="mt-5 flex flex-wrap gap-2.5">
          <button type="button" onClick={startOver} className="q-btn q-btn-quiet q-btn-lg flex-1">Something else</button>
          <button type="button" onClick={close} className="q-btn q-btn-gold q-btn-lg flex-1">Done</button>
        </div>
      </div>
    );
  } else {
    switch (turn.kind) {
      case 'start':
        body = <><p className="pb-3 text-body text-secondary">Nothing happens until you tap yes.</p>{examples}</>;
        break;
      case 'ask':
        body = (
          <>
            {turn.again && <p className="pb-1 text-body text-secondary">I didn&apos;t get that.</p>}
            <h3 className="t-h1 pb-4 text-balance">{turn.say}</h3>
            {turn.want === 'time' && <p className="text-body text-secondary">Like &quot;7 PM&quot; or &quot;half past eight at night&quot;.</p>}
            <div className="flex flex-wrap gap-2">
              {turn.chips.map((c) => (
                <button key={c.label} type="button" onClick={() => pick(c.pick, c.label)} className="flex min-h-[52px] max-w-full items-center gap-2 rounded-full bg-ink-800 px-5 text-left text-[17px] font-semibold active:opacity-60">
                  {'gift' in c.pick && <GiftArt id={c.pick.gift} size={32} className="-ml-2" />}<span className="min-w-0 break-words">{c.label}</span>
                </button>
              ))}
            </div>
          </>
        );
        break;
      case 'schedule': {
        const w = formatShow(new Date(turn.at).toISOString());
        const err = saving?.state === 'error' ? saving.text : '';
        body = (
          <>
            <div data-hue="blue" className="on-field rounded-[20px] px-4 pb-4 pt-4">
              <TitleField value={title} onChange={(v) => { setTitle(v); if (saving?.state === 'error') setSaving(null); }} placeholder="Name your show" sizes={[34, 28, 24]} inputRef={titleRef} errorId={err && !title.trim() ? `${id}-e` : undefined} />
              <p className="t-h2 mt-3">{turn.weekly ? `Every ${w.day.split(',')[0]}, from ${w.short}` : w.day}</p>
              <div className="mt-3 flex items-end gap-2">
                <FitText max={76} min={48}><span className="t-show">{w.hour}<i className="clock-colon" />{w.minute}{w.period && <span className="ml-[.12em] text-[.5em]">{w.period}</span>}</span></FitText>
              </div>
              <p className="mt-3 text-body">{zoneName(turn.at)}{turn.twice ? '. The clocks go back that night. This is the first time it is that hour.' : ''}</p>
              {err && <p id={`${id}-e`} role="alert" className="mt-3 text-body font-semibold">{err}</p>}
              <button type="button" onClick={book} aria-busy={saving?.state === 'saving' || undefined} className="q-btn q-btn-gold q-btn-lg mt-4 w-full">{saving?.state === 'saving' ? 'Booking it' : 'Yes, schedule it'}</button>
            </div>
            {turn.also && <p className="pt-3 text-body">I can only book the show. I can&apos;t post or message anyone for you.</p>}
            <p className="pt-3 text-body text-secondary">Not right? Say &quot;make it 9&quot; or &quot;Saturday instead&quot;.</p>
          </>
        );
        break;
      }
      case 'golive':
        body = liveId ? (
          <>
            <h3 className="t-h1 pb-4">You&apos;re live right now</h3>
            <Link href={`/stream/${liveId}`} className="q-btn q-btn-gold q-btn-lg w-full">See your room</Link>
          </>
        ) : (
          <>
            <div data-hue="ember" className="on-field rounded-[20px] px-4 pb-4 pt-4">
              <TitleField value={title} onChange={setTitle} placeholder="Name your show" sizes={[34, 28, 24]} />
              <p className="mt-3 text-body">This opens your camera so you can get ready. You&apos;re not live until you tap Go live there.</p>
              <button type="button" onClick={() => { haptic('light'); giveTitle(title.trim()); router.push('/dashboard/go-live'); }} className="q-btn q-btn-gold q-btn-lg mt-4 w-full">Open the go-live screen</button>
            </div>
            {turn.also && <p className="pt-3 text-body">I can only open the screen. I can&apos;t post or message anyone for you.</p>}
          </>
        );
        break;
      case 'earned':
        body = earned === 'failed' ? (
          <>
            <h3 className="t-h2">Can&apos;t get your earnings right now</h3>
            <p className="pb-4 pt-1 text-body text-secondary">Your money is safe.</p>
            <button type="button" onClick={() => loadEarned(turn.period)} className="q-btn q-btn-quiet q-btn-lg">Try again</button>
          </>
        ) : (
          <Money figure={earned ? dollars(earned.cents / 100) : null} label={turn.period.label} detail={turn.period.span.replace(/^s/, 'S')}>
            {earned && <p className="mt-3 text-body">{!earned.heldCents ? '' : earned.heldCents === earned.cents ? 'All of it is still on hold. ' : `${dollars(earned.heldCents / 100)} of it is still on hold. `}Gifts only. Memberships are not counted here.</p>}
            <Link href="/dashboard/earnings" className="q-btn q-btn-quiet q-btn-lg mt-4 w-full">Open Earnings</Link>
          </Money>
        );
        break;
      case 'balance':
        body = moneyFailed && !money ? (
          <>
            <h3 className="t-h2">Can&apos;t get your balance right now</h3>
            <p className="pb-4 pt-1 text-body text-secondary">Your money is safe.</p>
            <button type="button" onClick={onRetryMoney} className="q-btn q-btn-quiet q-btn-lg">Try again</button>
          </>
        ) : (
          <Money figure={money ? dollars(money.availableUsd) : null} label="Available">
            {!!money?.held && <p className="mt-2 text-body">{dollars(money.heldUsd)} more is on hold.</p>}
            <Link href="/dashboard/earnings" className="q-btn q-btn-quiet q-btn-lg mt-4 w-full">Open Earnings</Link>
          </Money>
        );
        break;
      case 'need': case 'worth': {
        const tally = turn.kind === 'worth' ? turn.tally : { [turn.gift]: need };
        const { threads, usd } = addUp(tally, money?.rate);
        body = !money ? (
          <>
            <h3 className="t-h2">{moneyFailed ? "Can't work that out right now" : 'One moment'}</h3>
            {moneyFailed && <button type="button" onClick={onRetryMoney} className="q-btn q-btn-quiet q-btn-lg mt-4">Try again</button>}
          </>
        ) : (
          <Money figure={turn.kind === 'need' ? need.toLocaleString('en-US') : usd} label={turn.kind === 'need' ? `${countWords(turn.gift, need).replace(/^\S+ /, '')} to make ${dollars(turn.dollars)}` : Object.entries(tally).map(([g, n]) => countWords(g, n)).join(' and ')}
            art={Object.keys(tally)[0]}>
            <p className="mt-3 text-body">
              An estimate, not your balance. {currencyAmount(threads)} at {money.rate} to the dollar{turn.kind === 'need' ? ` comes to ${usd}` : ''}.
              {turn.kind === 'need' && turn.more ? ' This counts from zero, not from what you already have.' : ''}{tally.halo ? ' Plus members send the Halo.' : ''}
            </p>
          </Money>
        );
        break;
      }
      case 'no':
        body = (
          <>
            <h3 className="t-h2 pb-4 text-balance">{turn.say}</h3>
            {turn.link && <Link href={turn.link.href} className="q-btn q-btn-gold q-btn-lg w-full">{turn.link.label}</Link>}
            {turn.examples && <><p className="pb-3 text-body text-secondary">You can say:</p>{examples}</>}
          </>
        );
        break;
      case 'unsure':
        body = <><h3 className="t-h2 pb-1">{CANT}</h3><p className="pb-3 text-body text-secondary">You can say:</p>{examples}</>;
    }
  }

  const busy = talking.listening;
  return (
    <>
      <GlassBottomSheet open={open && !age} onClose={close} title="What do you need?" maxHeight="92vh" keepsText locked={saving?.state === 'saving'}
        footer={(
          <form onSubmit={onSubmit} className="pt-1">
            <label htmlFor={`${id}-t`} className="flex items-center gap-1.5 pb-2 text-body">
              {busy ? 'Listening. Your browser turns it into words.' : talking.problem || (talking.able ? 'Tap the microphone and talk, or type' : <><Mic aria-hidden className="h-[18px] w-[18px] flex-none" strokeWidth={2} />Tap here, then your keyboard&apos;s microphone</>)}
            </label>
            <div className="flex items-center gap-2">
              <input
                id={`${id}-t`} ref={input} type="text" value={text} maxLength={300} enterKeyHint="send" autoComplete="off" autoCapitalize="sentences"
                placeholder={busy ? 'Go ahead' : 'Say it or type it'} readOnly={busy}
                onFocus={() => { hush(); talking.clear(); }}
                onChange={(e) => setText(e.target.value)}
                className="input-field min-w-0 flex-1 !min-h-[52px] !bg-ink-800"
              />
              {text.trim() && !busy ? (
                <button type="submit" aria-label="Send" onMouseDown={(e) => e.preventDefault() /* keeps the keyboard up for the next question */} className="q-btn q-btn-gold !h-[52px] !w-[52px] flex-none !rounded-full !p-0"><ArrowUp aria-hidden className="h-6 w-6" strokeWidth={2.4} /></button>
              ) : talking.able ? (
                <button type="button" aria-label={busy ? 'Stop listening' : 'Talk'} aria-pressed={busy} onClick={() => { haptic('light'); if (busy) talking.finish(); else { hush(); setText(''); talking.start(); } }}
                  className={`q-btn !h-[52px] !w-[52px] flex-none !rounded-full !p-0 ${busy ? 'q-btn-live' : 'q-btn-gold'}`}>
                  {busy ? <Square aria-hidden className="h-5 w-5 fill-current" /> : <Mic aria-hidden className="h-6 w-6" strokeWidth={2.2} />}
                </button>
              ) : null}
            </div>
          </form>
        )}>
        <div ref={top} style={{ minHeight: 'min(46vh, 380px)' }}>
          {/* A card already says it all, and on a small phone its button needs the room. */}
          {said && turn.kind !== 'schedule' && turn.kind !== 'golive' && <div className="pb-3"><p className="line-clamp-2 break-words text-body text-secondary">You said: {said}</p></div>}
          {body}
          <p aria-live="polite" className="sr-only">{spoken}</p>
          {aloud.able && <div className="pt-3"><SwitchRow title="Read answers aloud" on={aloud.on} onToggle={aloud.toggle} /></div>}
          {smart && <p className="pb-2 text-label text-secondary">When this isn&apos;t clear, your words are read by Claude, from Anthropic. Your name and earnings are not sent.</p>}
        </div>
      </GlassBottomSheet>
      <BirthDateSheet step={age} doing="plan a show" onClose={() => setAge(null)} onDone={() => { setAge(null); book(); }} />
    </>
  );
}

/** One figure, in the color of money. */
function Money({ figure, label, detail, art, children }: { figure: string | null; label: string; detail?: string; art?: string; children?: ReactNode }) {
  return (
    <div data-hue="green" className="on-field relative rounded-[20px] px-4 pb-4 pt-6">
      {art && <GiftArt id={art} size={64} className="absolute right-3 top-3" />}
      <div className={art ? 'pr-20' : ''}>
        {figure === null ? <p role="status" aria-label="Loading" className="h-[56px]" /> : <FitText max={72} min={36}><span className="t-show">{figure}</span></FitText>}
      </div>
      <h3 className="t-name mt-4">{label}</h3>
      {detail && <p className="text-body">{detail}</p>}
      {children}
    </div>
  );
}
