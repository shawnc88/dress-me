import Link from 'next/link';

interface EmptyLineProps {
  /** One plain sentence: "Nobody has written yet." */
  title: string;
  /** What will show up here, or what to do. */
  detail?: string;
  /** At most one. Gold only when it is the screen's main action. */
  action?: { label: string; href?: string; onClick?: () => void; gold?: boolean };
  className?: string;
}

/** An empty screen or section, said in words. No picture, no icon. */
export function EmptyLine({ title, detail, action, className = '' }: EmptyLineProps) {
  const btn = `q-btn ${action?.gold ? 'q-btn-gold' : 'q-btn-quiet'} mt-4`;
  return (
    <div className={`py-7 ${className}`}>
      <p className="t-h2 text-primary">{title}</p>
      {detail && <p className="mt-1.5 max-w-[34ch] text-body text-secondary">{detail}</p>}
      {action &&
        (action.href ? (
          <Link href={action.href} onClick={action.onClick} className={btn}>{action.label}</Link>
        ) : (
          <button type="button" onClick={action.onClick} className={btn}>{action.label}</button>
        ))}
    </div>
  );
}
