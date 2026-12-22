import { FormEvent, useEffect, useId, useState } from 'react';
import { useRouter } from 'next/router';
import { ArrowUp, Gift, Heart } from 'lucide-react';
import { useAuthStore } from '@/store/authStore';
import { firstName } from '@/lib/shows';
import { haptic } from '@/utils/native';
import { getSocket } from '@/utils/socket';

interface RoomComposerProps {
  streamId: string;
  hostName: string;
  onHeart: () => void;
  /** Leave out to hide the gift button (the host's own screen, gifts off). */
  onGift?: () => void;
  /** Shown in place of the field when chat is closed: "Chat is for members". */
  disabledReason?: string;
  /** The host is talking to everyone, not to themselves. */
  isHost?: boolean;
}

/**
 * Write, heart, gift. While you type, heart and gift give way to one Send.
 * Sends over the connection <RoomChat> opened, so that must be mounted too.
 */
export function RoomComposer({ streamId, hostName, onHeart, onGift, disabledReason, isHost }: RoomComposerProps) {
  const router = useRouter();
  const id = useId();
  const storeToken = useAuthStore((s) => s.token);
  const [signedIn, setSignedIn] = useState(true);
  useEffect(() => setSignedIn(!!(storeToken || localStorage.getItem('token'))), [storeToken]);
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  const typing = text.trim().length > 0;

  function send(e: FormEvent) {
    e.preventDefault();
    if (!typing) return;
    const socket = getSocket();
    if (!socket?.connected) { setFailed(true); return; } // keep their words
    haptic('light');
    socket.emit('chat-message', { streamId, content: text.trim() });
    setText('');
    setFailed(false);
  }

  const field = 'h-12 min-w-0 flex-1 rounded-full bg-ink-900 px-[18px] text-left text-chat';
  const label = isHost ? 'Say something to everyone' : `Say something to ${firstName(hostName)}`;

  return (
    <form onSubmit={send}>
      {failed && <p id={`${id}-e`} role="alert" className="pb-1.5 text-label text-live">Message didn&apos;t send. Try again.</p>}
      <div className="flex items-center gap-2">
        {disabledReason ? (
          <p className={`${field} flex items-center text-tertiary`}><span className="truncate">{disabledReason}</span></p>
        ) : !signedIn ? (
          <button type="button" onClick={() => router.push('/auth/login')} className={`${field} truncate text-tertiary`}>Sign in to chat</button>
        ) : (
          <>
            <label htmlFor={id} className="sr-only">{label}</label>
            <input
              id={id}
              value={text}
              onChange={(e) => { setText(e.target.value); if (failed) setFailed(false); }}
              placeholder={label}
              maxLength={500}
              autoComplete="off"
              enterKeyHint="send"
              aria-invalid={failed || undefined}
              aria-describedby={failed ? `${id}-e` : undefined}
              className={`${field} text-primary placeholder:text-tertiary placeholder:opacity-100 focus:outline focus:outline-2 focus:outline-gold-400`}
            />
          </>
        )}
        {typing ? (
          // Keep the keyboard up: pressing Send must not take focus from the field.
          <button type="submit" onPointerDown={(e) => e.preventDefault()} aria-label="Send" className="q-btn q-btn-gold q-btn-icon !h-12 !w-12">
            <ArrowUp aria-hidden className="h-6 w-6" strokeWidth={2.2} />
          </button>
        ) : (
          <>
            <button type="button" onClick={onHeart} aria-label="Send a heart" className="q-btn q-btn-quiet q-btn-icon !h-12 !w-12">
              <Heart aria-hidden className="h-6 w-6" strokeWidth={1.9} />
            </button>
            {onGift && (
              <button type="button" onClick={onGift} aria-label="Send a gift" className="q-btn q-btn-gold q-btn-icon !h-12 !w-12">
                <Gift aria-hidden className="h-6 w-6" strokeWidth={1.9} />
              </button>
            )}
          </>
        )}
      </div>
    </form>
  );
}
