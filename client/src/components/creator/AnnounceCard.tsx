import { useId, useState } from 'react';
import { apiFetch } from '@/utils/api';
import { haptic } from '@/utils/native';

/** One message a day to every follower and member. Lives in a sheet on the dashboard. */
export function AnnounceCard({ onDone }: { onDone: () => void }) {
  const id = useId();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState('');

  async function send() {
    if (sending) return;
    // JS validation only, never `required` attrs (WKWebView bubble rule).
    if (text.trim().length < 3) { setError('Write a few words first.'); return; }
    setSending(true);
    setError('');
    try {
      const d = await apiFetch<{ sent: number }>('/api/creators/announce', { method: 'POST', body: JSON.stringify({ text: text.trim() }) });
      haptic('medium');
      setSent(d.sent);
    } catch (e: any) {
      setError(e?.statusCode && e.statusCode < 500 ? e.message : "Your message didn't send. Try again.");
    }
    setSending(false);
  }

  if (sent !== null) {
    return (
      <div role="status">
        <p className="t-h2 pt-1">{sent === 0 ? 'Nobody to tell yet' : sent === 1 ? 'Sent to 1 person' : `Sent to ${sent.toLocaleString()} people`}</p>
        <p className="mt-1.5 text-body text-secondary">{sent === 0 ? 'It reaches people once they follow you.' : 'You can send another one tomorrow.'}</p>
        <button type="button" onClick={onDone} className="q-btn q-btn-quiet q-btn-lg mt-5 w-full">Done</button>
      </div>
    );
  }
  return (
    <div>
      <label htmlFor={id} className="block pb-2.5 text-body text-secondary">One message a day. It goes to everyone who follows you, and to your members.</label>
      <textarea
        id={id}
        rows={3}
        maxLength={200}
        value={text}
        onChange={(e) => { setText(e.target.value); setError(''); }}
        placeholder="What do you want them to know?"
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-n`}
        className="input-field resize-none !bg-ink-800"
      />
      <p id={`${id}-n`} role={error ? 'alert' : undefined} className={`min-h-[20px] py-2 text-body tabular-nums ${error ? 'text-live' : 'text-tertiary'}`}>
        {error || (text.length > 150 ? `${200 - text.length} characters left` : '')}
      </p>
      <button type="button" onClick={send} aria-busy={sending || undefined} className="q-btn q-btn-gold q-btn-lg w-full">{sending ? 'Sending' : 'Send to everyone'}</button>
    </div>
  );
}
