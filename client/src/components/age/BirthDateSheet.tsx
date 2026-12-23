import { useEffect, useId, useRef, useState } from 'react';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { BirthDateFields, NOTHING_TYPED } from './BirthDateFields';
import { MONTHS, ageOf, birthDateBody, isLikelySlip, readBirthDate, type AgeStatus, type AgeStep, type BirthDate } from '@/lib/birthDate';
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
  /** Raised by opening the app, so it can wait. */
  later?: boolean;
  /** An owner putting someone else's date right, instead of someone giving their own. */
  correct?: { name: string; save: (date: BirthDate) => Promise<unknown> };
}

/** Asks for a birth date once, checks it with them, and says so plainly when they are too young. */
export function BirthDateSheet({ step, doing = 'go live', onClose, onDone, correct, later }: Props) {
  const id = useId();
  const shown = useRef<HTMLParagraphElement>(null);
  const told = useRef<HTMLParagraphElement>(null);
  const first = useRef<HTMLSelectElement>(null);
  const goBack = useRef(false); // from the check to the form
  const [typed, setTyped] = useState(NOTHING_TYPED);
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
    setTyped(NOTHING_TYPED);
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
    setTyped(NOTHING_TYPED);
    if (status === 'adult') onDone();
    else setUnder(true);
  }
  const askServer = () => apiFetch<{ status: AgeStatus }>('/api/age').then((r) => r.status, () => null);
  const LOST = "We couldn't tell if that saved. Check your connection and try again.";

  function next(e: React.FormEvent) {
    e.preventDefault();
    const read = readBirthDate(typed.month, typed.day, typed.year);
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
        setTyped(NOTHING_TYPED);
        onDone();
        return;
      }
      settle((await apiFetch<{ status: AgeStatus }>('/api/age', { method: 'POST', body: JSON.stringify(birthDateBody(date)) })).status);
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

  const age = date && !correct ? ageOf(date) : null;
  const slip = age !== null && isLikelySlip(age);
  const doubt = slip || (age !== null && age < 18); // a wrong yes here can only be undone by us, so Change it leads

  const problem = error && <p id={`${id}-e`} role="alert" className="pt-3 text-body text-live">{error}</p>;

  return (
    <GlassBottomSheet
      open={!!step}
      onClose={() => { if (!saving) onClose(under); }}
      locked={saving}
      maxHeight="86vh"
      title={under ? (later ? 'You can go live at 18' : `You can't ${doing} yet`) : date ? (slip ? 'Check the year' : 'Is this right?') : correct ? 'Correct birth date' : "When's your birthday?"}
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
          {age !== null && <p className="pb-2 text-body text-primary">That makes you {age}.</p>}
          <p className="text-body text-secondary">{correct ? `This replaces the date on ${correct.name}'s account.` : "Check it carefully. You can't change it yourself later."}</p>
          {problem}
          <div className="mt-5 flex flex-wrap gap-2.5">
            <button type="button" onClick={changeIt} disabled={saving} className={`q-btn q-btn-lg flex-1 ${doubt ? 'q-btn-gold' : 'q-btn-quiet'}`}>Change it</button>
            <button type="button" onClick={save} aria-busy={saving || undefined} className={`q-btn q-btn-lg flex-1 ${doubt ? 'q-btn-quiet' : 'q-btn-gold'}`}>{saving ? 'Saving' : "Yes, that's right"}</button>
          </div>
        </>
      ) : (
        <form onSubmit={next} noValidate>
          <p className="text-body text-secondary">{correct ? `The right birth date for ${correct.name}. The old one is not shown to anyone.` : 'We ask everyone once, because of our age rules. Nobody else sees it, and no ID is needed.'}</p>
          <div className="mt-4">
            <BirthDateFields value={typed} onChange={(v) => { setTyped(v); setError(''); }} errorId={error ? `${id}-e` : undefined} off={!!correct} firstRef={first} className="!bg-ink-800" />
          </div>
          {problem}
          <button type="submit" className="q-btn q-btn-lg q-btn-gold mt-5 w-full">Next</button>
          {later && <button type="button" onClick={() => onClose(false)} className="q-btn q-btn-lg q-btn-quiet mt-2.5 w-full">Not now</button>}
        </form>
      )}
    </GlassBottomSheet>
  );
}
