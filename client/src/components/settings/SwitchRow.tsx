interface SwitchRowProps {
  title: string;
  detail?: string;
  on: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}

/** A settings line that is a switch from edge to edge. Same height and type as <Row>. */
export function SwitchRow({ title, detail, on, onChange, disabled }: SwitchRowProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="flex min-h-[64px] w-full items-center gap-4 border-t border-hairline py-2.5 text-left first:border-t-0"
    >
      <span className="min-w-0 flex-1">
        <span className="t-name block text-primary">{title}</span>
        {detail && <span className="block text-body text-secondary">{detail}</span>}
      </span>
      <span aria-hidden className={`flex h-[30px] w-[50px] flex-none items-center rounded-full p-[3px] transition-colors duration-[120ms] ${on ? 'bg-gold-400' : 'bg-ink-700'}`}>
        <span className={`h-6 w-6 rounded-full transition-transform duration-[120ms] ${on ? 'translate-x-5 bg-[#2A1804]' : 'bg-[#fff]'}`} />
      </span>
    </button>
  );
}
