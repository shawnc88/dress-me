import { KeyboardEvent, ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react';
import { BirthDateSheet } from '@/components/age/BirthDateSheet';
import { FitText } from '@/components/ui/FitText';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { ageStepFor, type AgeStep } from '@/lib/birthDate';
import { CATEGORIES } from '@/lib/categories';
import { formatShow, toShow, type Show } from '@/lib/shows';
import { apiFetch } from '@/utils/api';
import { personHue } from '@/lib/hue';
import { getStoredUser } from '@/utils/authUser';
import { haptic } from '@/utils/native';

const useIsoLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const MIN = 60_000;
/** How far ahead a show has to be booked. */
const LEAD_MIN = 10;

// ── The parts Set up shares: a big title you type on the picture, and Options ──

interface TitleFieldProps {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  /** Font sizes to try, largest first. The first that fits two lines wins. */
  sizes?: number[];
  /** Id of the message that says what is wrong. */
  errorId?: string;
  guide?: string;
  inputRef?: React.RefObject<HTMLTextAreaElement>;
}

/** A show's title, typed where it will be read. Shrinks after two lines. */
export function TitleField({ value, onChange, placeholder, sizes = [54, 44, 36, 30], errorId, guide, inputRef }: TitleFieldProps) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? own;
  const id = useId();
  const key = sizes.join();

  useIsoLayout(() => {
    const fit = () => {
      const el = ref.current;
      if (!el || !el.clientWidth) return;
      const list = key.split(',').map(Number);
      for (const size of list) {
        const line = Math.round(size * 0.96);
        el.style.fontSize = `${size}px`;
        el.style.lineHeight = `${line}px`;
        el.style.letterSpacing = size > 44 ? '-.02em' : '.005em'; // tight only when large
        el.style.height = '0px';
        const need = el.scrollHeight;
        el.style.height = `${need}px`;
        if (need <= line * 2 + 10 || size === list[list.length - 1]) break;
      }
    };
    fit();
    document.fonts?.ready.then(fit).catch(() => {});
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [value, key, placeholder]);

  return (
    <div>
      <label htmlFor={id} className="sr-only">Title</label>
      <textarea
        id={id}
        ref={ref}
        rows={1}
        value={value}
        maxLength={100}
        placeholder={placeholder}
        data-guide={guide}
        enterKeyHint="done"
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        onChange={(e) => onChange(e.target.value.replace(/\s*\n\s*/g, ' '))}
        onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
        className="t-title-input block w-full resize-none overflow-hidden bg-transparent p-0 pb-1 text-[#fff] caret-gold-400 outline-none placeholder:text-[#fff] placeholder:opacity-80"
      />
    </div>
  );
}

export interface ShowOptions { category: string; description: string }

/** Category, description, and "this is a class". The same sheet for going live now and for later. */
export function ShowOptionsSheet({ open, onClose, value, onChange }: {
  open: boolean; onClose: () => void; value: ShowOptions; onChange: (v: ShowOptions) => void;
}) {
  const id = useId();
  const isClass = value.category === 'education';
  return (
    <GlassBottomSheet open={open} onClose={onClose} title="Options" maxHeight="86vh" keepsText>
      <div className="space-y-5 pb-2">
        <SwitchRow
          title="This is a class"
          detail="It also shows up under Classes."
          on={isClass}
          onToggle={() => onChange({ ...value, category: isClass ? '' : 'education' })}
        />
        <fieldset>
          <legend className="t-name pb-2.5">Category</legend>
          <div className="flex flex-wrap gap-2">
            {CATEGORIES.map((c) => {
              const on = value.category === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange({ ...value, category: on ? '' : c.id })}
                  className={`min-h-[44px] rounded-full px-4 text-body font-medium active:opacity-60 ${on ? 'bg-[rgb(var(--fg))] text-ground' : 'bg-ink-800 text-primary'}`}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </fieldset>
        <div>
          <label htmlFor={`${id}-d`} className="t-name block pb-2">Description</label>
          <textarea
            id={`${id}-d`}
            rows={3}
            maxLength={500}
            value={value.description}
            onChange={(e) => onChange({ ...value, description: e.target.value })}
            placeholder="What will happen, and who it's for"
            className="input-field resize-none !bg-ink-800"
          />
        </div>
        <button type="button" onClick={onClose} className="q-btn q-btn-quiet q-btn-lg w-full">Done</button>
      </div>
    </GlassBottomSheet>
  );
}

/** One setting that is on or off. The whole row is the target. */
export function SwitchRow({ title, detail, on, onToggle, disabled }: {
  title: string; detail?: ReactNode; on: boolean; onToggle: () => void; disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => { haptic('light'); onToggle(); }}
      className="flex min-h-[64px] w-full items-center gap-3 py-2 text-left transition-opacity duration-[90ms] active:opacity-60"
    >
      <span className="min-w-0 flex-1">
        <span className="t-name block text-primary">{title}</span>
        {detail && <span className="block text-body text-secondary">{detail}</span>}
      </span>
      <span aria-hidden className={`relative h-[31px] w-[51px] flex-none rounded-full transition-colors duration-150 ${on ? 'bg-gold-400' : 'bg-ink-600'}`}>
        <span className={`absolute left-0.5 top-0.5 h-[27px] w-[27px] rounded-full transition-transform duration-150 motion-reduce:transition-none ${on ? 'translate-x-5 bg-[rgb(7_6_14)]' : 'bg-[#fff]'}`} />
      </span>
    </button>
  );
}

// ── Picking the night ──

const pad = (n: number) => String(n).padStart(2, '0');
const dateValue = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeValue = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());
const daysApart = (a: Date, b: Date) =>
  Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86_400_000);
