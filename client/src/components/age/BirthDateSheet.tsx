import { useEffect, useId, useRef, useState } from 'react';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { MONTHS, readBirthDate, type AgeStatus, type AgeStep, type BirthDate } from '@/lib/birthDate';
import { apiFetch } from '@/utils/api';

interface Props {
  /** Null keeps it closed. */
  step: AgeStep | null;
  /** What they were about to do, for "You can't ... yet". */
  doing?: string;
  /** `under` when they have just been told, or were told before, that they are too young. */
  onClose: (under: boolean) => void;
  /** Saved, and they may carry on. */
  onDone: () => void;
  /** An owner putting someone else's date right, instead of someone giving their own. */
  correct?: { name: string; save: (date: BirthDate) => Promise<unknown> };
}

/** Asks for a birth date once, checks it with them, and says so plainly when they are too young. */
export function BirthDateSheet({ step, doing = 'go live', onClose, onDone, correct }: Props) {
  const id = useId();
  const shown = useRef<HTMLParagraphElement>(null);
  const told = useRef<HTMLParagraphElement>(null);
  const first = useRef<HTMLSelectElement>(null);
  const goBack = useRef(false); // from the check to the form
  const [month, setMonth] = useState('');
  const [day, setDay] = useState('');
  const [year, setYear] = useState('');
  const [date, setDate] = useState<BirthDate | null>(null); // being checked with them
  const [under, setUnder] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [unsure, setUnsure] = useState(false); // it was sent, but no answer came back

  useEffect(() => {
    if (!step) return;
    setUnsure(false);
    setUnder(step === 'under');
    setDate(null);
    setMonth(''); setDay(''); setYear('');
    setError('');
  }, [step]);
  // The button that was pressed is gone, so keep the keyboard's place. On the date, not on
  // the Yes button: a held Enter key must not confirm it.
  useEffect(() => {
    if (date) shown.current?.focus({ preventScroll: true });
    else if (goBack.current) first.current?.focus({ preventScroll: true });
    goBack.current = false;
  }, [date]);
  useEffect(() => { if (under) told.current?.focus({ preventScroll: true }); }, [under]);

  function change() {
    goBack.current = true;
    setDate(null);
  }

  /** What the server has saved, however it got there. */
  function settle(status: AgeStatus) {
    setUnsure(false);
    if (status === 'not_given') return;
    setMonth(''); setDay(''); setYear('');
    if (status === 'adult') onDone();
    else setUnder(true);
  }
  const askServer = () => apiFetch<{ status: AgeStatus }>('/api/age').then((r) => r.status, () => null);
  const LOST = "We couldn't tell if that saved. Check your connection and try again.";

  function next(e: React.FormEvent) {
    e.preventDefault();
    const read = readBirthDate(month, day, year);
    if ('problem' in read) { setError(read.problem); return; }
    setError('');
    (document.activeElement as HTMLElement | null)?.blur();
    setDate(read.date);
  }

  async function save() {
    if (!date || saving) return;
    setSaving(true);
    setError('');
    try {
      if (correct) {
        await correct.save(date);
        setMonth(''); setDay(''); setYear('');
        onDone();
        return;
      }
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      settle((await apiFetch<{ status: AgeStatus }>('/api/age', { method: 'POST', body: JSON.stringify({ ...date, timeZone }) })).status);
    } catch (err: any) {
      if (err?.code === 'BIRTH_DATE_INVALID') { change(); setError(err.message); return; }
      if (correct) { setError(LOST); return; }
      // The answer may have been saved and only the reply lost. The first one counts, so look before saying.
      const status = await askServer();
      if (status) settle(status);
      else setUnsure(true);
      if (!status) setError(LOST);
      else if (status === 'not_given') setError("That didn't save. Try again.");
    } finally {
      setSaving(false);
    }
  }

  /** Back to the form, unless what they are changing turns out to be saved already. */
  async function changeIt() {
    if (saving) return;
    if (unsure) {
      setSaving(true);
      const status = await askServer();
      setSaving(false);
      if (!status) { setError(LOST); return; }
      settle(status);
      if (status !== 'not_given') return;
    }
    setError('');
    change();
  }

  /** What was wrong is being put right, so stop saying it. */
  const typed = (set: (v: string) => void) => (v: string) => { set(v); setError(''); };

  const problem = error && <p id={`${id}-e`} role="alert" className="pt-3 text-body text-live">{error}</p>;
  const label = 'block pb-1.5 text-body text-secondary';
  const field = 'input-field !bg-ink-800 !px-3';
  const wrong = error ? { 'aria-invalid': true, 'aria-describedby': `${id}-e` } as const : {};

  return (
    <GlassBottomSheet
      open={!!step}
      onClose={() => { if (!saving) onClose(under); }}
      locked={saving}
      maxHeight="86vh"
      title={under ? `You can't ${doing} yet` : date ? 'Is this right?' : correct ? 'Correct birth date' : 'When were you born?'}
    >
      {under ? (
        <div>
          <p ref={told} tabIndex={-1} className="text-body text-secondary outline-none">You need to be 18 or over to go live, be on camera or get gifts. You can keep using the rest of Be With Me.</p>
          <p className="pt-3 text-body text-secondary">
            Was the date wrong? Write to <a href="mailto:support@bewithme.live" className="text-primary underline underline-offset-2">support@bewithme.live</a> and a person will help you.
          </p>
          <div className="mt-5 flex flex-wrap gap-2.5">
            <a href="mailto:support@bewithme.live" className="q-btn q-btn-lg q-btn-quiet flex-1">Email support</a>
            <button type="button" onClick={() => onClose(true)} className="q-btn q-btn-lg q-btn-gold flex-1">OK</button>
          </div>
        </div>
      ) : date ? (
        <>
          <p ref={shown} tabIndex={-1} className="t-h1 break-words py-2 text-primary outline-none">{MONTHS[date.month - 1]} {date.day}, {date.year}</p>
          <p className="text-body text-secondary">{correct ? `This replaces the date on ${correct.name}'s account.` : "Check it carefully. You can't change it yourself later."}</p>
          {problem}
          <div className="mt-5 flex flex-wrap gap-2.5">
            <button type="button" onClick={changeIt} disabled={saving} className="q-btn q-btn-lg q-btn-quiet flex-1">Change it</button>
            <button type="button" onClick={save} aria-busy={saving || undefined} className="q-btn q-btn-lg q-btn-gold flex-1">{saving ? 'Saving' : "Yes, that's right"}</button>
          </div>
        </>
      ) : (
        <form onSubmit={next} noValidate>
          <p className="text-body text-secondary">{correct ? `The right birth date for ${correct.name}. The old one is not shown to anyone.` : 'We ask everyone this once. It stays private: other people never see it.'}</p>
          <div className="mt-4 grid grid-cols-[minmax(0,2.1fr)_minmax(0,0.85fr)_minmax(0,1.15fr)] gap-2.5">
            <div>
              <label htmlFor={`${id}-m`} className={label}>Month</label>
              <select ref={first} id={`${id}-m`} value={month} onChange={(e) => typed(setMonth)(e.target.value)} autoComplete={correct ? 'off' : 'bday-month'} className={field} {...wrong}>
                <option value="">Choose</option>
                {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor={`${id}-d`} className={label}>Day</label>
              <input id={`${id}-d`} type="text" inputMode="numeric" autoComplete={correct ? 'off' : 'bday-day'} maxLength={2} value={day} onChange={(e) => typed(setDay)(e.target.value.replace(/\D/g, ''))} className={field} {...wrong} />
            </div>
            <div>
              <label htmlFor={`${id}-y`} className={label}>Year</label>
              <input id={`${id}-y`} type="text" inputMode="numeric" autoComplete={correct ? 'off' : 'bday-year'} maxLength={4} enterKeyHint="done" value={year} onChange={(e) => typed(setYear)(e.target.value.replace(/\D/g, ''))} className={field} {...wrong} />
            </div>
          </div>
          {problem}
          <button type="submit" className="q-btn q-btn-lg q-btn-gold mt-5 w-full">Next</button>
        </form>
      )}
    </GlassBottomSheet>
  );
}
