import { useId, type Ref } from 'react';
import { MONTHS } from '@/lib/birthDate';

export const NOTHING_TYPED = { month: '', day: '', year: '' };

interface Props {
  value: typeof NOTHING_TYPED;
  onChange: (v: typeof NOTHING_TYPED) => void;
  /** Set when something is wrong: the line that says what. */
  errorId?: string;
  /** For someone else's date: the browser must not offer yours. */
  off?: boolean;
  firstRef?: Ref<HTMLSelectElement>;
  className?: string;
}

/** Month, day and year. */
export function BirthDateFields({ value, onChange, errorId, off, firstRef, className = '' }: Props) {
  const id = useId();
  const label = 'block pb-1.5 text-body text-secondary';
  const field = `input-field !px-3 ${className} ${errorId ? 'shadow-[inset_0_0_0_1px_#FF5A66]' : ''}`;
  const wrong = errorId ? { 'aria-invalid': true, 'aria-describedby': errorId } as const : {};
  const digits = (v: string) => v.replace(/\D/g, '');
  return (
    <div className="grid grid-cols-[minmax(0,2.1fr)_minmax(0,0.85fr)_minmax(0,1.15fr)] gap-2.5">
      <div>
        <label htmlFor={`${id}-m`} className={label}>Month</label>
        <select ref={firstRef} id={`${id}-m`} value={value.month} onChange={(e) => onChange({ ...value, month: e.target.value })} autoComplete={off ? 'off' : 'bday-month'} className={field} {...wrong}>
          <option value="">Choose</option>
          {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-d`} className={label}>Day</label>
        <input id={`${id}-d`} type="text" inputMode="numeric" autoComplete={off ? 'off' : 'bday-day'} maxLength={2} value={value.day} onChange={(e) => onChange({ ...value, day: digits(e.target.value) })} className={field} {...wrong} />
      </div>
      <div>
        <label htmlFor={`${id}-y`} className={label}>Year</label>
        <input id={`${id}-y`} type="text" inputMode="numeric" autoComplete={off ? 'off' : 'bday-year'} maxLength={4} enterKeyHint="done" value={value.year} onChange={(e) => onChange({ ...value, year: digits(e.target.value) })} className={field} {...wrong} />
      </div>
    </div>
  );
}