const word = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, o).format(d);

interface ScheduleEditorProps {
  heading?: string;
  /** Left of the heading: a back button. */
  leading?: ReactNode;
  /** Opened from "Teach a class". */
  startAsClass?: boolean;
  initialTitle?: string;
  initialOptions?: ShowOptions;
  onScheduled: (show: Show) => void;
  /** Under the studio's table, not at the top of a screen. */
  inset?: boolean;
}

/** The creator's next show, set by hand: the poster is the form. Books it when the gold button is tapped. */
export function ScheduleEditor({ heading = 'Your next show', leading, startAsClass, initialTitle = '', initialOptions, onScheduled, inset = false }: ScheduleEditorProps) {
  const id = useId();
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const [title, setTitle] = useState(initialTitle);
  const [options, setOptions] = useState<ShowOptions>(initialOptions ?? { category: startAsClass ? 'education' : '', description: '' });
  const [weekly, setWeekly] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [age, setAge] = useState<AgeStep | null>(null);
  const [error, setError] = useState<{ on: 'title' | 'time' | 'save'; text: string } | null>(null);

  // Tomorrow at seven. Local time is only known on the phone.
  const [at, setAt] = useState<Date | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const d = new Date();
    setNow(d.getTime());
    setAt(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 19, 0));
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  if (!at) return <div data-hue={personHue(getStoredUser()?.username)} className="on-deep h-[430px] rounded-b-[28px]" aria-hidden />;

  const today = new Date(now);
  const when = formatShow(at.toISOString(), today);
  const away = daysApart(today, at);
  const tooSoon = at.getTime() < now + LEAD_MIN * MIN;
  // Seven days from today; further out, seven days around the one picked.
  const first = away > 6 ? addDays(at, -3) : today;
  const days = Array.from({ length: 7 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  const noun = options.category === 'education' ? 'class' : 'show';
  const dayWord = away === 0 ? 'today' : away < 7 ? word(at, { weekday: 'long' }) : word(at, { weekday: 'short', month: 'short', day: 'numeric' });

  function move(next: Date) {
    haptic('light');
    setError((e) => (e?.on === 'title' ? e : null));
    setAt(next);
  }
  const step = (dir: 1 | -1) => {
    const q = 15 * MIN;
    const t = at.getTime();
    move(new Date(dir > 0 ? Math.floor(t / q) * q + q : Math.ceil(t / q) * q - q));
  };
  const canGoEarlier = Math.ceil(at.getTime() / (15 * MIN)) * 15 * MIN - 15 * MIN >= now + LEAD_MIN * MIN;

  async function book() {
    if (saving || !at) return;
    if (!title.trim()) {
      setError({ on: 'title', text: `Give your ${noun} a title first.` });
      titleRef.current?.focus();
      return;
    }
    if (at.getTime() < Date.now() + LEAD_MIN * MIN) {
      setError({ on: 'time', text: 'Pick a time at least 10 minutes from now.' });
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const data = await apiFetch<{ stream: any }>('/api/streams', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          description: options.description.trim() || undefined,
          category: options.category || undefined,
          scheduledFor: at.toISOString(),
          recurrenceRule: weekly ? 'weekly' : undefined,
          ingestMode: 'rtmp',
        }),
      });
      haptic('medium');
      const show = toShow(data.stream);
      const me = getStoredUser();
      onScheduled({
        ...show,
        title: show.title || title.trim(),
        scheduledFor: show.scheduledFor ?? at.toISOString(),
        weekly,
        creator: show.creator.displayName ? show.creator : {
          ...show.creator, userId: me?.id, username: me?.username || '', displayName: me?.displayName || me?.username || '', avatarUrl: me?.avatarUrl ?? null,
        },
      });
    } catch (err: any) {
      const step = ageStepFor(err?.code);
      if (step) setAge(step);
      else setError({ on: 'save', text: `Your ${noun} wasn't booked. ${err?.statusCode && err.statusCode < 500 ? err.message : 'Check your connection and try again.'}` });
    } finally {
      setSaving(false);
    }
  }

  // Tapping an invisible native field opens the phone's own picker; a desktop browser has to be asked.
  const openPicker = (e: React.MouseEvent<HTMLInputElement>) => { try { (e.currentTarget as any).showPicker?.(); } catch {} };
  const message = error?.text ?? (tooSoon ? 'Pick a time at least 10 minutes from now.' : '');

  return (
    <section aria-label={heading}>
      <div
        data-hue={personHue(getStoredUser()?.username)}
        className={`on-field relative flex flex-col justify-between overflow-hidden px-4 pb-4 ${inset ? 'mx-4 rounded-[20px]' : 'rounded-b-[28px]'}`}
        style={inset ? { minHeight: 280, paddingTop: 7 } : { minHeight: 'clamp(330px, 51vh, 430px)', paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}
      >
        <div className="flex min-h-[44px] items-center gap-1">
          {leading && <div className="-ml-2.5 flex-none">{leading}</div>}
          {inset ? <h2 className="t-h2 min-w-0 flex-1 truncate text-primary">{heading}</h2> : <h1 className="t-h2 min-w-0 flex-1 truncate text-primary">{heading}</h1>}
          <button type="button" onClick={() => setOptionsOpen(true)} aria-label="Options" className="top-action flex-none">
            <SlidersHorizontal className="h-6 w-6" strokeWidth={1.9} />
          </button>
          <span className="top-action relative -mr-2.5 flex-none focus-within:outline focus-within:outline-2 focus-within:outline-gold-400">
            <CalendarDays aria-hidden className="h-6 w-6" strokeWidth={1.9} />
            <input
              type="date"
              aria-label="Pick another day"
              value={dateValue(at)}
              min={dateValue(today)}
              onClick={openPicker}
              onChange={(e) => {
                const [y, m, d] = e.target.value.split('-').map(Number);
                if (y && m && d) move(new Date(y, m - 1, d, at.getHours(), at.getMinutes()));
              }}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              style={{ fontSize: 16 }}
            />
          </span>
        </div>

        <div className="py-4">
          <TitleField
            value={title}
            onChange={(v) => { setTitle(v); if (error?.on === 'title') setError(null); }}
            placeholder={`Name your ${noun}`}
            sizes={[40, 34, 28]}
            inputRef={titleRef}
            errorId={error?.on === 'title' ? `${id}-e` : undefined}
          />
        </div>

        <div className="flex items-end gap-2.5">
          <div className="relative min-w-0 flex-1 rounded-lg focus-within:outline focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-gold-400">
            <FitText max={186} min={56}>
              <span className="t-show text-primary" aria-hidden>{when.hour}<i className="clock-colon" />{when.minute}</span>
            </FitText>
            <input
              type="time"
              aria-label="Start time"
              aria-describedby={error?.on === 'time' || tooSoon ? `${id}-e` : undefined}
              value={timeValue(at)}
              onClick={openPicker}
              onChange={(e) => {
                const [h, m] = e.target.value.split(':').map(Number);
                if (Number.isFinite(h) && Number.isFinite(m)) move(new Date(at.getFullYear(), at.getMonth(), at.getDate(), h, m));
              }}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              style={{ fontSize: 16 }}
            />
          </div>
          <div className="flex w-[62px] flex-none flex-col items-center gap-1.5">
            <button type="button" onClick={() => step(1)} aria-label="15 minutes later" className="q-btn q-btn-quiet q-btn-icon">
              <ChevronUp className="h-6 w-6" strokeWidth={1.9} />
            </button>
            <button type="button" onClick={() => step(-1)} disabled={!canGoEarlier} aria-label="15 minutes earlier" className="q-btn q-btn-quiet q-btn-icon">
              <ChevronDown className="h-6 w-6" strokeWidth={1.9} />
            </button>
            {when.period && <span aria-hidden className="t-show mt-1 text-[40px] text-primary">{when.period}</span>}
          </div>
        </div>
      </div>

      <div className="px-2.5 pt-2.5">
        <div role="group" aria-label="Day" className="grid grid-cols-7">
          {days.map((d) => {
            const on = daysApart(d, at) === 0;
            return (
              <button
                key={dateValue(d)}
                type="button"
                aria-pressed={on}
                aria-label={word(d, { weekday: 'long', month: 'long', day: 'numeric' })}
                onClick={() => move(new Date(d.getFullYear(), d.getMonth(), d.getDate(), at.getHours(), at.getMinutes()))}
                className={`flex min-h-[58px] flex-col items-center justify-center rounded-[14px] active:opacity-60 ${on ? 'bg-[rgb(var(--fg))] text-ground' : 'text-primary'}`}
              >
                <span className={`text-label leading-[18px] ${on ? '' : 'text-secondary'}`}>{word(d, { weekday: 'short' })}</span>
                <b className="text-[17px] font-semibold leading-[22px] tabular-nums">{d.getDate()}</b>
              </button>
            );
          })}
        </div>
      </div>

      <div className="px-4 pb-3 pt-1">
        <SwitchRow
          title="Every week"
          detail={weekly ? `${word(at, { weekday: 'long' })}s at ${when.time}` : undefined}
          on={weekly}
          onToggle={() => setWeekly((v) => !v)}
        />
        {message && <p id={`${id}-e`} role="alert" className="pb-3 text-body text-live">{message}</p>}
        <button type="button" onClick={book} aria-busy={saving || undefined} className="q-btn q-btn-gold q-btn-lg w-full !whitespace-normal py-2.5">
          {saving ? 'Booking it' : `Schedule for ${dayWord} ${when.time}`}
        </button>
      </div>

      <ShowOptionsSheet open={optionsOpen} onClose={() => setOptionsOpen(false)} value={options} onChange={setOptions} />
      <BirthDateSheet step={age} doing="plan a show" onClose={() => setAge(null)} onDone={() => { setAge(null); book(); }} />
    </section>
  );
}
